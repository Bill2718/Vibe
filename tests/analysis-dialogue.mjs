import assert from 'node:assert/strict'
import { client, password } from '../scripts/local-client.mjs'
const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', {
  name: '设备维修',
  code: 'D' + Date.now().toString().slice(-6),
  description: '班组维修与工单管理',
})
const prefix = 'systems/' + id + '/'
const targets = ['title', 'background', 'goal', 'detail'].map((kind) => ({ kind, id: kind, value: '' }))
targets.push({ kind: 'case', id: 'case-1', value: ['', ''] })
const start = '班组长需要导出维修明细，请先帮我明确同一张工单有两次维修时应该导出几行。'
async function round(messages, session, mode = 'create') {
  const reply = await api(prefix + 'analysis', { messages, mode, session, base: 0, targets })
  assert.equal(reply.status, 'unverified')
  assert.ok(reply.questions.length <= 1)
  console.log(
    JSON.stringify([messages.at(-1), reply.questions, reply.warnings, reply.suggestions.map((s) => s.after)]),
  )
  if (mode === 'review') assert.deepEqual(reply.suggestions, [])
  return reply
}
const opening = await round([start])
const group = await round(
  [start, '每张工单只要一行，维修内容合并。跨班组维修时该怎么确定范围？'],
  opening.session,
)
const dates = await round([
  start,
  '每次维修各占一行，只导出本班组的记录。我无法决定按创建日还是完成日，请整理一个问题给负责人确认。',
])
await round(['检查遗漏。工单刷新后现场看不到选择项，但配置要求保留，尚未执行测试。'], undefined, 'review')
assert.match(group.questions.join(''), /班组/)
assert.match(dates.questions.join(''), /创建/)
assert.match(dates.questions.join(''), /完成/)
console.log('PASS clarification, branching, unresolved dates, read-only review')
