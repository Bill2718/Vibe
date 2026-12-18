import assert from 'node:assert/strict'
import purchase from './fixtures/ua-procurement.json' with { type: 'json' }
import { randomUUID } from 'node:crypto'
import { client, password } from '../scripts/local-client.mjs'
import { db } from '../server/core.ts'
import { scheduleGraphs } from '../server/graphs.ts'
const admin = client(),
  member = client(),
  tech = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'PO', name: '采购', description: '' })
const root = 'systems/' + sid + '/',
  path = root + 'graph',
  worker = 'graph-agent/'
async function add(login, roles, user) {
  const pass = randomUUID()
  const { id: uid } = await admin('users', { username: login, name: login, password: pass })
  await admin(root + 'manage/member', { uid, roles })
  await user('login', { username: login, password: pass })
  return uid
}
const req = await add('buyer', ['req'], member)
const dev = await add('tech', ['dev'], tech)
const repo = { source: 'https://example.invalid/order.git', branch: 'main' }
await admin(root + 'manage/bind', repo)
await admin(path + '/source', { uid: req, allowed: true }, 404)
assert.ok(!('sourceAccess' in (await tech('me')).systems[0]))
assert.equal((await member('me')).systems[0].repo.source, repo.source)
assert.equal((await tech('me')).systems[0].repo.source, repo.source)
await member(root + 'analysis', {}, 410)
await member(path, { ownerId: req }, 403)
await admin(path, { ownerId: 1 })
const binding = randomUUID()
const payload = { sid, binding }
await member(path + '/mode', {mode:'local',binding,modeRevision:0},403)
await admin(path + '/mode', {mode:'local',binding,modeRevision:0})
const graph = {
  nodes: [
    { id: 'a', type: 'domain', name: '采购', summary: '采购管理', tags: [], rules: ['仅本人可撤回'] },
    { id: 'b', type: 'flow', name: '申请撤回', summary: '撤回审批中的采购申请', tags: [], rules: [] },
    { id: 'c', type: 'step', name: '撤销待办', summary: '取消审批待办', tags: [], rules: [] },
  ],
  edges: [
    { source: 'a', target: 'b', type: 'contains_flow', order: 1, description: '' },
    { source: 'b', target: 'c', type: 'flow_step', order: 1, description: '' },
  ],
}
const sha = 'a'.repeat(40)
const digest = 'a'.repeat(64) + ':' + 'b'.repeat(64)
const init = (await admin(worker + 'claim', payload)).job
const start = worker + 'jobs/' + init.id + '/'
const lease = init.lease
await admin(start + 'upload', {...payload,lease,sha,graph,digest})
await admin(start + 'complete', {...payload,lease,unchanged:false})
const status = await member(path), version = status.version
assert.equal(status.stats?.flows, 1)
assert.ok(!JSON.stringify(status).includes(repo.source))
const task = await Promise.all([member(path + '/update', {}), tech(path + '/update', {})])
assert.equal(task[0].id, task[1].id)
const update = (await admin(worker + 'claim',payload)).job
await admin(worker + 'jobs/'+update.id+'/complete',{...payload,lease:update.lease,digest,unchanged:true})
await db.query('UPDATE system_graphs SET scheduled_on=scheduled_on-3')
await Promise.all([scheduleGraphs(),scheduleGraphs()])
assert.equal((await member(path)).job.status,'succeeded')
const query = { base: 0, query: '采购', version }
const search = await member(path + '/search', query)
assert.ok(search.hits.length)
await tech(path + '/search', query, 403)
for (const op of ['workflow', 'rules', 'related']) await member(path + '/' + op, { ...query, query: 'b' })
const draft = {
  kind: 'req',
  base: 0,
  content: { title: '采购', background: '', goal: '', detail: '申请撤回', cases: [], notes: '' },
  graph: { version, tickets: [search.ticket] },
}
await admin(root + 'records', draft, 409)
const record = await member(root + 'records', draft)
assert.equal((await member(root + 'board/records/' + record.id)).graphVersion, version)
assert.equal(
  (await db.query('SELECT version FROM graph_references WHERE record=$1', [record.id])).rows[0].version,
  version,
)
async function claim() {
  await member(path + '/update', {})
  const { job } = await admin(worker + 'claim', payload)
  assert.equal((await admin(worker + 'claim', payload)).job, null)
  return (op, fields = {}, code = 200) =>
    admin(worker + 'jobs/' + job.id + '/' + op, { ...payload, lease: job.lease, ...fields }, code)
}
let call = await claim()
await call('upload', { digest, sha, graph: { ...graph, code: 'private' } }, 422)
await call('fail', { reason: 'validation' })
assert.equal((await member(path)).version, version)
call = await claim()
await call('upload', { digest:'c'.repeat(64)+':'+sha.padEnd(64,'b'), sha: 'b'.repeat(40), graph: purchase })
const next = await call('complete', { unchanged: false })
assert.equal(next.version, version+1)
// Actual business-only projection from UA over a synthetic purchase-withdrawal repository.
const revised = { ...query, version: next.version, query: '采购申请撤回' }
const flow = (await member(path+'/search',revised)).hits.find(n=>n.type==='flow')
assert.ok(flow)
const rules = await member(path+'/rules',{...revised,query:flow.id})
assert.match(JSON.stringify(rules.hits), /主管/)
assert.match(JSON.stringify(rules.hits), /预算/)
const workflow = await member(path+'/workflow',{...revised,query:flow.id})
assert.equal(workflow.hits.filter(n=>n.type==='step').length,3)
assert.doesNotMatch(JSON.stringify(workflow), /requisitions.js|approvalTodo|reservedBudget|filePath|lineRange/)
console.log('PASS UA purchase snapshot through API: supervisor permission, budget release, three ordered steps')
await member(root + 'records', draft, 409)
await admin(path + '/rollback', { version })
const stale = await claim()
await db.query("UPDATE graph_jobs SET expires=now()-interval '1 minute' WHERE status='running'")
const resume = await admin(worker + 'claim', payload)
assert.ok(resume.job.lease)
await stale('complete', { unchanged: true }, 409)
await admin(path + '/cancel', {})
await admin(path + '/enabled', { enabled: false })
await member(path + '/search', query, 409)
await admin(path + '/enabled', { enabled: true })
call = await claim()
await admin(path + '/owner', { ownerId: dev })
assert.equal((await tech('me')).systems[0].graphDirectoryBinding,null)
await call('upload', { digest, sha, graph }, 403)
await admin(worker + 'claim', payload, 403)
await tech(worker + 'claim',payload,409)
await admin(root + 'manage/member', { uid: dev, roles: ['req'] })
await tech(worker + 'claim', payload,403)
await admin(root + 'manage/bind', {operation:'add',source:'http://git.internal/ui.git',branch:'main'})
await admin(root + 'manage/bind', { ...repo, branch: 'release' })
assert.equal((await member('me')).systems[0].repos.length, 2)
assert.equal((await member(path)).version, version)
assert.ok((await member(path+'/search',query)).hits.length)
await db.end()
console.log('PASS manual sync queue, permissions, snapshots, DSH evidence, rollback, transfer and Git independence')
