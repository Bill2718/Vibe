import assert from 'node:assert/strict'
import purchase from './fixtures/ua-procurement.json' with { type: 'json' }
import { randomUUID } from 'node:crypto'
import { client, password, origin, home } from '../scripts/local-client.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { db } from '../server/core.ts'
import { scheduleGraphs } from '../server/graphs.ts'
import { createGraphWorker } from '../plugin/graph-worker.mjs'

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
const bindingId = (await admin('me')).systems[0].repo.bindingId
await member(path + '/runner', {bindingId}, 403)
await admin(path + '/runner', {bindingId:'stale'}, 409)
await admin(path + '/runner', {bindingId})
assert.equal((await admin('me')).systems[0].graphRunner,true)
await member(path + '/initialize', {}, 403)
await admin(path + '/initialize', {})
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
const login = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'x-vibe': '1', 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password }),
})
const cookie = login.headers.get('set-cookie').split(';')[0]
const target = new URL(origin)
await writeFile(
  join(home, 'graph-worker.json'),
  JSON.stringify({ command: process.execPath, args: [], systems: [sid] }),
  { mode: 0o600 },
)
let builds = 0
const local = createGraphWorker({
  home,
  getTarget: () => target,
  sessions: new Map([['test', cookie]]),
  build: async ({ progress, publish, job, tracker }) => {
    builds++
    assert.equal(job.repo.source, repo.source)
    tracker.plan(125, 5, 25, 1)
    const stopTool = tracker.begin('private test command', { tool: 'private name' })
    await progress('analysis')
    const observed = (await member(path)).job.progress
    assert.equal(observed.running,1)
    assert.equal(observed.batch.reused,1)
    assert.equal(observed.phase,'analysis')
    assert.doesNotMatch(JSON.stringify(observed),/private|lease|source|command/)
    stopTool('ok')
    await progress('domain')
    await publish(job.sha === sha ? { unchanged: true } : { graph, sha })
  },
})
await local.kick()
for (let i = 0; i < 50 && !(await member(path)).version; i++) await new Promise((r) => setTimeout(r, 40))
const status = await member(path),
  version = status.version
assert.equal(status.stats?.flows, 1, JSON.stringify(status))
assert.equal(builds, 1)
assert.ok(!JSON.stringify(status).includes(repo.source))
const task = await Promise.all([member(path + '/update', {}), tech(path + '/update', {})])
assert.equal(task[0].id, task[1].id)
assert.equal((await member(path + '/jobs/' + task[0].id)).status, 'queued')
await local.kick()
assert.equal(builds, 2)
assert.equal((await member(path)).version, version)
await db.query('UPDATE system_graphs SET scheduled_on=scheduled_on-3')
await Promise.all([scheduleGraphs(), scheduleGraphs()])
assert.equal((await member(path)).job.trigger, 'scheduled')
await local.kick()
assert.equal(builds, 3)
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
const payload = { sid }
async function claim() {
  await member(path + '/update', {})
  const { job } = await admin(worker + 'claim', payload)
  assert.equal((await admin(worker + 'claim', payload)).job, null)
  return (op, fields = {}, code = 200) =>
    admin(worker + 'jobs/' + job.id + '/' + op, { ...payload, lease: job.lease, ...fields }, code)
}
let call = await claim()
await call('upload', { sha, graph: { ...graph, code: 'private' } }, 422)
await call('fail', { reason: 'validation' })
assert.equal((await member(path)).version, version)
call = await claim()
await call('upload', { sha: 'b'.repeat(40), graph: purchase })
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
const resume = await admin(worker + 'claim', { sid })
assert.ok(resume.job.lease)
await stale('complete', { unchanged: true }, 409)
await admin(path + '/cancel', {})
await admin(path + '/enabled', { enabled: false })
await member(path + '/search', query, 409)
await admin(path + '/enabled', { enabled: true })
call = await claim()
await admin(path + '/owner', { ownerId: dev })
assert.equal((await tech('me')).systems[0].graphRunner,false)
await call('upload', { sha, graph }, 403)
await admin(worker + 'claim', payload, 403)
const replacement = { sid }
assert.equal((await tech(worker + 'claim', replacement)).job.trigger, 'rebuild')
await admin(root + 'manage/member', { uid: dev, roles: ['req'] })
await tech(worker + 'claim', replacement, 403)
const before = (await member(path)).version
assert.ok(before)
await admin(root + 'manage/bind', { operation: 'add', source: 'http://git.internal/ui.git', branch: 'main' })
assert.equal((await member(path)).version, null)
await admin(path + '/owner', {ownerId: 1})
const ids = (await admin('me')).systems[0].repos.map(r => r.bindingId)
await admin(path + '/runner', {bindingId}, 409)
await admin(path + '/runner', {bindingId, bindingIds:ids})
await admin(path + '/initialize', {})
await admin(worker + 'claim', {sid}, 409)
const joint = (await admin(worker + 'claim', {sid, multiRepository:true})).job
assert.equal(joint.repos.length, 2)
const sendJoint = (action, data, code) => admin(worker + 'jobs/' + joint.id + '/' + action,
  {sid, lease: joint.lease, ...data}, code)
const commits = ids.map((bindingId,i) => ({bindingId, sha: String(i).repeat(40)}))
await sendJoint('upload', {sha,graph,commits:[commits[0], commits[0]]}, 409)
await sendJoint('upload', {sha,graph,commits})
await sendJoint('complete', {unchanged:false})
assert.deepEqual((await admin(path)).commits, commits)
assert.deepEqual((await member(path)).commits, commits)
assert.equal((await member('me')).systems[0].repos.length, 2)
await admin(root + 'manage/bind', { ...repo, branch: 'release' })
assert.equal((await admin('me')).systems[0].repos.length, 2)
assert.equal((await member(path)).version, null)
await member(path + '/search', query, 409)
await db.end()
console.log(
  'PASS graph lifecycle, real worker HTTP, queue, permissions, snapshots, DSH evidence, rollback, transfer and rebind',
)
