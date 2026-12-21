import { policy } from './policies.ts'
import { checkSearch } from './requirement-runs.ts'
import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, Problem, transaction } from './core.ts'
import { current, retrieve, sourceExcerpt } from './knowledge.ts'
import { fingerprint } from './receipts.ts'

const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
const search = z.strictObject({
  runId: z.uuid().optional(),
  sessionId:z.string().max(128).optional(),
  stage: z.enum(['req', 'design', 'devDesign', 'dev', 'test']).default('req'),
  parent: id.optional(),
  sha: sha.optional(),
  revision: id,
  requestId: z.uuid(),
  num: id.optional(),
  base: z.int().nonnegative(),
  query: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[\p{L}\p{N} _、，-]+$/u),
  model: z.boolean().default(false),
})
export const reviewSchema = z.strictObject({
  ticket: z.uuid(),
  decisions: z
    .array(
      z.strictObject({
        ref: z.string().regex(/^K[1-5]$/),
        target: z.string().min(1).max(12),
        cases: z
          .array(z.string().regex(/^TC-[0-9]{1,6}$/))
          .min(1)
          .max(499)
          .optional(),
        note: z.string().trim().min(1).max(300),
      }),
    )
    .max(5),
  reason: z.string().trim().max(300).optional(),
})
const targets = {
  test: ['测试环境', '测试项', '问题与备注'],
  dev: ['变更说明', '自测情况', '测试注意事项'],
  devDesign: [
    '范围与依据',
    '技术路径与契约',
    '数据库变更表',
    '文件变更表',
    '函数变更表与逻辑对照',
    '单元测试与回归表',
    '风险与确认',
    '开发目标与范围',
    '详细技术设计',
    '模块及代码结构设计',
    '数据库详细设计',
    '接口详细设计',
    '核心业务逻辑',
    '异常处理及安全设计',
    '开发任务分解',
    '自测设计',
  ],
  req: ['需求背景', '需求目标', '详细需求', '验收标准'],
  design: ['业务设计', '技术设计', '界面说明', '实施任务', '测试建议'],
}
type Basis = {
  runId?: string
  stage?: keyof typeof targets
  parent?: number
  sha?: string
  sid: number
  uid: number
  num?: number
  base: number
  requestId?: string
}
type Entry = Basis &
  z.infer<typeof search> & {
    expires: number
    status: 'found' | 'empty' | 'failed'
    policyRevision: number
    signature: string
  }
// Keep only short queries and fingerprints until the task expires.
const entries = new Map<string, Entry>()
setInterval(() => {
  for (const [key, item] of entries) if (item.expires <= Date.now()) entries.delete(key)
}, 60000).unref()

