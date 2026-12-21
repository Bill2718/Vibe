import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { audit } from './administration.ts'
import { fingerprint } from './receipts.ts'
import { spec, stages } from './skill-pack.ts'

const baseline = JSON.parse(readFileSync(new URL('../skills/policy-v1.json', import.meta.url), 'utf8'))
const entries = z.enum([...stages.options, 'qa'])
type Entry = z.infer<typeof entries>
const limits = z.strictObject({
  allowModel: z.boolean(),
  hits: z.int().min(1).max(5),
  chars: z.int().min(50).max(600),
})
const model = z.enum(['deepseek-v4-flash', 'deepseek-flash', 'deepseek-v4-pro'])
const development = limits.extend({
  model,
  generateTokens: z.int().min(1024).max(10500),
  reviewTokens: z.int().min(1024).max(6000),
})
const message = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine(
    (value) =>
      !/\0|\{\{|\$\{|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[\w-]{16,}|(?:api[_-]?key|password|secret|access[_-]?token)\s*["']?\s*[:=]|Bearer\s+[\w.-]{12,}/i.test(
        value,
      ),
  )
const schemas = {
  req: limits,
  design: limits,
  test: limits,
  dev: development,
  devDesign: development.extend({ revisions: z.int().min(0).max(2) }),
  qa: limits.extend({ opening: message, guidance: message }),
}
function defaults(stage: Entry) {
  return schemas[stage].parse({
    ...baseline.knowledge,
    ...(stage === 'qa' && baseline.qa),
    ...((stage === 'devDesign' || stage === 'dev') && baseline.development),
    ...(stage === 'devDesign' && { revisions: baseline.revisions }),
  })
}
const initial = new Map(entries.options.map((stage) => [stage, defaults(stage)]))
function resolve(stage: Entry, row?: { revision: number; config: unknown }) {
  const config = row ? schemas[stage].parse(row.config) : initial.get(stage)!
  return {
    revision: row?.revision ?? 0,
    config,
    custom: fingerprint(config) !== fingerprint(initial.get(stage)),
  }
}
export async function policy(c: PoolClient, sid: number, stage: Entry) {
  const { rows } = await c.query(
    'SELECT revision,config FROM ai_policies WHERE sid=$1 AND stage=$2 ORDER BY revision DESC LIMIT 1',
    [sid, stage],
  )
  return resolve(stage, rows[0])
}
export function installPolicies(api: Router) {
  const root = '/systems/:sid/policies'
  api.get([root, root + '/:stage'], async (req, res) => {
    const params = req.params as Record<string, string>
    const sid = id.parse(params.sid)
    res.set('Cache-Control', 'no-store').json(
      await transaction(async (c) => {
        const system = await authorize(c, res.locals.user.id, sid)
        const admin = system.roles.includes('admin')
        if (params.stage) {
          const stage = entries.parse(params.stage)
          const { rows } = await c.query(
            'SELECT revision,config,created,actor FROM ai_policies WHERE sid=$1 AND stage=$2 ORDER BY revision DESC LIMIT $3',
            [sid, stage, admin ? 20 : 1],
          )
          return {
            stage,
            admin,
            actions: stage === 'qa' ? ['ask'] : spec[stage][2].split(' '),
            ...resolve(stage, rows[0]),
            defaults: initial.get(stage),
            ...(admin && { history: rows }),
            ...(stage === 'dev' || stage === 'devDesign' ? { models: model.options } : {}),
          }
        }
        const { rows } = await c.query(
          'SELECT DISTINCT ON (stage) stage,revision,config FROM ai_policies WHERE sid=$1 ORDER BY stage,revision DESC',
          [sid],
        )
        return entries.options.map((stage) => ({
          stage,
          ...resolve(
            stage,
            rows.find((r) => r.stage === stage),
          ),
          tool: stage === 'qa' ? 'vibe_knowledge' : spec[stage][1],
          actions: stage === 'qa' ? ['ask'] : spec[stage][2].split(' '),
        }))
      }),
    )
  })
  api.post(root + '/:stage', async (req, res) => {
    const sid = id.parse(req.params.sid),
      stage = entries.parse(req.params.stage),
      uid = res.locals.user.id
    const change = z
      .strictObject({ revision: z.int().nonnegative(), config: schemas[stage].nullable() })
      .parse(req.body)
    const config = change.config ?? initial.get(stage)!
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, uid, sid, 'admin', true)
        check(system.enabled, '系统已停用', 409)
        const prev = await policy(c, sid, stage)
        check(change.revision === prev.revision, '配置已变化，请重新打开后比较', 409)
        const digest = fingerprint(config)
        check(digest !== fingerprint(prev.config), '配置没有变化', 400)
        const revision = prev.revision + 1
        await c.query('INSERT INTO ai_policies(sid,stage,revision,config,actor) VALUES($1,$2,$3,$4,$5)', [
          sid,
          stage,
          revision,
          config,
          uid,
        ])
        const active = ' AND stopped IS NULL AND result IS NULL AND expires>now()'
        const stopped =
          stage === 'qa'
            ? 0
            : (stage === 'req'
                ? await c.query('UPDATE requirement_runs SET stopped=now() WHERE sid=$1' + active, [sid])
                : await c.query('UPDATE stage_runs SET stopped=now() WHERE sid=$1 AND stage=$2' + active, [
                    sid,
                    stage,
                  ])
              ).rowCount
        await audit(c, uid, sid, 'skill.policy', { stage, revision, digest, stopped })
        return { revision, stopped }
      }),
    )
  })
}
