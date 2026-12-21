import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { operate } from '../plugin/local-git.mjs'
import { client, home, password, source } from '../scripts/local-client.mjs'

const admin = client(),
  member = client()
await admin('login', { username: 'admin', password })
const { id: user } = await admin('users', { username: 'gitqa', name: 'Git QA', password })
await member('login', { username: 'gitqa', password })
const { id } = await admin('systems', { code: 'GITQA', name: 'Git 验收', description: '' })
const system = 'systems/' + id + '/'
const remote = 'https://fixture.invalid/eam'
const bind = (branch) => admin(system + 'manage/bind', { source: remote, branch })
const local = (api, action, bindingId, status = 200) => api(system + 'local/' + action, { bindingId }, status)
// Configuration succeeds before a remote repository is available.
for (const branch of ['-bad', 'a..b', 'topic/.hidden', 'topic/abc.lock', 'a//b', 'HEAD']) {
  await admin(system + 'manage/bind', { source: remote, branch }, 422)
}
for (const source of ['http://user:pw@git.internal/app', 'http://git.internal/app?token=x',
  'http://git.internal/app#main', 'file:///tmp/app', 'ssh://git.internal/app']) {
  await admin(system + 'manage/bind', { source, branch: 'main' }, 422)
}
const bound = await bind('main')
assert.equal(bound.source, remote)
assert.equal((await bind('main')).bindingId, bound.bindingId)
assert.equal(bound.sha, undefined)
assert.equal(existsSync(join(home, 'repos')), false)
assert.equal((await admin('me')).localGit, true)
await admin(system + 'commits', undefined, 404)
await admin(system + 'manage/sync', {}, 404)
await admin(system + 'manage/probe', { source: remote, branch: 'main' }, 404)
const directOrigin = 'http://127.0.0.1:' + process.env.VIBE_PORT
const headers = { Origin: directOrigin, 'X-Vibe': '1', 'Content-Type': 'application/json' }
const directLogin = await fetch(directOrigin + '/vibe/api/login', {
  method: 'POST',
  headers,
  body: JSON.stringify({ username: 'admin', password }),
})
assert.equal(directLogin.status, 200)
const direct = await fetch(directOrigin + '/vibe/api/' + system + 'local/download', {
  method: 'POST',
  headers: { ...headers, Cookie: directLogin.headers.get('set-cookie').split(';')[0] },
  body: JSON.stringify({ bindingId: bound.bindingId }),
})
assert.equal(direct.status, 404)
assert.equal((await admin('me')).systems.find((row) => row.id === id).repo.bindingId, bound.bindingId)
await local(member, 'status', bound.bindingId, 403)
await member(system + 'manage/bind', { source: remote, branch: 'main' }, 403)
await admin(system + 'manage/member', { uid: user, roles: ['req'] })
await local(member, 'commits', bound.bindingId, 403)
assert.deepEqual(await local(member, 'status', bound.bindingId), {})
mkdirSync(source, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
function commit(value) {
  writeFileSync(join(source, 'work.txt'), value)
  git('add', 'work.txt')
  git('-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', 'commit', '-qm', value)
  return git('rev-parse', 'HEAD')
}
const first = commit('first')
const ownerCopy = await local(admin, 'download', bound.bindingId)
const memberCopy = await local(member, 'download', bound.bindingId)
assert.equal(ownerCopy.sha, first)
assert.notEqual(ownerCopy.path, memberCopy.path)
assert.equal(readFileSync(join(memberCopy.path, 'work.txt'), 'utf8'), 'first')
await local(member, 'commits', bound.bindingId, 403)
assert.equal((await local(admin, 'commits', bound.bindingId))[0].sha, first)
// Exercise association against the real service and isolated local Git fixtures.
const fixtureHome = join(home, 'client')
const directSession = directLogin.headers.get('set-cookie').split(';')[0]
const localOp = (action, body = {}) => operate({
  target: new URL(directOrigin), home: fixtureHome, fixtures: process.env.VIBE_GIT_FIXTURES,
  session: directSession, sid: id, action, body: { bindingId: bound.bindingId, ...body },
})
const custom = join(home, '现有仓库')
execFileSync('git', ['clone', '--branch', 'main', source, custom], {stdio:'ignore'})
writeFileSync(join(custom, 'unsaved.txt'), 'keep')
process.env.VIBE_TEST_PICK_DIRECTORY = custom
const selection = await localOp('pick')
assert.equal(selection.kind, 'existing')
assert.equal(selection.dirty, true)
const linked = await localOp('associate', {token:selection.token})
assert.equal(linked.path, custom)
assert.equal(readFileSync(join(custom,'unsaved.txt'),'utf8'), 'keep')
assert.equal((await localOp('status')).path, custom)
await assert.rejects(localOp('associate', {token:selection.token}), /失效/)
await assert.rejects(localOp('sync'), /未提交/)
execFileSync('git',['switch','-qc','wrong-branch'],{cwd:custom})
await assert.rejects(localOp('pick'), /分支与系统分支不同/)
execFileSync('git',['switch','-q','main'],{cwd:custom})
execFileSync('git',['remote','set-url','origin',source+'-other'],{cwd:custom})
await assert.rejects(localOp('pick'), /地址不匹配/)
execFileSync('git',['remote','set-url','origin',source],{cwd:custom})
const empty = join(home, '空目录')
mkdirSync(empty)
process.env.VIBE_TEST_PICK_DIRECTORY = empty
const emptySelection = await localOp('pick')
assert.equal(emptySelection.kind,'empty')
assert.equal((await localOp('associate',{token:emptySelection.token})).sha, first)
assert.equal(readFileSync(join(empty,'work.txt'),'utf8'),'first')
assert.equal(readFileSync(join(custom,'unsaved.txt'),'utf8'),'keep')
const race = join(home,'下载确认期间新增文件')
mkdirSync(race)
process.env.VIBE_TEST_PICK_DIRECTORY = race
const pending = await localOp('pick')
writeFileSync(join(race,'keep.txt'),'keep')
await assert.rejects(localOp('associate',{token:pending.token}), /不是 Git 仓库/)
assert.equal(readFileSync(join(race,'keep.txt'),'utf8'),'keep')
assert.equal((await localOp('status')).path, empty)
const conflict = join(home,'非空目录')
mkdirSync(conflict)
writeFileSync(join(conflict,'important.txt'),'preserve')
process.env.VIBE_TEST_PICK_DIRECTORY = conflict
await assert.rejects(localOp('pick'), /不是 Git 仓库/)
assert.equal(readFileSync(join(conflict,'important.txt'),'utf8'),'preserve')
delete process.env.VIBE_TEST_PICK_DIRECTORY
console.log('PASS associate existing dirty repository, persistent path, replay rejection, empty clone and conflict preservation')
const second = commit('second')
await admin(system + 'local/commits', { bindingId: bound.bindingId, q: second }, 422)
writeFileSync(join(memberCopy.path, 'unsaved.txt'), 'local')
await local(member, 'sync', bound.bindingId, 409)
assert.equal(readFileSync(join(memberCopy.path, 'unsaved.txt'), 'utf8'), 'local')
assert.equal((await local(admin, 'sync', bound.bindingId)).sha, second)
assert.equal((await local(member, 'status', bound.bindingId)).sha, first)
assert.equal((await local(admin, 'commits', bound.bindingId))[0].sha, second)
git('branch', 'alternate')
const records = system + 'records'
const req = await admin(records, {
  kind: 'req',
  base: 0,
  content: { title: '提交核对', background: '', goal: '', detail: '核对绑定', cases: [], notes: '' },
})
const design = await admin(records, {
  kind: 'design',
  base: 0,
  num: req.num,
  parent: req.id,
  content: { business: '提交核对', technical: '', ui: '', tasks: '', verify: '' },
})
const entry = {
  kind: 'dev',
  base: 0,
  num: req.num,
  parent: design.id,
  content: { bindingId: bound.bindingId, sha: first, changes: '修改', self: '', notes: '' },
}
await admin(records, { ...entry, content: { ...entry.content, sha: 'bad' } }, 400)
const rebound = await bind('alternate')
await admin(records, entry, 409)
await admin(records, { ...entry, content: { ...entry.content, bindingId: rebound.bindingId } })
const saved = (await admin(records))[0].content.git
assert.equal(saved.branch, 'alternate')
assert.equal(saved.repoId, rebound.bindingId)
assert.equal(saved.sha, first)
assert.equal(saved.path, undefined)
console.log('PASS manual registration validates SHA and rejects stale binding')
assert.notEqual(rebound.bindingId, bound.bindingId)
await local(admin, 'status', bound.bindingId, 409)
assert.deepEqual(await local(admin, 'status', rebound.bindingId), {})
assert.equal((await local(admin, 'download', rebound.bindingId)).sha, second)
await admin(system + 'manage/member', { uid: user, roles: [] })
await local(member, 'status', rebound.bindingId, 403)
assert.equal(existsSync(join(home, 'repos')), false)
console.log(
  'PASS Git configuration without server checkout, local download and sync, member isolation, dirty checkout preservation and rebind',
)
