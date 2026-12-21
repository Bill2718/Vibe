import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installSessions } from '../plugin/session.mjs'
import { client, home, password } from '../scripts/local-client.mjs'

import { fixture } from './design-session-fixture.mjs'
const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'JOINT', name: '会话边界', description: '需求提交' })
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
  // Match the desktop host. Calls share the session, but each has its own deadline.
  const agent = { session, options: { provider: 'deepseek-official' } }
  const execute = (name, args) => tools.get(name)(args, { agent, signal: AbortSignal.timeout(30000) })
  return {
    say: (text, kind = 'user') =>
      session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      }),
    connect: (args) => execute('vibe_connect', { code: 'JOINT', ...args }),
    dev: (args) => execute('vibe_dev', args),
    call: (args) => execute('vibe_design', args),
  }
}
const { git, commit } = await fixture(api, root, home)
const start = async (options = {}, message = 'Vibe JOINT-0001 新建方案，使用代码仓库') => {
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
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
const web = git('rev-parse', '--show-toplevel')
writeFileSync(join(web,'src/orders.js'), "// 工单筛选\nfetch('/api/orders/filter')")
git('add','.')
commit()
const add = async (name, content) => {
  const source = 'http://git.internal/' + name + '.git'
  const { bindingId } = await api(root+'/manage/bind', { operation:'add', source, name, branch:'main' })
  // Two independent worktrees outside the legacy repos/ tree, plus the original default checkout.
  const cwd = join(home,'我的工作区',name)
  writeFileSync(join(dirname(web),bindingId+'.path.json'),JSON.stringify({path:cwd}))
  mkdirSync(join(cwd,'src'),{recursive:true})
  const run = (...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  run('init','-qb','main')
  run('remote','add','origin',source)
  writeFileSync(join(cwd,'src/orders.js'),content)
  writeFileSync(join(cwd,'other.js'),"// 工单筛选 OUTSIDE_SCOPE")
  run('add','.')
  run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm',name)
  return {bindingId, cwd, run}
}
const before = await start()
assert.equal(before.context.git.repositories?.length ?? 1, 1)
const backend = await add('backend', "route('/api/orders/filter', () => emit('order.filtered'))")
const moduleRepo = await add('module', "on('order.filtered', recalculateQueue)")
await assert.rejects(before.a.call({action:'context'}),/仓库|范围|变化/)
const {a,context} = await start()
assert.ok(!JSON.stringify(context.git).includes(home), 'local paths must stay on the device')
assert.equal(context.git.repositories.length,3)
assert.match(JSON.stringify(context.git.evidence),/recalculateQueue/)
assert.ok(['R1/src/orders.js','R2/src/orders.js','R3/src/orders.js'].every(path => context.git.files.includes(path)))
assert.match(await a.call({action:'investigate',path:'R2/src/orders.js'}),/order.filtered/)
await a.call(draft)
a.say('提交方案')
await a.call(submit)
const scheme = (await api(root+'/board/requirements/1')).records.find(r=>r.kind==='design')
const proof = await api(root+'/design-analysis/evidence/'+scheme.id)
assert.equal(proof.uses.length,3)
assert.equal(new Set(proof.uses.map(u=>u.sha)).size,3)
assert.ok(proof.uses.every(u=>u.references.some(r=>r.path==='src/orders.js')))
const dev = create()
dev.say('Vibe JOINT-0001 开发设计，使用代码仓库')
await dev.connect({action:'develop',num:1})
const result = JSON.parse(await dev.dev({action:'context'}))
assert.match(JSON.stringify(result.代码),/recalculateQueue/)
const ranges = await api(root+'/development-session?useRepositories=1')
const commits = result.联合分析仓库.map((r,i)=>({bindingId:ranges.repositories[i].bindingId,sha:r.sha}))
const entry = {kind:'devDesign', num:1,base:0,parent:scheme.id,
  content:{doc:{type:'blocknote',version:1,blocks:[{type:'paragraph',content:[{type:'text',text:'联合开发设计',styles:{}}]}]}},
  developmentSession:{scope:ranges.scope,sha:commits[0].sha,commits,references:commits.map(({bindingId})=>({bindingId,path:'src/orders.js',from:1,to:1}))}}
await api(root+'/records',{...entry,developmentSession:{...entry.developmentSession,commits:commits.slice(0,2)}},409)
await api(root+'/records',{...entry,developmentSession:{...entry.developmentSession,references:[{bindingId:backend.bindingId,path:'../other.js',from:1,to:1}]}},400)
moduleRepo.run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','change')
await assert.rejects(dev.dev({action:'context'}),/提交已变化/)
const saved = await api(root+'/records',entry)
assert.deepEqual((await api(root+'/board/records/'+saved.id)).content.developmentSession.commits, commits)
await api(root+'/manage/bind',{operation:'primary',bindingId:backend.bindingId})
const switched = await api(root+'/settings')
assert.equal(switched.repo.bindingId,backend.bindingId)
assert.equal(switched.repositoryScopes, undefined)
assert.deepEqual((await api(root+'/development-session?useRepositories=1')).repositories.map(r => r.directories), [['.'],['.'],['.']])
console.log('PASS joint design and development: UI route -> backend event -> module, scoped references, stale baseline and repository changes')
