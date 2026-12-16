import { client, password } from '../scripts/local-client.mjs'
import assert from 'node:assert/strict'
const api = client()
await api('login', { username: 'admin', password })
const system = (await api('me')).systems.find((t) => t.name === '工单交付管理系统')
const path = 'systems/' + system.id + '/'
const board = await api(path + 'schedule')
const dev = board.times.find((t) => t.kind === 'dev' && t.num === 1)
assert.equal(dev.revision, 3)
const audit = await api(path + 'schedule/history?id=' + dev.id)
assert.equal(audit[1].reason, '联调窗口调整')
assert.equal(audit[2].snapshot.pe, dev.initial_end)
assert.equal(board.times.filter((t) => t.kind === 'test' && t.num === 1).length, 2)
const docs = await api(path + 'records')
const detail = docs.filter((r) => r.kind === 'devDesign')
assert.equal(detail.length, 2)
assert.equal(docs.find((r) => r.kind === 'dev').parent, detail[1].id)
for (const version of detail) {
  const file = version.content.doc.blocks.find((b) => b.type === 'file')
  assert.equal((await api(file.props.url.slice('/vibe/api/'.length))).toString(), '字段,类型')
}
assert.equal(docs.find((r) => r.kind === 'test').timing.round, 1)
assert.equal(docs.find((r) => r.kind === 'dev').timing.pe, dev.initial_end)
assert.equal(docs.find((r) => r.kind === 'test').content.result, '未通过')
console.log('PASS restart preserved stage dates, change history, original snapshots and independent retest')
