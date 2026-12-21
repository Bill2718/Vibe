import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { audit } from './administration.ts'
import { authorize, check, db, id, transaction } from './core.ts'
import { catalog, draft, version } from './skills.ts'
import { previewPack } from './skill-pack.ts'

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const sessionId = z.templateLiteral(['session-', z.uuid()])
const key = z.number().int().positive().max(2147483647)
const trial = z.union([
  z.strictObject({ draft: key, revision: key, sha256 }),
  z.strictObject({ version: key, sha256 }),
])
const start = z.strictObject({
  sessionId,
  trial,
  skill: z.literal('vibe-requirement'),
  action: z.literal('new'),
  record: z.null(),
  base: z.literal(0),
})
const receipt = z.strictObject({ sessionId, sha256, source: z.templateLiteral(['vibe-run-', z.uuid()]) })
type Scope = { sid: number; uid: number; login: string; admin: true }
export async function cleanTrials() {
  await db.query('UPDATE skill_runs SET content=NULL WHERE content IS NOT NULL AND expires<=now()')
}

async function create(c: PoolClient, s: Scope, body: unknown) {
  const target = start.parse(body)
  const { trial } = target
  let row
  if ('draft' in trial) {
    row = await draft(c, s, trial.draft, trial.revision)
  } else {
    await c.query('SELECT pg_advisory_xact_lock(868603)')
    const selected = (await catalog(c, s)).items.find((i) => i.stage === 'req')
    check(selected?.version === trial.version, '需求候选版本已变化，请重新预览', 409)
    row = await version(c, s, trial.version)
  }
  check(row.stage === 'req', '仅支持需求分析试用', 400)
  const snapshot = previewPack(row.stage, row.files, 'new')
  check(snapshot.trialSizeOk, '试用正文超过 64 KiB，请精简引用内容', 400)
  check(snapshot.sha256 === trial.sha256, '预览已变化，请重新确认', 409)
  const runId = randomUUID()
  const { sid, uid, login } = s
  const label = 'draft' in trial ? 'draft-' + trial.draft + '-r' + trial.revision : 'version-' + trial.version
  await c.query(
    `INSERT INTO skill_runs(id,sid,uid,login,session_id,draft,revision,version,digest,files,sha256,content)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      runId,
      sid,
      uid,
      login,
      target.sessionId,
      'draft' in trial ? trial.draft : null,
      'draft' in trial ? trial.revision : null,
      'version' in trial ? trial.version : null,
      snapshot.digest,
      JSON.stringify(snapshot.files),
      snapshot.sha256,
      snapshot.content,
    ],
  )
  await audit(c, uid, sid, 'skill.trial', { runId, version: label, sha256: snapshot.sha256 })
  return { ...target, runId, sid, uid, version: label, sha256: snapshot.sha256 }
}

async function useRun(c: PoolClient, s: Scope, runId: string, op: string, body: unknown) {
  const { sid, uid, login } = s
  if (op === 'stop') {
    const {
      rows: [current],
    } = await c.query('SELECT stopped FROM skill_runs WHERE id=$1 AND sid=$2 FOR UPDATE', [runId, sid])
    check(current, '试用不存在', 404)
    if (current.stopped) return { ok: true }
    await c.query('UPDATE skill_runs SET stopped=now(),content=NULL WHERE id=$1', [runId])
    await audit(c, uid, sid, 'skill.stop', { runId })
    return { ok: true }
  }
  const ack = op === 'loaded' ? receipt.parse(body) : null
  const input = ack ?? z.strictObject({ sessionId }).parse(body)
  const {
    rows: [run],
  } = await c.query(
    `SELECT draft,revision,version,sha256,content,first_read,expires>clock_timestamp() AS live
     FROM skill_runs WHERE id=$1 AND sid=$2 AND uid=$3 AND login=$4 AND session_id=$5 FOR UPDATE`,
    [runId, sid, uid, login, input.sessionId],
  )
  check(run, '试用不存在或会话不匹配', 404)
  check(run.live && run.content, '试用已停止或过期，请重新试用', 409)
  if (ack) {
    check(run.first_read && ack.sha256 === run.sha256, '回读顺序或摘要不符', 409)
    await c.query('UPDATE skill_runs SET loaded=now(),source=$2 WHERE id=$1 AND loaded IS NULL', [
      runId,
      ack.source,
    ])
    return { ok: true, runId }
  }
  if (!run.first_read) await c.query('UPDATE skill_runs SET first_read=now() WHERE id=$1', [runId])
  const label = run.draft ? 'draft-' + run.draft + '-r' + run.revision : 'version-' + run.version
  return { runId, version: label, content: run.content }
}

export function installTrials(api: Router) {
  const path = '/systems/:sid/skill-runs'
  api.route(path).get(async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, res.locals.user.id, sid, 'admin')
        check(system.enabled)
        const { rows } = await c.query(
          `SELECT id AS "runId",uid,draft,revision,version,digest,sha256,files,created,expires,
         first_read AS "firstRead",loaded,source,stopped,expires<=now() AS expired
         FROM skill_runs WHERE sid=$1 ORDER BY created DESC LIMIT 20`,
          [sid],
        )
        return rows
      }),
    )
  })
  api.post(
    [path, path + '/:runId/requirement', path + '/:runId/loaded', path + '/:runId/stop'],
    async (req, res) => {
      const { sid, runId } = req.params as Record<string, string>
      const scope: Scope = { sid: id.parse(sid), uid: res.locals.user.id, login: res.locals.token, admin: true }
      const op = req.path.split('/').filter(Boolean).at(-1)!
      res.json(
        await transaction(async (c) => {
          const system = await authorize(c, scope.uid, scope.sid, 'admin', !runId)
          check(
            system.enabled && (op === 'stop' || system.roles.includes('req')),
            '需要启用系统，并具备系统管理和需求权限',
          )
          return runId ? useRun(c, scope, z.uuid().parse(runId), op, req.body) : create(c, scope, req.body)
        }),
      )
    },
  )
}
