import { graphReview, linkGraph } from './graphs.ts'
import { current } from './knowledge.ts'
import { prepareReview, reviewSchema } from './record-knowledge.ts'
import { fingerprint, receipt } from './receipts.ts'
import { z } from 'zod'
import { analysisEnabled, authorize, transaction, check, id, text } from './core.ts'
import { parseDocument } from './document.ts'
import type { AttachmentRef } from './blocknote.ts'
import { publishFiles } from './attachments.ts'
import { timing, linkTime } from './schedule.ts'
import { publicRepo } from './git.ts'

export function designScope(system: {
  sourceAccess?: boolean
  repo: Record<string, string> | null
  analysis_cloud: boolean
  design_cloud: boolean
  analysis_dirs: string[]
}) {
  const repo = system.sourceAccess === false ? null : publicRepo(system.repo)
  const directories =
    analysisEnabled && repo && system.analysis_cloud && system.design_cloud
      ? system.analysis_dirs
      : []
  return { bindingId: repo?.bindingId ?? null, directories, scope: fingerprint([repo, directories]) }
}
export function developmentScope(system: Parameters<typeof designScope>[0] & { development_cloud: boolean }) {
  return designScope({ ...system, design_cloud: system.development_cloud })
}
const sessionEvidence = z.strictObject({
  scope: z.string().regex(/^[a-f0-9]{64}$/),
  sha: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  references: z.array(z.strictObject({ path: z.string().min(1).max(1024), from: id, to: id })).max(80),
})
function validateReferences(
  references: z.infer<typeof sessionEvidence>['references'],
  sha: string | undefined,
  directories: string[],
) {
  check(
    references.every(
      (r) =>
        sha &&
        r.from <= r.to &&
        !r.path.startsWith('/') &&
        !r.path.includes('\\') &&
        r.path.split('/').every((x) => x && !x.startsWith('.')) &&
        directories.some((d) => d === '.' || r.path === d || r.path.startsWith(d + '/')),
    ),
    '无效的引用位置',
    400,
  )
}
const envelope = z.object({
  requestId: z.uuid().optional(),
  timing: timing.optional(),
  designSession: sessionEvidence.optional(),
  developmentSession: z
    .strictObject({
      scope: z.string().length(64),
      references: sessionEvidence.shape.references.optional(),
      sha: sessionEvidence.shape.sha.unwrap(),
    })
    .optional(),
  designAnalysis: z.uuid().optional(),
  analysis: z.uuid().optional(),
  graph: graphReview.optional(),
  knowledge: reviewSchema.optional(),
  kind: z.enum(['req', 'design', 'devDesign', 'dev', 'test']),
  num: id.optional(),
  base: z.number().int().nonnegative(),
  parent: id.optional(),
  content: z.record(z.string(), z.unknown()),
})
const body = z.string().trim().max(40000)
const item = z.object({ scene: body, expected: body, actual: body.optional() })
const rich = {
  devDesign: z.object({ doc: z.unknown() }),
  req: z.object({ title: text, doc: z.unknown() }),
  design: z.object({ doc: z.unknown() }),
  test: z.object({ result: z.enum(['通过', '未通过', '未完成']), doc: z.unknown() }),
}
// Keep existing clients and historical structured records readable.
const forms = {
  req: z.object({
    title: text,
    background: body,
    goal: body,
    detail: body.min(1),
    sections: z.array(z.object({ heading: text, paragraph: body.min(1) })).default([]),
    cases: z.array(item),
    notes: body,
  }),
  design: z.object({ business: body.min(1), technical: body, ui: body, tasks: body, verify: body }),
  dev: z.object({
    changes: body.min(1),
    self: body,
    notes: body,
    sha: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    bindingId: z.uuid(),
    message: z.string().trim().max(500).optional(),
  }),
  test: z.object({
    environment: body,
    cases: z.array(item),
    issues: body,
    result: z.enum(['通过', '未通过', '未完成']),
  }),
}
// Match only the first cell of a real test row, never a TC mentioned in prose or evidence.
function checkTestLinks(content: Record<string, unknown>, review: z.infer<typeof reviewSchema>) {
  const links = new Set(review.decisions.flatMap(d => d.cases ?? []))
  if (!links.size) return
  const seen = new Set<string>()
  function row(name: string) {
    const key = /^TC-[0-9]{1,6}(?![a-zA-Z0-9_-])/.exec(name.trim())?.[0]
    if (!key) return
    check(!seen.has(key), '测试项编号重复', 400)
    seen.add(key)
  }
  type Text = { text?: string; content?: Text[] }
  type Block = { type: string; content?: { rows?: { cells: { content: Text[] }[] }[] }; children?: Block[] }
  const plain = (runs: Text[]): string => runs.map(t => t.text ?? plain(t.content ?? [])).join('')
  function visit(blocks: Block[]) {
    for (const b of blocks) {
      if (b.type === 'table') for (const r of b.content?.rows ?? []) {
        if (r.cells.length === 5) row(plain(r.cells[0].content))
      }
      if (b.children) visit(b.children)
    }
  }
  visit((content.doc as { blocks?: Block[] })?.blocks ?? [])
  for (const item of (content.cases ?? []) as {scene: string}[]) row(item.scene)
  check([...links].every(id => seen.has(id)), '关联的测试项已删除或编号不匹配，请重新核对', 400)
}

