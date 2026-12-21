import {installSteps,pinComposition,requireComposition} from './composition-runs.ts'
import { pinTools, runTools } from './mcp-grants.ts'
import { policy } from './policies.ts'
import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { audit } from './administration.ts'
import { authorize, check, id, transaction } from './core.ts'
import { current } from './knowledge.ts'
import { catalog, pilot, runtimeReady } from './skills.ts'
import { previewPack } from './skill-pack.ts'
import { fingerprint } from './receipts.ts'

const uuid = z.uuid()
const sessionId = z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/)
const auth = z.strictObject({ sessionId })
const start = auth.extend({ compositionProtocol:z.literal(1).optional(),
  skill: z.literal('vibe-requirement'),
  action: z.enum(['new', 'edit']),
  record: id.nullable(),
  base: z.int().nonnegative(),
})
export const proof = auth.extend({ runId: uuid, revision: z.int().positive(), searchId: uuid.optional() })
const payload = z.strictObject({
  requestId: uuid,
  kind: z.literal('req'),
  num: id.optional(),
  base: z.int().nonnegative(),
  content: z.strictObject({
    title: z
      .string()
      .max(180)
      .refine((t) => !!t.trim()),
    doc: z.unknown(),
  }),
  knowledge: z.record(z.string(), z.unknown()).optional(),
})
type Owner = { sid: number; uid: number; login: string }
type System = { managed_req: boolean; req_epoch: number; root: boolean }
const selected = async (c: PoolClient, s: Owner) =>
  (await catalog(c, { ...s, admin: false })).items.find((x) => x.stage === 'req')!
