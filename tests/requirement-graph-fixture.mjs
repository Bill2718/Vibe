import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import pg from 'pg'

export async function seedRequirementGraph(sid) {
  const home = resolve(process.env.VIBE_HOME ?? '.local')
  assert.match(basename(home), /^(?:req-session|knowledge)\.[A-Za-z0-9]+$/)
  assert.equal(process.env.VIBE_DATABASE_URL, undefined)
  const graph = {
    nodes: [
      { id: 'maintenance', type: 'domain', name: '设备运维', summary: '设备报修和巡检', tags: [], rules: [] },
      {
        id: 'work_order',
        type: 'flow',
        name: '工单处理',
        summary: '新建和处理维修工单',
        tags: ['工单列表'],
        rules: [],
      },
    ],
    edges: [
      { source: 'maintenance', target: 'work_order', type: 'contains_flow', order: 0, description: '' },
    ],
  }
  const serialized = JSON.stringify(graph)
  const db = new pg.Client({ host: resolve(home, 'socket'), user: 'vibe', database: 'vibe', port: 56710 })
  await db.connect()
  try {
    await db.query(
      "INSERT INTO system_graphs(sid,owner_id,version) SELECT $1,id,1 FROM users WHERE username='admin'",
      [sid],
    )
    await db.query(
      'INSERT INTO graph_versions(sid,version,sha,digest,graph,stats) VALUES($1,1,$2,$3,$4,$5)',
      [sid, '1'.repeat(40), createHash('sha256').update(serialized).digest('hex'), serialized, '{}'],
    )
  } finally {
    await db.end()
  }
}
