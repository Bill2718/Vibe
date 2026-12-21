import { createHash, randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { audit } from './administration.ts'
import { fingerprint } from './receipts.ts'
import { methodContent, readMethodVersion, resolveComposition } from './methods.ts'
import type { Stage } from './skill-pack.ts'

type Owner = { sid: number; uid: number; login: string }
type Verify = (c: PoolClient, s: Owner, key: string, session: string) => Promise<void>
type Step = {
  position: number
  attempt: number
  version: number
  key: string
  required: boolean
  status: string
  digest: string
  confirmation?: string
  sha256?: string
  reason?: string
  summary?: string
  evidence?: string[]
  decision?: string
  skipReason?: string
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const enabled = () => process.env.VIBE_COMPOSITIONS === '1'
export async function pinComposition(
  c: PoolClient,
  sid: number,
  stage: Stage,
  key: string,
  protocol?: number,
) {
  if (!enabled()) return {}
  const config = await resolveComposition(c, sid, stage)
  if (!config.items.length) return {}
  check(protocol === 1, '此阶段配置了多个 Skill，请升级插件并刷新工作台', 409)
  const items = config.items.map((item, i) => ({ ...item, position: i + 1 }))
  const composition = { ...config, items }
  await c.query('INSERT INTO composition_runs(id,requirement_id,stage_id,snapshot) VALUES ($1,$2,$3,$4)', [
    key,
    stage === 'req' ? key : null,
    stage === 'req' ? null : key,
    composition,
  ])
  for (const { position, key: name, version, digest, required } of items)
    await c.query('INSERT INTO composition_steps VALUES ($1,$2,1,$3,$4,now())', [
      key,
      position,
      version,
      { key: name, required, digest, status: 'pending' },
    ])
  return { composition, nextStep: 1 }
}
async function steps(c: PoolClient, key: string): Promise<Step[]> {
  const rows = (
    await c.query(
      'SELECT DISTINCT ON(position) position,attempt,version,state FROM composition_steps WHERE run_id=$1 ORDER BY position,attempt DESC',
      [key],
    )
  ).rows
  return rows.map(({ state, ...row }) => ({ ...row, ...state }))
}
const current = (list: Step[]) => list.find((s) => !['completed', 'omitted', 'skipped'].includes(s.status))
function progress(list: Step[]) {
  const next = current(list)?.position ?? null
  return { steps: list.map(({ confirmation, ...rest }) => rest), next, ready: next === null }
}
export async function requireComposition(c: PoolClient, key: string) {
  const list = await steps(c, key)
  check(!list.length || (enabled() && !current(list)), '专业 Skill 尚未完成或组合已暂停，请查看执行记录', 409)
}
const sessionId = z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/)
const base = z.strictObject({ sessionId, attempt: z.int().positive(), requestId: z.uuid() })
const reason = z.string().trim().min(1).max(500)
const schemas = {
  decide: base.extend({ use: z.boolean(), reason }),
  read: base,
  loaded: base.extend({ sha256: z.string().length(64) }),
  result: base.extend({
    summary: z.string().trim().min(1).max(2000),
    evidence: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
  }),
  fail: base.extend({ reason }),
  retry: base,
}
async function material(c: PoolClient, step: Step) {
  const { files, digest } = await readMethodVersion(c, step.version)
  check(step.digest === digest, '专业 Skill 版本校验失败', 409)
  const content = methodContent(files)
  check(Buffer.byteLength(content) <= 65536, '方法上下文超限，请精简说明后重新发起', 422)
  return { content, sha256: hash(content) }
}
async function save(c: PoolClient, key: string, step: Step) {
  const { position, attempt, version, ...state } = step
  await c.query(
    'UPDATE composition_steps SET state=$4,updated=clock_timestamp() WHERE run_id=$1 AND position=$2 AND attempt=$3',
    [key, position, attempt, state],
  )
}
export function installSteps(api: Router, root: string, verify: Verify) {
  api.post([root + '/:runId/progress', root + '/:runId/steps/:position/:op'], async (req, res) => {
    const p = req.params as Record<string, string>
    const key = z.uuid().parse(p.runId),
      s = { sid: id.parse(p.sid), uid: res.locals.user.id, login: res.locals.token }
    const session = sessionId.parse(req.body?.sessionId)
    res.json(
      await transaction(async (c) => {
        await verify(c, s, key, session)
        const list = await steps(c, key)
        check(list.length && enabled(), '本次运行未启用组合', 409)
        if (!p.op) return progress(list)
        const op = z.enum(['decide', 'read', 'loaded', 'result', 'fail', 'retry']).parse(p.op)
        const input = schemas[op].parse(req.body),
          pos = id.parse(p.position)
        const args = [key, input.requestId],
          digest = fingerprint({ pos, op, input })
        const old = (
          await c.query(
            'SELECT input_hash,receipt FROM composition_events WHERE run_id=$1 AND request_id=$2',
            args,
          )
        ).rows[0]
        if (old) {
          if (op === 'read')
            check(
              current(list)?.position === pos && current(list)?.attempt === input.attempt,
              '该步骤已结束',
              409,
            )
          check(old.input_hash === digest, '重复请求的内容已变化', 409)
          return op === 'read' ? { ...old.receipt, ...(await material(c, list[pos - 1])) } : old.receipt
        }
        const step = current(list)
        check(
          step && step.position === pos && step.attempt === input.attempt,
          '执行顺序或尝试编号已变化，请刷新进度',
          409,
        )
        const expect = (ok: boolean) => check(ok, '此步骤当前不允许该操作，请刷新进度', 409)
        let data
        switch (op) {
          case 'decide': {
            expect(!step.required && step.status === 'pending')
            const { use, reason } = schemas.decide.parse(input)
            step.status = use ? 'selected' : 'omitted'
            step.decision = reason
            break
          }
          case 'read':
            expect(
              (step.required && step.status === 'pending') ||
                ['selected', 'reading', 'loaded'].includes(step.status),
            )
            data = await material(c, step)
            step.sha256 = data.sha256
            if (step.status !== 'loaded') step.status = 'reading'
            break
          case 'loaded':
            expect(
              ['reading', 'loaded'].includes(step.status) &&
                step.sha256 === schemas.loaded.parse(input).sha256,
            )
            step.status = 'loaded'
            break
          case 'result': {
            expect(step.status === 'loaded')
            const { summary, evidence } = schemas.result.parse(input)
            Object.assign(step, { status: 'completed', summary, evidence })
            break
          }
          case 'fail':
            expect(step.status !== 'failed' && (step.required || step.status !== 'pending'))
            Object.assign(step, {
              status: 'failed',
              confirmation: randomUUID(),
              reason: schemas.fail.parse(input).reason,
            })
            break
          case 'retry':
            expect(step.status === 'failed')
            await c.query('INSERT INTO composition_steps VALUES ($1,$2,$3,$4,$5,now())', [
              key,
              pos,
              step.attempt + 1,
              step.version,
              {
                key: step.key,
                digest: step.digest,
                required: step.required,
                decision: step.decision,
                status: step.required ? 'pending' : 'selected',
              },
            ])
            break
        }
        if (op !== 'retry') await save(c, key, step)
        const receipt = progress(await steps(c, key))
        await c.query('INSERT INTO composition_events VALUES($1,$2,$3,$4,$5,$6,$7,now())', [
          ...args,
          pos,
          input.attempt,
          op,
          digest,
          receipt,
        ])
        return { ...receipt, ...data }
      }),
    )
  })
}

// The model-facing progress route never returns a confirmation credential.
const history = `SELECT cr.id AS "runId",coalesce(t.stage,'req') stage,coalesce(t.created,r.created) created,
 cr.snapshot->>'source' AS source, cr.snapshot->'revision' AS revision,
 cr.snapshot->'defaultRevision' AS "defaultRevision",
 coalesce(t.session_id,r.session_id) session,coalesce(t.result,r.result) result,
 (coalesce(t.stopped,r.stopped) IS NULL AND coalesce(t.result,r.result) IS NULL AND
 coalesce(t.expires,r.expires)>now() AND coalesce(t.login,r.login)=$3) active
 FROM composition_runs cr LEFT JOIN requirement_runs r ON cr.requirement_id=r.id
 LEFT JOIN stage_runs t ON cr.stage_id=t.id WHERE coalesce(t.sid,r.sid)=$1 AND coalesce(t.uid,r.uid)=$2`
export function installHistory(api: Router, reqVerify: Verify, stageVerify: Verify) {
  const root = '/systems/:sid/method-runs'
  api.get(root, async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id
    res.set('Cache-Control', 'no-store').json(
      await transaction(async (c) => {
        const system = await authorize(c, uid, sid)
        const rows = (
          await c.query(history + ' ORDER BY created DESC LIMIT 100', [sid, uid, res.locals.token])
        ).rows
        const visible = rows.filter((row) =>
          system.roles.includes(row.stage === 'devDesign' ? 'dev' : row.stage),
        )
        const batch = await c.query(
          `SELECT DISTINCT ON(run_id,position) run_id,position,attempt,version,state
     FROM composition_steps WHERE run_id=ANY($1::uuid[]) ORDER BY run_id,position,attempt DESC`,
          [visible.map((row) => row.runId)],
        )
        const grouped = new Map<string, Step[]>()
        for (const { run_id, state, ...entry } of batch.rows) {
          if (!grouped.has(run_id)) grouped.set(run_id, [])
          grouped.get(run_id)!.push({ ...entry, ...state })
        }
        const items = visible.map(({ session, ...row }) => {
          const list = grouped.get(row.runId) ?? []
          const active = row.active && enabled()
          return { ...row, active, steps: active ? list : progress(list).steps }
        })
        return { items }
      }),
    )
  })
  api.post(root + '/:runId/skip', async (req, res) => {
    const s = { uid: res.locals.user.id, sid: id.parse(req.params.sid), login: res.locals.token }
    const key = z.uuid().parse(req.params.runId)
    const input = z
      .strictObject({
        position: z.int().positive(),
        attempt: z.int().positive(),
        reason,
        confirmation: z.uuid(),
      })
      .parse(req.body)
    res.json(
      await transaction(async (c) => {
        const row = (await c.query(history + ' AND cr.id=$4', [s.sid, s.uid, s.login, key])).rows[0]
        check(row?.active && enabled(), '无法确认，请在原登录会话查看当前运行', 409)
        await (row.stage === 'req' ? reqVerify : stageVerify)(c, s, key, row.session)
        const step = current(await steps(c, key))
        check(
          step &&
            step.status === 'failed' &&
            step.position === input.position &&
            step.attempt === input.attempt &&
            step.confirmation === input.confirmation,
          '确认已失效，请刷新执行记录',
          409,
        )
        delete step.confirmation
        step.status = 'skipped'
        step.skipReason = input.reason
        await save(c, key, step)
        await audit(c, s.uid, s.sid, 'method.skip', {
          runId: key,
          position: step.position,
          attempt: step.attempt,
          version: step.version,
          reason: input.reason,
        })
        return { ok: true }
      }),
    )
  })
}