async function binding(c: PoolClient, sid: number) {
  const row = await current(c, sid)
  return row.state === 'active' ? row.revision : null
}
async function target(c: PoolClient, s: Owner, system: System, record: number | null, base: number) {
  if (!record) {
    check(base === 0, '新建需求不能指定版本', 400)
    return null
  }
  const {
    rows: [row],
  } = await c.query(
    `SELECT r.num,r.version,q.maintainer FROM records r JOIN requirements q USING(sid,num)
    WHERE r.sid=$1 AND r.id=$2 AND r.kind='req' AND NOT EXISTS
    (SELECT 1 FROM records n WHERE n.sid=r.sid AND n.num=r.num AND n.kind='req' AND n.version>r.version)`,
    [s.sid, record],
  )
  check(row && row.version === base, '需求已更新或不存在，请重新打开', 409)
  check(system.root || row.maintainer === s.uid, '仅需求维护人可编辑')
  return row.num
}
async function assemble(c: PoolClient, version: number, edit: boolean) {
  const {
    rows: [pack],
  } = await c.query("SELECT files FROM skill_versions WHERE id=$1 AND stage='req'", [version])
  check(pack, '需求版本不可用', 409)
  const snapshot = previewPack('req', pack.files, edit ? 'edit' : 'new')
  check(snapshot.trialSizeOk, '需求正文超过 64 KiB', 409)
  return snapshot
}
async function create(c: PoolClient, s: Owner, system: System, input: unknown) {
  check(pilot && system.managed_req, '系统未启用需求 Skill', 409)
  const t = start.parse(input)
  check((t.action === 'new') === (t.record === null), '需求目标不符', 400)
  const num = await target(c, s, system, t.record, t.base)
  await c.query('SELECT pg_advisory_xact_lock(868603)')
  const { version } = await selected(c, s)
  check(version, '请先选用需求版', 409)
  const snap = await assemble(c, version, !!t.record)
  const runId = randomUUID(),
    { uid, sid } = s
  const knowledgeRevision = await binding(c, sid)
  const snapshot = await policy(c, sid, 'req')
  check(!knowledgeRevision || snapshot.config.allowModel, '本阶段知识仅供人工检索，请使用表单核对', 403)
  await c.query(
    `INSERT INTO requirement_runs(id,sid,uid,login,session_id,epoch,knowledge_revision,num,base,target,version,digest,sha256,files,policy,mcp_refs)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      runId,
      sid,
      uid,
      s.login,
      t.sessionId,
      system.req_epoch,
      knowledgeRevision,
      num,
      t.base,
      t.record,
      version,
      snap.digest,
      snap.sha256,
      JSON.stringify(snap.files), snapshot, await pinTools(c,s.sid,'req'),
    ],
  )
  await audit(c, uid, sid, 'requirement.start', { runId, version, target: t.record, sha256: snap.sha256 })
  return { ...await pinComposition(c,s.sid,'req',runId,t.compositionProtocol), ...t, runId, sid, uid, version: String(version), sha256: snap.sha256, knowledgeRevision }
}

export async function ownedRun(c: PoolClient, s: Owner, runId: string, session: string) {
  const {
    rows: [r],
  } = await c.query(
    `SELECT *,expires>clock_timestamp() AS live FROM requirement_runs
    WHERE id=$1 AND sid=$2 AND uid=$3 AND login=$4 AND session_id=$5 FOR UPDATE`,
    [runId, s.sid, s.uid, s.login, session],
  )
  check(r, '运行不存在或登录会话不匹配', 404)
  return r
}
type Run = Awaited<ReturnType<typeof ownedRun>>
async function valid(c: PoolClient, s: Owner, system: System, r: Run, loaded = true) {
  check(
    pilot && system.managed_req && system.req_epoch === r.epoch && !r.stopped && r.live && !r.result,
    '运行已结束或被暂停，请重新进入',
    409,
  )
  check(!loaded || r.loaded, '请先在 DSH 回读需求 Skill', 409)
  check(r.knowledge_revision === (await binding(c, s.sid)), '知识库配置已变化，请重新进入', 409)
  await target(c, s, system, r.target, r.base)
}
function basis(r: Run, request: z.infer<typeof payload>, searchId?: string) {
  check((request.num ?? null) === r.num && request.base === r.base, '需求目标与运行不一致', 409)
  check(
    r.knowledge_revision !== null
      ? request.knowledge && searchId && searchId === r.search_id && searchId !== request.requestId
      : !request.knowledge && !searchId,
    '知识依据未更新，请重新检索',
    409,
  )
}
export async function verifySubmission(
  c: PoolClient,
  s: Owner,
  system: System,
  r: Run,
  info: z.infer<typeof proof>,
  request: unknown,
) {
  await valid(c, s, system, r)
  await requireComposition(c,r.id)
  const data = payload.parse(request)
  basis(r, data, info.searchId)
  check(
    r.revision === info.revision && r.operation === data.requestId && r.preview === fingerprint(request),
    '确认已失效，请重新预览后提交',
    409,
  )
}
export async function checkSearch(
  s: Owner,
  runId: string,
  session: string,
  requestId: string,
  num: number | undefined,
  base: number,
) {
  await transaction(async (c) => {
    const sys = await authorize(c, s.uid, s.sid, 'req', true)
    const r = await ownedRun(c, s, runId, session)
    await valid(c, s, sys, r)
    check(
      r.search_id === requestId && !r.preview && r.num === (num ?? null) && r.base === base,
      '检索与当前运行不符',
      409,
    )
  })
}

async function action(c: PoolClient, s: Owner, system: System, runId: string, op: string, input: unknown) {
  const session = z.object({ sessionId }).parse(input).sessionId
  const r = await ownedRun(c, s, runId, session)
  await valid(c, s, system, r, !['requirement', 'loaded'].includes(op))
  if (op === 'requirement') {
    const snap = await assemble(c, r.version, !!r.target)
    check(snap.sha256 === r.sha256 && snap.digest === r.digest, '运行内容已变化', 409)
    if (!r.first_read) await c.query('UPDATE requirement_runs SET first_read=now() WHERE id=$1', [runId])
    return { runId, version: String(r.version), content: snap.content }
  }
  if (op === 'loaded') {
    const ack = auth.extend({ source: z.templateLiteral(['vibe-run-', uuid]), sha256: z.string() }).parse(input)
    check(r.first_read && ack.sha256 === r.sha256, '回读顺序或摘要不符', 409)
    await c.query('UPDATE requirement_runs SET loaded=now(),source=$2 WHERE id=$1 AND loaded IS NULL', [
      runId,
      ack.source,
    ])
    const mcp = await runTools(c,s.sid,'req',r.mcp_refs)
    return {runId,ok:true,...(mcp.length && {mcp})}
  }
  if (op === 'invalidate') {
    const { searchId } = auth.extend({ searchId: uuid.optional() }).parse(input)
    await c.query(
      `UPDATE requirement_runs SET preview=NULL,operation=NULL,revision=revision+1,
      search_id=coalesce($2,search_id) WHERE id=$1`,
      [runId, searchId],
    )
  }
  if (op === 'prepare') {
    await requireComposition(c,runId)
    const { request, searchId } = auth.extend({ request: payload, searchId: uuid.optional() }).parse(input)
    basis(r, request, searchId)
    const {
      rows: [saved],
    } = await c.query(
      `UPDATE requirement_runs SET revision=revision+1,preview=$2,operation=$3
      WHERE id=$1 RETURNING revision`,
      [runId, fingerprint(request), request.requestId],
    )
    return saved
  }
  return { ok: true }
}

export async function verifyRequirementStep(c:PoolClient,s:Owner,key:string,session:string){
  const system=await authorize(c,s.uid,s.sid,'req',true)
  await valid(c,s,system,await ownedRun(c,s,key,session))
}
export function installRequirements(api: Router) {
  const root = '/systems/:sid/requirement-runs'
  installSteps(api,root,verifyRequirementStep)
  api.post('/systems/:sid/skills/runtime', async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id
    const input = z
      .strictObject({ enabled: z.boolean(), revision: z.int().nonnegative(), version: id.optional() })
      .parse(req.body)
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, uid, sid, 'admin', true)
        check(system.enabled && (!input.enabled || pilot), '服务端尚未开放需求试点', 409)
        check(system.req_epoch === input.revision, '运行配置已更新，请刷新', 409)
        await c.query('SELECT pg_advisory_xact_lock(868603)')
        if (input.enabled) {
          const item = await selected(c, { sid, uid, login: res.locals.token })
          check(input.version && item.version === input.version, '选用版本已变化', 409)
          await runtimeReady(c, item.version)
        }
        await c.query('UPDATE systems SET managed_req=$2,req_epoch=req_epoch+1 WHERE id=$1', [sid, input.enabled])
        if (!input.enabled)
          await c.query('UPDATE requirement_runs SET stopped=now() WHERE sid=$1 AND stopped IS NULL AND result IS NULL AND expires>now()', [sid])
        await audit(c, uid, sid, 'requirement.runtime', input)
        return { ok: true }
      }),
    )
  })
  api.get(root, async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        await authorize(c, res.locals.user.id, sid, 'admin')
        return (
          await c.query(
            `SELECT id,uid,num,base,version,created,loaded,stopped,expires<=now() AS expired,
        result,sha256,policy FROM requirement_runs WHERE sid=$1 ORDER BY created DESC LIMIT 20`,
            [sid],
          )
        ).rows
      }),
    )
  })
  api.post(root + '/:runId/submit', async (req, res) => {
    const { record } = await import('./records.ts')
    res.json(
      await record(
        id.parse(req.params.sid),
        res.locals.user.id,
        req.body,
        res.locals.token,
        uuid.parse(req.params.runId),
      ),
    )
  })
  api.post(
    [
      root,
      ...['requirement', 'loaded', 'invalidate', 'prepare', 'check', 'stop'].map((op) => root + '/:runId/' + op),
    ],
    async (req, res) => {
      const params = req.params as Record<string, string>
      const s = { sid: id.parse(params.sid), uid: res.locals.user.id, login: res.locals.token }
      const op = req.path.split('/').filter(Boolean).at(-1)!
      res.json(
        await transaction(async (c) => {
          if (op === 'stop') {
            const system = await authorize(c, s.uid, s.sid, undefined, true)
            const key = uuid.parse(params.runId)
            const result = await c.query(
              `UPDATE requirement_runs SET stopped=now() WHERE sid=$1 AND id=$2 AND stopped IS NULL
          AND result IS NULL AND ($3 OR (uid=$4 AND login=$5 AND session_id=$6))`,
              [s.sid, key, system.roles.includes('admin'), s.uid, s.login, req.body?.sessionId ?? null],
            )
            check(result.rowCount, '运行不存在或不可停止', 404)
            await audit(c, s.uid, s.sid, 'requirement.stop', { runId: key })
            return { ok: true }
          }
          const system = await authorize(c, s.uid, s.sid, 'req', true)
          return params.runId
            ? action(c, s, system, uuid.parse(params.runId), op, req.body)
            : create(c, s, system, req.body)
        }),
      )
    },
  )
}

export async function mcpRequirement(c: PoolClient, s: Owner, runId: string, session: string) {
  const system = await authorize(c, s.uid, s.sid, 'req', true)
  const r = await ownedRun(c, s, runId, session)
  await valid(c, s, system, r)
  return r.mcp_refs
}
