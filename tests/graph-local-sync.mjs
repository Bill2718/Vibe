import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { db } from '../server/core.ts'
import { scheduleGraphs } from '../server/graphs.ts'
import { client, origin, password, home } from '../scripts/local-client.mjs'
import { createGraphWorker } from '../plugin/graph-worker.mjs'
import sample from './fixtures/ua-procurement.json' with { type: 'json' }

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'DIR', name: '本地知识库', description: '' })
const root = 'systems/' + sid, path = root + '/graph'
await admin(path, { ownerId: 1 })
await admin(path + '/initialize', {}, 409)
const login = await fetch(origin + '/vibe/api/login', {
  method: 'POST', headers: { origin, 'x-vibe': '1', 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password }),
})
const cookie = login.headers.get('set-cookie').split(';')[0]
const target = new URL(origin)
const directory = join(home, '中文 空格', '.ua')
await mkdir(directory, { recursive: true })
const metadata = { gitCommitHash: 'a'.repeat(40) }
const domain = { ...sample, project: metadata }
const writeDomain = () => writeFile(join(directory,'domain-graph.json'), JSON.stringify(domain))
const structure = { nodes: [{ id: 'file:secret-name.js' }], edges: [], project: metadata }
const writeStructure = () => writeFile(join(directory,'knowledge-graph.json'), JSON.stringify(structure))
await writeStructure()
await writeDomain()
let uploads = 0, builds = 0
const bodies = []
const worker = createGraphWorker({
  home, sessions: new Map([['desktop', cookie]]), getTarget: () => target,
  build: () => { builds++ },
  fetchApi(url, options) {
    if (options.body) bodies.push(options.body)
    if (url.pathname.endsWith('/upload')) uploads++
    return fetch(url, options)
  },
})
async function directoryAction(action, modeRevision = 0, expected = 200) {
  const req = Readable.from([Buffer.from(JSON.stringify({ action, modeRevision, directory }))])
  Object.assign(req, { method: 'POST', headers: { 'x-vibe': '1' } })
  let status, result
  await worker.directory(req, {
    writeHead(code) { status = code; return this },
    end(text) { result = JSON.parse(text) },
  }, 'desktop', sid)
  assert.equal(status, expected, JSON.stringify(result))
  return result
}
const status = () => admin(path)
assert.ok((await directoryAction('check')).domains)
await directoryAction('save')
for (let i = 0; i < 80 && !(await status()).version; i++) await new Promise(r => setTimeout(r, 50))
const first = await status()
assert.equal(first.version, 1, JSON.stringify(first))
assert.equal(first.job.stage, '已更新 2 个图谱文件 · 已发布 V1')
assert.equal(first.mode, 'local')
assert.equal(first.hasRepo, false)
assert.equal((await directoryAction('read', 1)).directory, directory)
await admin('graph-agent/claim', {sid}, 409)
await admin(path + '/runner', {}, 409)
await admin(path + '/rebuild', {}, 409)
await admin(path + '/mode', {mode:'repository', modeRevision:1},409)
await directoryAction('save', 0, 409)
await admin(path + '/update', {})
await worker.kick()
assert.equal((await status()).job.stage, '本地知识库暂无更新')
assert.equal(uploads, 1)
// A stale schedule and a changed file must not initiate any local scan.
await db.query('UPDATE system_graphs SET scheduled_on=scheduled_on-7 WHERE sid=$1', [sid])
const before = (await status()).job.id
domain.nodes[0].summary = '新的业务内容'
await writeDomain()
await scheduleGraphs()
await worker.kick()
assert.equal((await status()).job.id, before)
assert.equal(uploads, 1)
await admin(path + '/update', {})
await admin(path + '/mode', {mode:'local',binding:randomUUID(),modeRevision:1},409)
await worker.kick()
assert.equal((await status()).version, 2)
assert.equal((await status()).job.stage, '已更新 1 个图谱文件 · 已发布 V2')
structure.description = 'metadata only'
await writeStructure()
await admin(path + '/update', {})
await worker.kick()
assert.equal((await status()).version, 2)
assert.equal((await status()).job.stage,'已更新 1 个图谱文件 · 业务知识无变化')
structure.project = {gitCommitHash:'f'.repeat(40)}
await writeStructure()
await admin(path + '/update', {})
await worker.kick()
assert.equal((await status()).job.status, 'failed')
assert.equal((await status()).version, 2)
const repo = { source: 'https://example.invalid/dir.git', branch: 'main' }
await admin(root + '/manage/bind',repo)
assert.equal((await status()).version, 2)
const bindingId = (await admin('me')).systems.find(s => s.id === sid).repo.bindingId
await admin(root + '/manage/bind',{operation:'remove',bindingId})
assert.equal((await status()).version, 2)
await admin(root + '/manage/bind',repo)
assert.equal(builds,0)
assert.ok(!bodies.join('').includes('secret-name.js') && !bodies.join('').includes('中文 空格'))
await admin(path + '/mode', {mode:'repository',modeRevision:1})
const back = await status()
assert.equal(back.version, 2)
assert.equal(back.versionMode,'local')
assert.equal(back.mode, 'repository')
assert.equal(back.job.trigger, 'rebuild')
assert.equal(back.directoryBound, false)
await admin(path + '/cancel', {})
// Transferring ownership invalidates the old directory and any in-flight lease.
const binding = randomUUID()
await admin(path + '/mode', {mode:'local',modeRevision:2,binding})
const {job} = await admin('graph-agent/claim', {sid,binding})
const nextPassword = randomUUID()
const {id:uid} = await admin('users',{username:'localowner',name:'新管理员',password:nextPassword})
await admin(root+'/manage/member',{uid,roles:['dev']})
const next = client()
await next('login',{username:'localowner',password:nextPassword})
await next(path+'/mode',{mode:'local',modeRevision:3,binding:randomUUID()},403)
await admin(path + '/owner', {ownerId:uid})
await admin('graph-agent/jobs/'+job.id+'/complete',{sid,binding,lease:job.lease,unchanged:true},403)
await next('graph-agent/claim',{sid,binding},409)
assert.equal((await next(path)).directoryBound,false)
assert.equal((await next(path)).version,2)
await directoryAction('read',4,403)
await db.end()
console.log('PASS local sync without Git, private directory, manual only, changed file counts, digest, versioning, Git independence and switching')
