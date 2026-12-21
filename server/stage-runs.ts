import {installSteps,pinComposition,requireComposition} from './composition-runs.ts'
import { pinTools, runTools } from './mcp-grants.ts'
import { policy } from './policies.ts'
import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { audit } from './administration.ts'
import { current } from './knowledge.ts'
import { catalog, stagePilot } from './skills.ts'
import { stageSnapshot, stages } from './skill-pack.ts'
import { fingerprint } from './receipts.ts'

const stage = stages.exclude(['req'])
type Stage = z.infer<typeof stage>
const parentKind = { design: 'req', devDesign: 'design', dev: 'devDesign', test: 'dev' }
const auth = z.strictObject({ sessionId: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/) })
const start = auth.extend({ compositionProtocol:z.literal(1).optional(), policyProtocol: z.union([z.literal(1),z.literal(2)]).optional(), stage, num: id, parent: id, base: z.int().nonnegative(), retest: id.optional() })
export const stageProof = auth.extend({ runId: z.uuid(), revision: z.int().positive() })
type Owner = { sid: number; uid: number; login: string }
type Client = PoolClient
const role = (key: Stage) => (key === 'devDesign' ? 'dev' : key)
async function knowledge(c: Client, sid: number) {
  const k = await current(c, sid)
  return k.state === 'active' ? k.revision : null
}
async function assemble(c: Client, key: Stage, version: number, retest: boolean) {
  const {
    rows: [row],
  } = await c.query('SELECT files FROM skill_versions WHERE id=$1 AND stage=$2', [version, key])
  check(row, '阶段版本不存在', 409)
  return stageSnapshot(key, row.files, retest)
}
async function basis(c: Client, sid: number, t: Omit<z.infer<typeof start>, 'sessionId'>) {
  const {
    rows: [r],
  } = await c.query(
    `SELECT
 EXISTS(SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND id=$3 AND kind=$4) AS parent,
 COALESCE((SELECT max(version) FROM records WHERE sid=$1 AND num=$2 AND kind=$5),0) AS base,
 ($6::int IS NULL OR EXISTS(SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND kind='test' AND id=$6)) AS history,
 ($5<>'dev' OR $3=(SELECT id FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign' ORDER BY version DESC LIMIT 1)) AS latest`,
    [sid, t.num, t.parent, parentKind[t.stage], t.stage, t.retest ?? null],
  )
  check(
    r.parent && r.base === t.base && r.latest && r.history && (!t.retest || t.stage === 'test'),
    '上游、复测依据或当前版本不符，请重新打开',
    409,
  )
}
async function selected(c: Client, s: Owner, key: Stage) {
  await c.query('SELECT pg_advisory_xact_lock(868603)')
  return (await catalog(c, { ...s, admin: false })).items.find((x) => x.stage === key)!
}
async function create(c: Client, s: Owner, input: unknown) {
  const t = start.parse(input)
  await authorize(c, s.uid, s.sid, role(t.stage), true)
  const item = await selected(c, s, t.stage)
  check(item.runtimeEnabled && item.version, '本阶段尚未启用，请刷新工作台', 409)
  await basis(c, s.sid, t)
  const snapshot = await policy(c, s.sid, t.stage)
  const knowledgeRevision = await knowledge(c, s.sid)
  check(!knowledgeRevision || snapshot.config.allowModel, '本阶段知识仅供人工检索，请使用表单核对', 403)
  if (t.stage === 'devDesign' || t.stage === 'dev')
    check(t.policyProtocol === 2, '请升级 Vibe 插件以使用 DSH 模型配置', 409)
  const snap = await assemble(c, t.stage, item.version, !!t.retest)
  const runId = randomUUID()
  await c.query(
    `INSERT INTO stage_runs(id,sid,uid,login,session_id,stage,epoch,knowledge_revision,num,parent,base,retest,version,digest,sha256,files,policy,mcp_refs)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      runId,
      s.sid,
      s.uid,
      s.login,
      t.sessionId,
      t.stage,
      item.runtimeRevision,
      knowledgeRevision,
      t.num,
      t.parent,
      t.base,
      t.retest ?? null,
      item.version,
      snap.digest,
      snap.sha256,
      JSON.stringify(snap.files), snapshot, await pinTools(c,s.sid,t.stage),
    ],
  )
  await audit(c, s.uid, s.sid, 'skill.start', { runId, stage: t.stage, version: item.version, parent: t.parent })
  return { ...await pinComposition(c,s.sid,t.stage,runId,t.compositionProtocol), ...t, policy: snapshot, runId, sid: s.sid, uid: s.uid, version: String(item.version), sha256: snap.sha256 }
}
async function owned(c: Client, s: Owner, key: string, session: string) {
  const {
    rows: [r],
  } = await c.query(
    `SELECT r.*,r.expires>clock_timestamp() AND cfg.enabled AND cfg.revision=r.epoch AS live
 FROM stage_runs r JOIN skill_stage_settings cfg USING(sid,stage)
 WHERE r.id=$1 AND r.sid=$2 AND r.uid=$3 AND r.login=$4 AND r.session_id=$5 FOR UPDATE OF r`,
    [key, s.sid, s.uid, s.login, session],
  )
  check(r, '阶段运行不存在或会话不匹配', 404)
  return r
}
type Run = Awaited<ReturnType<typeof owned>>
async function valid(c: Client, r: Run, loaded = true) {
  check(stagePilot && r.live && !r.stopped && !r.result, '本次运行已失效，请重新进入', 409)
  check(!loaded || r.loaded, '请先在 DSH 回读阶段 Skill', 409)
  check(r.knowledge_revision === (await knowledge(c, r.sid)), '知识绑定已变更，请重新进入', 409)
  await basis(c, r.sid, r)
}
const shape = z.object({
  kind: stage,
  base: z.int().nonnegative(),
  num: id,
  parent: id,
  requestId: z.uuid(),
  designSession: z.object({}).optional(),
  developmentSession: z.object({}).optional(),
})
function matches(r: Run, request: unknown) {
  const e = shape.parse(request)
  check(
    e.kind === r.stage && e.num === r.num && e.parent === r.parent && e.base === r.base,
    '阶段成果目标不匹配',
    409,
  )
  if (e.kind === 'design') check(e.designSession, '缺少方案会话依据', 409)
  if (e.kind === 'devDesign' || e.kind === 'dev') check(e.developmentSession, '缺少开发会话依据', 409)
}
export async function checkStageRecord(
  c: Client,
  s: Owner,
  proof: z.infer<typeof stageProof>,
  request: unknown,
  saved?: number,
) {
  const r = await owned(c, s, proof.runId, proof.sessionId)
  if (saved) {
    check(saved === r.result, '回执与运行不匹配', 409)
    return
  }
  await valid(c, r)
  await requireComposition(c,r.id)
  matches(r, request)
  check(
    r.revision === proof.revision && (r.stage === 'test' || r.preview === fingerprint(request)),
    '预览已变化，请重新确认',
    409,
  )
}
async function action(c: Client, s: Owner, runId: string, op: string, input: unknown) {
  const system = await authorize(c, s.uid, s.sid, undefined, true)
  if (op === 'stop' && system.roles.includes('admin')) {
    const stopped = await c.query(
      'UPDATE stage_runs SET stopped=now() WHERE id=$1 AND sid=$2 AND stopped IS NULL AND result IS NULL',
      [runId, s.sid],
    )
    check(stopped.rowCount, '运行不存在或已结束', 404)
    await audit(c, s.uid, s.sid, 'skill.stop', { runId })
    return { ok: true }
  }
  const { sessionId } = auth.loose().parse(input)
  const r = await owned(c, s, runId, sessionId)
  check(system.roles.includes(role(r.stage)))
  if (op === 'stop') {
    await c.query('UPDATE stage_runs SET stopped=now() WHERE id=$1 AND result IS NULL', [runId])
    return { ok: true }
  }
  await valid(c, r, !['read', 'loaded'].includes(op))
  if (op === 'read') {
    const snap = await assemble(c, r.stage, r.version, !!r.retest)
    check(snap.sha256 === r.sha256 && snap.digest === r.digest, '固定版本校验失败', 409)
    if (!r.first_read) await c.query('UPDATE stage_runs SET first_read=now() WHERE id=$1', [runId])
    return { runId, version: String(r.version), content: snap.content }
  }
  if (op === 'loaded') {
    const ack = auth
      .extend({ source: z.templateLiteral(['vibe-run-', z.uuid()]), sha256: z.string() })
      .parse(input)
    check(r.first_read && ack.sha256 === r.sha256, '回读顺序或摘要不符', 409)
    await c.query('UPDATE stage_runs SET loaded=coalesce(loaded,now()),source=$2 WHERE id=$1', [runId, ack.source])
    const mcp = await runTools(c,s.sid,r.stage,r.mcp_refs)
    return {runId,ok:true,...(mcp.length && {mcp})}
  }
  if (op === 'prepare') {
    await requireComposition(c,runId)
    const { request } = auth.extend({ request: z.record(z.string(), z.unknown()).optional() }).parse(input)
    if (r.stage === 'test') check(!request, '请通过测试表单采用报告', 400)
    else matches(r, request)
    return (
      await c.query('UPDATE stage_runs SET revision=revision+1,preview=$2 WHERE id=$1 RETURNING revision', [
        runId,
        request ? fingerprint(request) : null,
      ])
    ).rows[0]
  }
  return { ok: true }
}
export async function verifyStageStep(c:PoolClient,s:Owner,key:string,session:string){
  const system=await authorize(c,s.uid,s.sid,undefined,true)
  const run=await owned(c,s,key,session)
  check(system.roles.includes(role(run.stage)))
  await valid(c,run)
}
export function installStages(api: Router) {
  const root = '/systems/:sid/stage-runs'
  installSteps(api,root,verifyStageStep)
  api.post('/systems/:sid/skills/stages', async (req, res) => {
    const s = { sid: id.parse(req.params.sid), uid: res.locals.user.id, login: res.locals.token }
    const change = z
      .strictObject({ stage, version: id.optional(), revision: z.int().nonnegative(), enabled: z.boolean() })
      .parse(req.body)
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, s.uid, s.sid, 'admin', true)
        check(system.enabled, '系统已停用', 409)
        const item = await selected(c, s, change.stage)
        check(item.runtimeRevision === change.revision, '开关状态已变化，请刷新', 409)
        if (change.enabled) {
          check(stagePilot && change.version && item.version === change.version, '试点未开放或选用版已变更', 409)
          await assemble(c, change.stage, change.version, false)
          if (change.stage === 'test') await assemble(c, 'test', change.version, true)
        }
        await c.query(
          `INSERT INTO skill_stage_settings(sid,stage,enabled,revision) VALUES($1,$2,$3,1)
 ON CONFLICT(sid,stage) DO UPDATE SET enabled=$3,revision=skill_stage_settings.revision+1`,
          [s.sid, change.stage, change.enabled],
        )
        if (!change.enabled)
          await c.query(
            'UPDATE stage_runs SET stopped=now() WHERE sid=$1 AND stage=$2 AND stopped IS NULL AND result IS NULL AND expires>now()',
            [s.sid, change.stage],
          )
        await audit(c, s.uid, s.sid, 'skill.runtime', change)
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
            'SELECT id,uid,stage,version,created,loaded,stopped,expires<=now() AS expired,result,sha256,policy FROM stage_runs WHERE sid=$1 ORDER BY created DESC LIMIT 20',
            [sid],
          )
        ).rows
      }),
    )
  })
  api.post(
    [root, ...['read', 'loaded', 'check', 'prepare', 'stop'].map((op) => root + '/:runId/' + op)],
    async (req, res) => {
      const params = req.params as Record<string, string>
      const s = { sid: id.parse(params.sid), uid: res.locals.user.id, login: res.locals.token }
      res.json(
        await transaction((c) =>
          params.runId
            ? action(c, s, z.uuid().parse(params.runId), req.path.split('/').at(-1)!, req.body)
            : create(c, s, req.body),
        ),
      )
    },
  )
}

export async function mcpStage(c: Client, s: Owner, runId: string, session: string, key: Stage) {
  await authorize(c, s.uid, s.sid, role(key), true)
  const r = await owned(c, s, runId, session)
  check(r.stage === key, '阶段不匹配', 403)
  await valid(c, r)
  return r.mcp_refs
}