async function binding(c: PoolClient, b: Basis, revision: number) {
  const system = await authorize(c, b.uid, b.sid, b.stage === 'devDesign' ? 'dev' : (b.stage ?? 'req'))
  if (b.stage === 'dev') {
    check(b.parent && b.num && b.sha, '请指定开发依据和 Git 提交', 400)
    const {
      rows: [parent],
    } = await c.query(
      `SELECT kind,
      (SELECT max(version) FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign') AS detail,
      (SELECT COALESCE(max(version),0) FROM records WHERE sid=$1 AND num=$2 AND kind='dev') AS version
      FROM records WHERE sid=$1 AND num=$2 AND id=$3`,
      [b.sid, b.num, b.parent],
    )
    check(
      parent && parent.kind === (parent.detail ? 'devDesign' : 'design'),
      '请选择同号开发设计，没有开发设计时请选择方案',
      400,
    )
    check(parent.version === b.base, '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
  } else if (b.stage === 'design' || b.stage === 'devDesign' || b.stage === 'test') {
    const testing = b.stage === 'test'
    if (testing) check(b.parent && b.num && b.sha, '请指定开发记录和完整提交', 400)
    const dev = b.stage === 'devDesign'
    check(b.parent && b.num, dev ? '请指定方案版本' : '请指定需求版本', 400)
    const {
      rows: [r],
    } = await c.query(
      `SELECT content#>>'{git,sha}' AS sha, (SELECT COALESCE(max(version),0) FROM records WHERE sid=$1 AND num=$2 AND kind=$4) AS version
       FROM records WHERE sid=$1 AND num=$2 AND id=$3 AND kind=$5`,
      [b.sid, b.num, b.parent, b.stage, testing ? 'dev' : dev ? 'design' : 'req'],
    )
    if (testing) check(r && r.sha === b.sha, '开发记录或提交不一致', 400)
    check(r, dev ? '请选择本系统同号方案版本' : '请选择本系统同号需求版本', 400)
    check(r.version === b.base, '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
  } else if (b.num) {
    const {
      rows: [r],
    } = await c.query(
      `SELECT q.maintainer, COALESCE(max(r.version),0) AS version FROM requirements q
       LEFT JOIN records r ON r.sid=q.sid AND r.num=q.num AND r.kind='req'
       WHERE q.sid=$1 AND q.num=$2 GROUP BY q.maintainer`,
      [b.sid, b.num],
    )
    check(r && (system.root || r.maintainer === b.uid), '仅需求维护人可编辑需求')
    check(r.version === b.base, '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
  } else check(b.base === 0, '新建需求版本无效', 400)
  const row = await current(c, b.sid)
  check(row.state === 'active' && row.revision === revision, '知识库绑定已变化，请重新打开编辑器', 409)
  return row
}

async function run(e: Basis & z.infer<typeof search>) {
  const { row, upstream, requirement, development, coding, snapshot } = await transaction(async (c) => {
    const row = await binding(c, e, e.revision)
    const snapshot = await policy(c, e.sid, e.stage)
    if ('policyRevision' in e) check(e.policyRevision === snapshot.revision, '知识策略已变化，请重新检索', 409)
    const read = async (record: number) =>
      (
        await c.query('SELECT revision,review FROM record_knowledge WHERE sid=$1 AND record=$2', [
          e.sid,
          record,
        ])
      ).rows[0]
    // Resolve the selected immutable chain rather than the latest version at each stage.
    let parent = e.parent
    let development, requirement, coding
    if (e.stage === 'test') {
      const {
        rows: [dev],
      } = await c.query('SELECT id,parent FROM records WHERE sid=$1 AND num=$2 AND id=$3', [
        e.sid,
        e.num,
        parent,
      ])
      coding = await read(dev.id)
      parent = dev.parent
    }
    if (e.stage === 'dev' || e.stage === 'test') {
      const {
        rows: [d],
      } = await c.query('SELECT id,kind,parent FROM records WHERE sid=$1 AND num=$2 AND id=$3', [
        e.sid,
        e.num,
        parent,
      ])
      if (d.kind === 'devDesign') {
        development = await read(d.id)
        parent = d.parent
      }
    }
    const upstream = parent ? await read(parent) : undefined
    if (e.stage === 'devDesign' || e.stage === 'dev' || e.stage === 'test') {
      const {
        rows: [req],
      } = await c.query(
        `SELECT r.id FROM records d JOIN records r ON r.id=d.parent AND r.sid=d.sid AND r.num=d.num
      WHERE d.sid=$1 AND d.num=$2 AND d.id=$3 AND d.kind='design' AND r.kind='req'`,
        [e.sid, e.num, parent],
      )
      check(req, '方案缺少对应需求', 409)
      requirement = await read(req.id)
    }
    return { row, upstream, requirement, development, coding, snapshot }
  })
  let hits: Awaited<ReturnType<typeof retrieve>> = []
  let failed = false
  try {
    hits = await retrieve(e.sid, row, e.query, e.model, snapshot.config)
  } catch (error) {
    if (!(error instanceof Problem) || error.status < 500 || e.model) throw error
    failed = true
  }
  await transaction(async c => {
    await binding(c, e, e.revision)
    check((await policy(c, e.sid, e.stage)).revision === snapshot.revision, '知识策略已变化，请重新检索', 409)
  })
  const status = failed ? ('failed' as const) : hits.length ? ('found' as const) : ('empty' as const)
  // A parent reference is evidence of a past decision, not proof of a fresh match.
  const compare = (
    upstream:
      | {
          revision: number
          review: { status: string; reason?: string; references: Record<string, string>[] }
        }
      | undefined,
  ) =>
    upstream
      ? {
          status: upstream.review.status,
          reason: upstream.review.reason,
          references: upstream.review.references.map((r: Record<string, string>) => {
            const hit = hits.find((h) => h.document === r.document && h.chunk === r.chunk)
            const state =
              upstream.revision !== row.revision
                ? '绑定已变化'
                : !hit
                  ? '本轮未核实'
                  : hit.digest !== r.digest
                    ? '内容有变化'
                    : '已复核'
            return {
              ref: r.ref,
              target: r.target,
              note: r.note,
              state,
              current: upstream.revision === row.revision ? hit?.ref : undefined,
            }
          }),
        }
      : undefined
  const prior = compare(upstream),
    requirementPrior = compare(requirement),
    developmentPrior = compare(development),
    codingPrior = compare(coding)
  return {
    status,
    hits,
    prior,
    requirementPrior,
    developmentPrior,
    codingPrior,
    policyRevision: snapshot.revision,
    signature: fingerprint([status, hits, prior, requirementPrior, developmentPrior, codingPrior]),
  }
}

export function installRecordKnowledge(api: Router) {
  api.get('/systems/:sid/records/:record/knowledge/:ref', async (req, res) => {
    const sid = id.parse(req.params.sid),
      record = id.parse(req.params.record)
    const read = () =>
      transaction(async (c) => {
        await authorize(c, res.locals.user.id, sid)
        const row = await current(c, sid)
        const {
          rows: [trace],
        } = await c.query('SELECT review FROM record_knowledge WHERE sid=$1 AND record=$2 AND revision=$3', [
          sid,
          record,
          row.revision,
        ])
        const ref = trace?.review.references.find((item: { ref: string }) => item.ref === req.params.ref)
        check(row.state === 'active' && ref, '来源不可用或知识库已更换', 403)
        return { row, ref }
      })
    const { row, ref } = await read()
    const result = await sourceExcerpt(sid, row, ref)
    await read()
    res.set('Cache-Control', 'no-store').json(result)
  })
  api.post('/systems/:sid/knowledge/verify', async (req, res) => {
    const { ticket, ...basis } = z
      .strictObject({
        stage: z.enum(['design', 'devDesign', 'dev', 'test']).default('design'),
        ticket: z.uuid(),
        requestId: z.uuid(),
        parent: id,
        sha: sha.optional(),
        num: id,
        base: z.int().nonnegative(),
      })
      .parse(req.body)
    await reread({ ...basis, sid: id.parse(req.params.sid), uid: res.locals.user.id }, ticket, true)
    res.json({ ok: true })
  })
  api.post('/systems/:sid/knowledge/search', async (req, res) => {
    const e = { ...search.parse(req.body), sid: id.parse(req.params.sid), uid: res.locals.user.id }
    if (e.runId || e.sessionId!==undefined) {
      check(e.runId && e.sessionId && e.stage==='req' && e.model,'需求运行参数无效',400)
      await checkSearch({sid:e.sid,uid:e.uid,login:res.locals.token},e.runId,e.sessionId,e.requestId,e.num,e.base)
    }
    check(entries.size < 5000, '检索任务过多，请稍后重试', 429)
    check(e.stage === 'dev' || e.stage === 'test' || !e.sha, '仅开发登记和系统测试需要 Git 提交', 400)
    check(e.stage !== 'req' || !e.parent, '需求检索无需上游版本', 400)
    const { status, hits, signature, policyRevision, prior, requirementPrior, developmentPrior, codingPrior } = await run(e)
    const ticket = randomUUID()
    entries.set(ticket, { ...e, status, signature, policyRevision, expires: Date.now() + 30 * 60000 })
    res.set('Cache-Control', 'no-store').json({
      ticket,
      prior,
      requirementPrior,
      developmentPrior,
      codingPrior,
      status,
      hits: hits.map(({ ref, title, position, excerpt }) => ({ ref, title, position, excerpt })),
    })
  })
}

export async function reread(b: Basis, ticket: string, model = false) {
  const e = entries.get(ticket)
  check(
    e &&
      e.expires > Date.now() &&
      e.sid === b.sid &&
      e.uid === b.uid &&
      e.stage === (b.stage ?? 'req') &&
      e.parent === b.parent &&
      // Test registration inherits the immutable commit from its parent, rechecked in binding().
      (e.sha === b.sha || (b.stage === 'test' && !model && !b.sha)) &&
      e.num === b.num &&
      e.base === b.base &&
      e.runId === b.runId &&
      e.requestId === b.requestId &&
      (!model || e.model),
    '知识参考已过期或不属于本次任务，请重新检索',
    409,
  )
  const result = await run(e)
  check(result.signature === e.signature, '知识来源或访问状态已变化，请重新检索并核对', 409)
  return { ...result, revision: e.revision }
}

export async function prepareReview(b: Basis, review: z.infer<typeof reviewSchema>, model = false) {
  const allowed = [...targets[b.stage ?? 'req'], '不适用', '冲突已处理']
  check(
    review.decisions.every(
      (d) =>
        allowed.includes(d.target) &&
        (d.cases
          ? b.stage === 'test' && d.target === '测试项' && new Set(d.cases).size === d.cases.length
          : d.target !== '测试项'),
    ),
    '关联位置不属于当前阶段',
    400,
  )
  const { hits, status, revision, policyRevision, prior, requirementPrior, developmentPrior, codingPrior } = await reread(
    b,
    review.ticket,
    model,
  )
  const decisions = new Map(review.decisions.map((d) => [d.ref, d]))
  check(
    hits.length === review.decisions.length && hits.every((h) => decisions.has(h.ref)),
    '请逐条核对本次检索结果',
    400,
  )
  check(hits.length || review.reason, '请说明未命中或检索失败时继续提交的原因', 400)
  return {
    revision,
    policyRevision,
    prior,
    requirementPrior,
    developmentPrior,
    codingPrior,
    status,
    reason: hits.length ? undefined : review.reason,
    references: hits.map(({ ref, document, chunk, digest, position }) => ({
      ...decisions.get(ref),
      document,
      chunk,
      digest,
      position,
    })),
  }
}
