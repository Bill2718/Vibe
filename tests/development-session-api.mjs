import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installSessions } from '../plugin/session.mjs'
import { client, home, password } from '../scripts/local-client.mjs'

import { fixture } from './design-session-fixture.mjs'
const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'DEVGUARD', name: '开发会话边界', description: '需求提交' })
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
  const exec = {
    signal: new AbortController().signal,
    agent: { session, options: { provider: 'deepseek-official' } },
  }
  return {
    exec,
    say: (text, kind = 'user') =>
      session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      }),
    connect: (args) => tools.get('vibe_connect')({ code: 'DEVGUARD', ...args }, exec),
    call: (args) => tools.get('vibe_dev')(args, exec),
  }
}
const { parent, scope, upgrade, sha, git, commit } = await fixture(api, root, home)
const scheme = await api(root + '/records', {
  kind: 'design',
  base: 0,
  parent: parent.id,
  num: 1,
  content: { business: '范围', technical: 'src/orders.js', ui: '界面', tasks: 'D-01', verify: 'AC-01' },
})
await upgrade()
const a = create()
a.say('Vibe DEVGUARD-0001 开发设计')
await assert.rejects(a.connect({ action: 'develop', num: 1 }), /管理员/)
await api(root + '/manage/analysis', { ...scope, development: true })
await a.connect({ action: 'develop', num: 1 })
assert.ok(guard({ ...a.exec, name: 'shell' }))
const ctx = JSON.parse(await a.call({ action: 'context' }))
assert.equal(ctx.需求版本, 1)
assert.equal(ctx.最新需求, 2)
assert.equal(ctx.提交, sha)
assert.match(JSON.stringify(ctx.代码), /orchidFilter492/)
assert.doesNotMatch(JSON.stringify(ctx.代码), /DIRTY_ONLY|SYNTHETIC_REDACT|OUTSIDE_SCOPE/)
await assert.rejects(a.call({ action: 'context', path: 'outside.js' }), /超出开发目录/)
a.say('提交开发设计')
await assert.rejects(a.call({ action: 'save' }), /评审/)
a.say('确认开发设计，开始编码和自测')
await assert.rejects(a.call({ action: 'plan' }), /先提交/)
a.say('提交代码并登记开发')
await assert.rejects(a.call({ action: 'submit' }), /先通过/)
const grant = await api(root + '/development-session')
const entry = {
  kind: 'devDesign',
  num: 1,
  base: 0,
  parent: scheme.id,
  developmentSession: { scope: grant.scope, sha },
  content: {
    doc: {
      type: 'blocknote',
      version: 1,
      blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '开发设计', styles: {} }] }],
    },
  },
}
const traced = (path, from = 1, to = 2) => ({
  ...entry, developmentSession: { ...entry.developmentSession, references: [{ path, from, to }] },
})
await api(root + '/records', traced('outside.js'), 400)
await api(root + '/records', traced('src/../outside.js'), 400)
await api(root + '/records', traced('src/orders.js', 2, 1), 400)
const submitted = traced('src/orders.js')
const saved = await api(root + '/records', submitted)
assert.deepEqual((await api(root + '/board/records/' + saved.id)).content.developmentSession,
  submitted.developmentSession)
await assert.rejects(a.call({ action: 'context' }), /已更新/)
const b = create()
b.say('Vibe DEVGUARD-0001 编码和自测')
await b.connect({ action: 'develop', num: 1 })
await assert.rejects(b.call({ action: 'design' }), /当前为编码会话/)
const dev = {
  kind: 'dev',
  base: 0,
  num: 1,
  parent: saved.id,
  developmentSession: entry.developmentSession,
  content: { changes: '隔离', self: '单测', notes: '', sha: '1'.repeat(40), bindingId: grant.bindingId },
}
await api(root + '/manage/analysis', scope)
await assert.rejects(b.call({ action: 'context' }), /授权/)
await api(root + '/records', dev, 409)
await api(root + '/manage/analysis', { ...scope, development: true })
await api(root + '/records', { ...entry, base: 1 })
await api(root + '/records', dev, 409)
await api(root + '/manage/bind', { source: 'https://fixture.invalid/new.git', branch: 'main' })
assert.deepEqual((await api(root + '/development-session')).directories, [])
console.log(
  'PASS actual ancestry, grant opt-in, directory boundary, consent, stale design, server-side revocation and rebind',
)
