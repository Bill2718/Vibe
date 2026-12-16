import { client, password } from '../scripts/local-client.mjs'
import assert from 'node:assert/strict'
const api = client()
await api('login', { username: 'admin', password })
const rows = await api('systems/1/records')
assert.equal(rows.length, 32)
assert.deepEqual(
  rows.filter((r) => r.kind === 'test').map((r) => r.content.result),
  ['通过', '未通过'],
)
assert.equal((await api('me')).systems.length, 2)
assert.equal(rows[0].content.doc.type, 'blocknote')
assert.equal(rows[1].content.doc.type, 'doc')
assert.equal(rows[3].content.detail, '原始要求')
assert.equal(rows.find((r) => r.kind === 'test').content.doc.blocks[3].type, 'table')
assert.ok(rows.find((r) => r.kind === 'design').content.doc.blocks.some((n) => n.type === 'checkListItem'))
console.log('PASS service + PostgreSQL restart preserved all 32 records')

for (const kind of ['req', 'design', 'test']) {
  const blocks = rows.find((r) => r.num === 1 && r.kind === kind).content.doc.blocks
  const read = (type) => api(blocks.find((b) => b.type === type).props.url.slice('/vibe/api/'.length))
  assert.equal((await read('image')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal((await read('file')).toString(), '检查项,结果\n筛选,已核对\n')
}
console.log('PASS authenticated image and attachment downloads after restart in all three stages')
