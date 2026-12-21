import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installSessions, makeDraft } from '../plugin/session.mjs'
import { requestVibe } from '../plugin/vibe-record.mjs'
import { client, home, password } from '../scripts/local-client.mjs'

const original = makeDraft(null, {
  action: 'draft',
  title: '验收',
  background: '原始背景',
  goal: '目标',
  detail: '完整正文',
  cases: [{ scene: '场景', expected: '结果' }],
})
original.doc.blocks[5].content[0].styles.bold = true
original.doc.blocks.push({ type: 'image', props: { url: '/unchanged' } })
const revised = makeDraft(original, { action: 'edit', changes: [{ from: '完整正文', to: '变更后正文' }] })
assert.equal(revised.doc.blocks[5].content[0].styles.bold, true)
assert.deepEqual(revised.doc.blocks.at(-1), original.doc.blocks.at(-1))
assert.deepEqual(original.doc.blocks[5].content[0].text, '完整正文')
assert.throws(
  () => makeDraft(original, { action: 'edit', changes: [{ from: '无匹配', to: '替换' }] }),
  /未唯一/,
)
console.log('PASS rich text, attachment and failed patch preservation')
const repeated = makeDraft(original, { action: 'edit', cases: [
  { scene: '场景 B', expected: '结果' },
  { scene: '场景 C', expected: '结果' },
] })
const table = doc => doc.doc.blocks.find(block => block.type === 'table')
const pick = (doc, i, col) => table(doc).content.rows[i].cells[col].content[0]
const focused = { row: 2, column: 'expected', from: '结果', to: '只显示 D01' }
pick(repeated, 2, 1).styles.bold = true
const edit = (changes, doc = repeated) => makeDraft(doc, { action: 'edit', changes })
assert.throws(() => edit([{ from: '结果', to: '只显示 D01' }]), /未唯一/)
const changed = edit([focused, { row: 2, column: 'scene', from: '场景 B', to: '运行中' }])
assert.equal(pick(changed, 2, 0).text, '运行中')
assert.equal(pick(changed, 2, 1).text, focused.to)
assert.equal(pick(changed, 2, 1).styles.bold, true)
assert.equal(pick(repeated, 2, 1).text, '结果')
for (const i of [0, 1, 3]) assert.deepEqual(table(changed).content.rows[i], table(repeated).content.rows[i])
for (const item of [{ row: 0 }, { row: 4 }, { row: 1.5 }, { column: 'other' },
  { column: undefined }, { row: undefined }, { from: '完整正文' }]) {
  assert.throws(() => edit([{ ...focused, ...item }]), /验收|未唯一/)
}
const complex = structuredClone(repeated)
table(complex).content.rows[1].cells[1].props.rowspan = 2
assert.throws(() => edit([focused], complex), /复杂表格/)
const duplicate = structuredClone(repeated)
duplicate.doc.blocks.push(structuredClone(table(duplicate)))
assert.throws(() => edit([focused], duplicate), /验收表无法唯一/)
assert.throws(() => edit([focused, { ...focused, from:'已过期' }]), /未唯一/)
assert.equal(pick(repeated, 2, 1).text, '结果')
assert.deepEqual(changed.doc.blocks.at(-1), original.doc.blocks.at(-1))
console.log('PASS repeated acceptance text, scoped cell, atomic rejection and rich style preservation')

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'BOUND', name: '会话边界', description: '需求提交' })
const root = 'systems/' + id
const origin = process.env.VIBE_SERVER_URL
const response = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
  body: JSON.stringify({ username: 'admin', password }),
})
const cookie = response.headers.get('set-cookie').split(';')[0]
const tools = new Map()
let guard
const bridge = new Map([['desktop', cookie]])
let activeOrigin = origin
installSessions(
  { tools: { guard: (fn) => (guard = fn), register: (tool) => tools.set(tool.name, tool.execute) } },
  () => activeOrigin,
  home,
  bridge,
)
const create = () => {
  const session = { id: randomUUID(), events: [] }
  const exec = { agent: { session } }
  return {
    exec,
    say: (text, kind = 'user') =>
      session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      }),
    connect: (args) => tools.get('vibe_connect')({ code: 'BOUND', ...args }, exec),
    call: (args) => tools.get('vibe_requirement')(args, exec),
  }
}
const a = create(),
  b = create()
