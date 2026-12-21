import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { audit } from './administration.ts'
import { authorize, check, id, Problem, transaction } from './core.ts'
import { describe, grants, type Refs } from './mcp-grants.ts'
import { fingerprint } from './receipts.ts'
import { mcpRequirement } from './requirement-runs.ts'
import { mcpStage } from './stage-runs.ts'
import { stages } from './skill-pack.ts'

type Owner = { sid: number; uid: number; login: string }
const plain = (limit: number) => z.string().trim().min(1).max(limit)
  .refine((x) => !/[\x00-\x1f]|Bearer\s|sk-[\w-]{12,}|password\s*[:=]|api[_-]?key\s*[:=]/i.test(x))
const label = plain(64).refine((x) => /^[\p{L}\p{N}_.-]+$/u.test(x))
const alias = z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/)
const binding = z.strictObject({
  id: z.int().positive().optional(),
  revision: z.int().nonnegative(),
  alias,
  purpose: plain(160),
  stages: z.array(stages).min(1).max(5).refine((x) => new Set(x).size === x.length),
  entries: z.array(z.strictObject({ field: label, dictionary: label, meaning: plain(500) }))
    .min(1).max(24).refine((x) => new Set(x.map((e) => e.field)).size === x.length),
  confirmed: z.literal(true),
})
const query = z.strictObject({
  runId: z.uuid(),
  stage: stages,
  sessionId: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/),
  alias,
  inputs: z.strictObject({ field: label }),
})
async function access(c: PoolClient, s: Owner, admin = false) {
  const sys = await authorize(c, s.uid, s.sid, admin ? 'admin' : undefined, admin)
  check(sys.enabled, '系统已停用', 409)
  return sys.roles.includes('admin')
}
async function publish(s: Owner, input: unknown, pause: boolean) {
  return transaction(async (c) => {
    await access(c, s, true)
    const b = pause ? z.strictObject({ id, revision: id }).parse(input) : binding.parse(input)
    const rows = await grants(c, s.sid)
    const old = rows.find((g) => g.id === b.id)
    check(b.id ? old && old.revision === b.revision : b.revision === 0, '字典已变化，请刷新', 409)
    const value = 'entries' in b ? b : old
    check(value && (!pause || old?.enabled), '字典已暂停', 409)
    const { purpose, alias, entries, stages } = value
    if (!pause) {
      const others = rows.filter((g) => g.enabled && g.id !== b.id)
      check(!others.some((g) => g.alias === alias), '该别名已被占用', 409)
      check(others.length < 8, '每系统最多启用 8 项只读工具', 409)
    }
    const revision = b.revision + 1
    const args = [s.sid, alias, purpose, stages, fingerprint(entries), fingerprint(describeFields(entries)), revision, s.uid, !pause]
    const result = old
      ? await c.query(`UPDATE mcp_grants SET alias=$2,purpose=$3,stages=$4,config_hash=$5,schema_hash=$6,
          revision=$7,actor=$8,enabled=$9,updated=now() WHERE sid=$1 AND id=$10 RETURNING id`, [...args, old.id])
      : await c.query(`INSERT INTO mcp_grants(sid,alias,purpose,stages,config_hash,schema_hash,revision,actor,enabled,service,tool)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'vibe',$10) RETURNING id`, [...args, randomUUID()])
    const saved = { id: result.rows[0].id, revision }
    await c.query(`INSERT INTO vibe_dictionaries(grant_id,revision,alias,purpose,stages,entries,enabled,actor)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [saved.id, revision, alias, purpose, stages, JSON.stringify(entries), !pause, s.uid])
    await audit(c, s.uid, s.sid, pause ? 'mcp.pause' : 'mcp.bind', { ...saved, alias, stages })
    return saved
  })
}
function describeFields(entries: {field: string}[]) {
  return { field: entries.map((e) => e.field), outputs: ['meaning','dictionary'] }
}
async function invoke(s: Owner, q: z.infer<typeof query>) {
  const started = Date.now()
  // The stage guards lock the system before the run. Publish and pause take the same system lock.
  const result = await transaction(async (c) => {
    const refs: Refs = q.stage === 'req'
      ? await mcpRequirement(c, s, q.runId, q.sessionId)
      : await mcpStage(c, s, q.runId, q.sessionId, q.stage)
    const session = await c.query('SELECT 1 FROM sessions WHERE uid=$1 AND token=$2 AND expires>clock_timestamp()', [s.uid,s.login])
    check(session.rowCount, '登录已失效', 401)
    const count = await c.query('SELECT count(*)::int AS n FROM mcp_events WHERE sid=$1 AND run=$2', [s.sid, q.runId])
    check(count.rows[0].n < 20, '本次运行已达到 20 次查询上限', 429)
    const grant = (await grants(c, s.sid, true)).find(
      (g) => g.alias === q.alias && g.stages.includes(q.stage) && refs[g.id] === g.revision,
    )
    const entry = grant?.entries.find((e) => e.field === q.inputs.field)
    const state = !grant ? 'denied' : !entry ? 'invalid' : 'success'
    await c.query(`INSERT INTO mcp_events(sid,uid,run,stage,grant_id,revision,alias,state,elapsed)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [s.sid,s.uid,q.runId,q.stage,grant?.id,grant?.revision,grant?.alias,state,Date.now()-started])
    // Commit denied attempts as well, so they count towards the limit.
    if (!grant) return new Problem(403, '本次运行未获授权或工具已撤销')
    if (!entry) return new Problem(400, '只能查询本次授权的字段')
    return { alias: grant.alias, revision: grant.revision, state, data: { dictionary: entry.dictionary, meaning: entry.meaning } }
  })
  if (result instanceof Problem) throw result
  return result
}
export function installMcp(api: Router) {
  const root = '/systems/:sid/mcp'
  api.get(root, async (req, res) => {
    const s = { sid: id.parse(req.params.sid), uid: res.locals.user.id, login: res.locals.token }
    res.json(await transaction(async (c) => {
      const admin = await access(c, s)
      const items = (await grants(c, s.sid, !admin)).map((g) => ({
        ...describe(g), stages: g.stages, enabled: g.enabled,
        ...(admin && { id: g.id, updated: g.updated, entries: g.entries }),
      }))
      if (!admin) return { admin, items }
      const events = await c.query(
        'SELECT uid,run,stage,alias,revision,state,elapsed,created FROM mcp_events WHERE sid=$1 ORDER BY id DESC LIMIT 20',
        [s.sid],
      )
      return { admin, items, events: events.rows }
    }))
  })
  api.post(root + '/:op', async (req, res) => {
    const s = { sid: id.parse(req.params.sid), uid: res.locals.user.id, login: res.locals.token }
    switch (req.params.op) {
      case 'bind':
      case 'pause':
        return res.json(await publish(s, req.body, req.params.op === 'pause'))
      case 'call':
        return res.json(await invoke(s, query.parse(req.body)))
      default:
        throw new Problem(404, '接口不存在')
    }
  })
}