export async function record(sid: number, uid: number, input: unknown, token: string) {
  const e = envelope.parse(input)
  const kind = e.kind
  const stage = kind === 'devDesign' ? 'dev' : kind
  const key = e.requestId
  const hash = key ? fingerprint(e) : undefined
  const files: AttachmentRef[] = []
  const content: Record<string, unknown> =
    kind === 'devDesign' || (kind !== 'dev' && 'doc' in e.content)
      ? { ...rich[kind].parse(e.content), doc: parseDocument(e.content.doc, files) }
      : forms[kind].parse(e.content)
  let knowledge: Awaited<ReturnType<typeof prepareReview>> | undefined
  if (e.knowledge) {
    if (key) {
      const saved = await transaction(async c => {
        await authorize(c, uid, sid, stage)
        return receipt(c, sid, uid, key, hash)
      })
      if (saved) return saved
    }
    if (kind === 'test') checkTestLinks(content, e.knowledge)
    const sha = kind === 'dev' ? e.developmentSession?.sha ?? String(content.sha) : undefined
    knowledge = await prepareReview(
      { sid, uid, stage: kind, parent: e.parent, num: e.num, base: e.base, requestId: key, sha },
      e.knowledge,
      kind === 'dev' && !!e.developmentSession,
    )
  }
  return transaction(async (c) => {
    const system = await authorize(c, uid, sid, stage, true)
    // Authorization holds the system row lock until the receipt is committed.
    if (key) {
      const saved = await receipt(c, sid, uid, key, hash)
      if (saved) return saved
    }
    const binding = await current(c, sid)
    check(binding.state === 'active' ? knowledge?.revision === binding.revision : !knowledge,
      '请先核对当前系统的知识参考，配置变更后需重新打开编辑器', 409)
    check(!e.analysis,'请使用新版 DSH 需求会话',409)
    check(!e.graph || kind==='req','知识图谱仅用于需求分析',400)
    if (e.developmentSession || kind==='dev' || e.designSession?.sha) check(system.sourceAccess,'需要本系统源码授权')
    if (e.designAnalysis) check(kind === 'design' && analysisEnabled, '方案分析不可用', 400)
    let designEvidence: unknown = e.designAnalysis
      ? await (
          await import('./design.ts')
        ).verifyDesign(
          c,
          { sid, uid, token, num: e.num!, base: e.base, parent: e.parent! },
          e.designAnalysis,
          content.doc,
        )
      : null
    if (e.designSession) {
      check(kind === 'design' && !e.designAnalysis, '方案依据类型错误', 400)
      const { scope, directories, bindingId } = designScope(system)
      const trace = e.designSession
      check(scope === trace.scope, '代码授权或仓库已变更，请重新打开方案', 409)
      check(!trace.sha || directories.length > 0, '方案代码授权已失效', 409)
      validateReferences(trace.references, trace.sha, directories)
      designEvidence = {
        parent: e.parent,
        uses: [
          {
            skill: 'vibe-design',
            engine: 'desktop-session',
            reviewed: false,
            source: 'client-reported',
            bindingId,
            branch: system.repo?.branch,
            sha: trace.sha,
            status: trace.references.length ? 'partial' : 'unverified',
            references: trace.references,
          },
        ],
      }
    }
    if (e.developmentSession) {
      const scope = developmentScope(system)
      check(
        stage === 'dev' && scope.directories.length && scope.scope === e.developmentSession.scope,
        '开发授权已变化，请重新进入',
        409,
      )
      if (kind === 'dev') {
        const latest = await c.query(
          "SELECT id,content FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign' ORDER BY version DESC LIMIT 1",
          [sid, e.num],
        )
        const row = latest.rows[0]
        check(
          row &&
            row.id === e.parent &&
            row.content.developmentSession?.scope === scope.scope &&
            row.content.developmentSession.sha === e.developmentSession.sha,
          '开发设计或基线已变化',
          409,
        )
      }
      if (e.developmentSession.references) {
        check(kind === 'devDesign', '代码依据仅适用于开发设计', 400)
        validateReferences(e.developmentSession.references, e.developmentSession.sha, scope.directories)
      }
      content.developmentSession = e.developmentSession
    }
    let num = e.num
    if (!num) {
      check(kind === 'req' && e.base === 0, '请选择当前系统的需求', 400)
      num = system.counter + 1
      await c.query('UPDATE systems SET counter=counter+1 WHERE id=$1', [sid])
      await c.query(
        'INSERT INTO requirements(sid,num,proposer,maintainer,created) VALUES($1,$2,$3,$3,now())',
        [sid, num, uid],
      )
    }
    const {
      rows: [latest],
    } = await c.query(
      'SELECT * FROM records WHERE sid=$1 AND num=$2 AND kind=$3 ORDER BY version DESC LIMIT 1',
      [sid, num, kind],
    )
    if (kind === 'req') {
      check(!e.parent && (!e.num || latest), '需求不存在', 404)
      if (latest) {
        const {
          rows: [requirement],
        } = await c.query('SELECT maintainer FROM requirements WHERE sid=$1 AND num=$2 FOR UPDATE', [
          sid,
          num,
        ])
        check(requirement && (system.root || requirement.maintainer === uid), '仅需求维护人可编辑需求')
      }
    } else {
      const hasDetail =
        kind === 'dev' &&
        (
          await c.query("SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign' LIMIT 1", [
            sid,
            num,
          ])
        ).rowCount
      const parentKind = {
        design: 'req',
        devDesign: 'design',
        dev: hasDetail ? 'devDesign' : 'design',
        test: 'dev',
      }[kind]
      check(
        e.parent &&
          (
            await c.query('SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND id=$3 AND kind=$4', [
              sid,
              num,
              e.parent,
              parentKind,
            ])
          ).rowCount,
        hasDetail ? '请选择同一需求的开发设计版本，若列表未更新请刷新' : '请选择本系统同一需求的上游记录',
        400,
      )
    }
    if (kind === 'dev') {
      const repo = publicRepo(system.repo)
      check(repo && content.bindingId === repo.bindingId, '仓库绑定已更新，请刷新后重新选择提交', 409)
      // Client supplied metadata is a declaration, not server-verified Git history.
      content.git = {
        sha: content.sha,
        message: content.message || '',
        branch: repo.branch,
        repoId: repo.bindingId,
      }
      delete content.sha
      delete content.message
      delete content.bindingId
    }
    check(e.base === (latest?.version || 0), '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
    const {
      rows: [row],
    } = await c.query(
      `INSERT INTO records(sid,num,kind,version,parent,uid,content)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,num,version`,
      [sid, num, kind, e.base + 1, e.parent || null, uid, content],
    )
    if (knowledge) await c.query(
      'INSERT INTO record_knowledge(record,sid,revision,review) VALUES($1,$2,$3,$4)',
      [row.id, sid, knowledge.revision, knowledge])
    if (designEvidence) await c.query('INSERT INTO design_evidence VALUES($1,$2)', [row.id, designEvidence])
    if (e.graph) await linkGraph(c,sid,uid,token,e.num,e.base,row.id,e.graph)
    await publishFiles(c, sid, uid, kind, row.id, files)
    await linkTime(c, sid, uid, system, stage, num!, row.id, !e.num, e.timing)
    if (key)
      await c.query(
        'INSERT INTO submission_receipts(sid,uid,request_id,fingerprint,record_id,num) VALUES($1,$2,$3,$4,$5,$6)',
        [sid, uid, key, hash, row.id, num],
      )
    return row
  })
}