a.say('Vibe BOUND 新建需求')
await a.connect({ action: 'new' })
assert.ok(guard({ ...a.exec, name: 'bash' }))
assert.equal(guard({ ...b.exec, name: 'bash' }), undefined)
await assert.rejects(b.call({ action: 'context' }), /重新进入/)
await a.call({
  action: 'draft',
  title: '真实需求',
  background: '背景',
  goal: '目标',
  detail: '正文',
  cases: [{ scene: 'a', expected: 'b' }],
})
a.say('提交需求', 'plugin')
await assert.rejects(a.call({ action: 'submit' }), /本人/)
a.say('先不要提交需求')
await assert.rejects(a.call({ action: 'submit' }), /本人/)
a.say('提交需求')
const submitted = await a.call({ action: 'submit' })
assert.match(submitted, /BOUND-0001 .*V1/)
assert.equal(await a.call({ action: 'submit' }), submitted)
b.say('Vibe 编辑需求 BOUND-0001')
await b.connect({ action: 'edit', num: 1 })
b.say('改标题')
await b.call({ action: 'edit', title: '第二人' })
await api(root + '/records', {
  kind: 'req',
  base: 1,
  num: 1,
  content: { title: '其他窗口', doc: { ...revised.doc, blocks: revised.doc.blocks.slice(0, -1) } },
})
b.say('提交需求')
await assert.rejects(b.call({ action: 'submit' }), /已更新/)
assert.deepEqual(
  (await api(root + '/board/requirements/1')).records.map((x) => x.content.title),
  ['其他窗口', '真实需求'],
)
activeOrigin = 'https://example.invalid'
await assert.rejects(b.call({ action: 'context' }), /登录已切换/)
activeOrigin = origin
await requestVibe(origin, cookie, '', 'logout', {})
await assert.rejects(a.call({ action: 'context' }), /登录/)
console.log(
  'PASS service and session isolation, denied tools, user intent, duplicate, concurrent edit and logout',
)

const creds = { username: 'writer_' + randomUUID().slice(0, 8), password: randomUUID() }
const writer = await api('users', { ...creds, name: '需求成员' })
const role = (roles) => api(root + '/manage/member', { uid: writer.id, roles })
await role(['req'])
const login = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
  body: JSON.stringify(creds),
})
bridge.set('desktop', login.headers.get('set-cookie').split(';')[0])
const member = create()
member.say('Vibe 编辑需求 BOUND-0001')
await assert.rejects(member.connect({ action: 'edit', num: 1 }), /维护人/)
member.say('在 Vibe BOUND 新建需求')
const initial = JSON.parse(await member.connect({ action: 'new' }))
assert.equal(initial.code, 'BOUND')
assert.equal(initial.viewer.username, creds.username)
assert.deepEqual(initial.viewer.roles, ['需求人员'])
assert.equal(initial.requirements.systemTotal, 1)
assert.equal(initial.requirements.items[0].version, 2)
assert.equal(JSON.parse(await member.call({ action: 'lookup', num: 1 })).items.length, 2)
const mine = create()
mine.say('查询我在 Vibe BOUND 提出的需求')
assert.deepEqual(JSON.parse(await mine.connect({ action: 'mine' })).我提出的需求, [])
member.say('请生成草稿')
await member.call({
  action: 'draft',
  title: '待撤权',
  background: '背景',
  goal: '目标',
  detail: '内容',
  cases: [{ scene: '输入', expected: '输出' }],
})
await role(['test'])
await assert.rejects(member.call({ action: 'lookup', num: 1 }), /无需求权限/)
await assert.rejects(requestVibe(origin, bridge.get('desktop'), writer.id, root + '/board/requirement-context'), { status: 403 })
member.say('提交需求')
await assert.rejects(member.call({ action: 'submit' }), /无需求权限/)
assert.equal((await api(root + '/board/records')).records.filter((r) => r[2] === 'req').length, 1)
console.log('PASS non-maintainer refused, role revoked between drafting and submission')

const large = await api('systems', { code: 'LARGE', name: '大清单演练', description: '业务范围：设备报修和巡检' })
await (await import('./requirement-context.mjs')).seedContext(api, 'systems/' + large.id)
