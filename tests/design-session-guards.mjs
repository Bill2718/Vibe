import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installSessions } from '../plugin/session.mjs'
import { client, home, password } from '../scripts/local-client.mjs'

import { fixture } from './design-session-fixture.mjs'
const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'GUARD', name: '会话边界', description: '需求提交' })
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
installSessions(
  { tools: { guard: (fn) => (guard = fn), register: (tool) => tools.set(tool.name, tool.execute) } },
  origin,
  home,
  bridge,
)
const create = () => {
  const session = { id: randomUUID(), events: [] }
  const exec = { agent: { session, options: { provider: 'deepseek-official' } } }
  return {
    exec,
    say: (text, kind = 'user') =>
      session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      }),
    connect: (args) => tools.get('vibe_connect')({ code: 'GUARD', ...args }, exec),
    call: (args) => tools.get('vibe_design')(args, exec),
  }
}
const { parent, upgrade, sha, git, commit } = await fixture(api, root, home)
const start = async (options = {}, message = 'Vibe GUARD-0001 新建方案，使用代码仓库') => {
  const a = create()
  a.say(message)
  const context = JSON.parse(await a.connect({ action: 'design', num: 1, ...options }))
  return { a, context }
}
const draft = {
  action: 'draft',
  business: '业务',
  technical: '技术',
  ui: '显示',
  tasks: '任务',
  verify: '验证',
}
const submit = { action: 'submit' }
const { a, context } = await start()
assert.equal(context.git.sha, sha)
assert.match(JSON.stringify(context.git), /orchidFilter492/)
assert.doesNotMatch(JSON.stringify(context.git), /SYNTHETIC_REDACT|DIRTY_ONLY/)
assert.match(await a.call({ action: 'investigate', path: 'outside.js' }), /OUTSIDE_SCOPE/)
a.exec.agent.options.provider = 'other'
await assert.rejects(a.call(draft), /官方 DeepSeek/)
a.exec.agent.options.provider = 'deepseek-official'
await a.call(draft)
a.say('不要提交方案')
await assert.rejects(a.call(submit), /单独回复/)
a.say('提交方案')
assert.deepEqual((await api(root + '/design-session')).directories, [])
await api(root + '/manage/analysis', { directories: ['.'], deepseek: true }, 404)
await api(
  root + '/records',
  {
    kind: 'design',
    num: 1,
    parent: parent.id,
    base: 0,
    content: { business: '业务', technical: '技术', ui: '显示', tasks: '任务', verify: '验证' },
    designSession: { scope: '0'.repeat(64), sha, references: [] },
  },
  409,
)
const fallback = await start({}, 'Vibe GUARD-0001 新建方案')
assert.ok(fallback.context.git.reason)
assert.equal((await api(root + '/board/requirements/1')).records.length, 1)
const second = await start()
await second.a.call(draft)
second.a.say('提交方案')
await second.a.call(submit)
await assert.rejects(a.call(submit), /方案已更新/)
const newer = await upgrade()
await assert.rejects(start({ version: 2 }, 'Vibe GUARD-0001 编辑方案 V2'), /明确指定/)
const edit = await start({}, 'Vibe GUARD-0001 按需求 V2 修订方案，使用代码仓库')
assert.match(edit.context.requirement, /导出报表/)
assert.match(edit.context.previousRequirement, /待接单/)
await edit.a.call({ action: 'edit', changes: [{ from: '显示', to: '显示报表' }] })
edit.a.say('提交方案')
await edit.a.call(submit)
assert.equal(
  (await api(root + '/board/requirements/1')).records.find((r) => r.kind === 'design').parent,
  newer.id,
)
const next = await start()
git('add', 'src/orders.js')
commit()
await assert.rejects(next.a.call({ action: 'context' }), /提交已变化/)
await api(root + '/manage/bind', { source: 'https://fixture.invalid/new.git', branch: 'main' })
assert.deepEqual((await api(root + '/design-session')).directories, [])
await assert.rejects(next.a.call({ action: 'context' }), /仓库|范围|变化/)
console.log(
  'PASS repository selection, content filtering, business-only default, explicit consent, stale draft, rebase, SHA and rebind',
)

const creds = { username: 'designer_' + randomUUID().slice(0, 8), password: randomUUID() }
const designer = await api('users', { ...creds, name: '方案成员' })
const role = (roles) => api(root + '/manage/member', { uid: designer.id, roles })
await role(['design'])
const login = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
  body: JSON.stringify(creds),
})
bridge.set('desktop', login.headers.get('set-cookie').split(';')[0])
const query = create()
query.say('Vibe 查询我在 GUARD 提交的方案')
assert.deepEqual(JSON.parse(await query.connect({ action: 'designs' })).我的方案, [])
const member = await start({}, 'Vibe GUARD-0001 编辑方案')
assert.equal(member.context.requirementVersion, 2)
await member.a.call({ action: 'edit', changes: [{ from: '显示报表', to: '展示报表' }] })
await role(['req'])
member.a.say('提交方案')
await assert.rejects(member.a.call(submit), /无方案设计权限/)
assert.equal((await api(root + '/board/requirements/1')).records.filter(r => r.kind === 'design').length, 2)
console.log('PASS design-only member, personal query isolation and role revocation before submit')
