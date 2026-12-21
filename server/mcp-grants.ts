import type { PoolClient } from 'pg'
import type { Stage } from './skill-pack.ts'

export type Entry = { field: string; dictionary: string; meaning: string }
export type Grant = {
  id: number
  alias: string
  purpose: string
  stages: Stage[]
  revision: number
  enabled: boolean
  updated: Date
  entries: Entry[]
}
export type Refs = Record<string, number>
export async function grants(c: PoolClient, sid: number, enabledOnly = false) {
  return (await c.query<Grant>(
    `SELECT g.id,g.alias,g.purpose,g.stages,g.revision,g.enabled,g.updated,d.entries
     FROM mcp_grants g JOIN vibe_dictionaries d ON d.grant_id=g.id AND d.revision=g.revision
     WHERE g.sid=$1 AND g.service='vibe' AND (g.enabled OR NOT $2) ORDER BY g.id`,
    [sid, enabledOnly],
  )).rows
}
export function describe(g: Grant) {
  return {
    alias: g.alias,
    purpose: g.purpose,
    revision: g.revision,
    inputs: { field: g.entries.map((e) => e.field) },
    outputs: ['meaning', 'dictionary'],
  }
}
export async function pinTools(c: PoolClient, sid: number, stage: Stage) {
  const items = (await grants(c, sid, true)).filter((g) => g.stages.includes(stage))
  return Object.fromEntries(items.map((g) => [g.id, g.revision]))
}
export async function runTools(c: PoolClient, sid: number, stage: Stage, refs: Refs) {
  if (!Object.keys(refs).length) return []
  return (await grants(c, sid, true))
    .filter((g) => refs[g.id] === g.revision && g.stages.includes(stage))
    .map(describe)
}
