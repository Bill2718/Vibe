import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { client, home, password, source } from '../scripts/local-client.mjs'

const admin = client()
await admin('login', { username: 'admin', password })
const { id } = await admin('systems', { name: 'Git 任务验收', code: 'GITQA', description: '隔离测试' })
const system = 'systems/' + id + '/'
await admin(system + 'manage/member', { uid: 1, roles: ['admin', 'req', 'design', 'dev'] })
const submit = (title) =>
  admin(system + 'records', {
    kind: 'req',
    base: 0,
    content: { title, background: '', goal: '', detail: '检查任务与提交并行', notes: '', cases: [] },
  })
await mkdir(source)
const git = (...args) =>
  execFileSync(process.env.VIBE_TEST_GIT, args, { cwd: source, encoding: 'utf8' }).trim()
git('init', '-b', 'main')
git('config', 'user.email', 'git-task@example.invalid')
git('config', 'user.name', 'Git fixture')
git('commit', '--allow-empty', '-m', 'first')
const bound = await admin(system + 'manage/bind', { source, branch: 'main' })
const abc = await submit('验证老提交')
const design = await admin(system + 'records', {
  kind: 'design',
  base: 0,
  num: abc.num,
  parent: abc.id,
  content: { business: '测试', technical: '', ui: '', tasks: '', verify: '' },
})

git('commit', '--allow-empty', '-m', 'second')
const gate = join(home, 'git-gate')
await writeFile(gate, '')
const pending = admin(system + 'manage/sync', {})
let next
try {
  for (let i = 0; i < 90 && !existsSync(gate + '.ready'); i++) await delay(50)
  assert.ok(existsSync(gate + '.ready'), 'sync reached the slow Git command')
  const reserved = await admin(system + 'settings')
  assert.equal(reserved.repoTask.state, 'running')
  assert.equal(reserved.repo.sha, bound.sha)
  await admin(system + 'manage/bind', { source, branch: 'main' }, 409)
  const concurrent = await Promise.race([submit('仓库同步中提交需求'), delay(2500, null, { ref: false })])
  assert.ok(concurrent?.id, 'same-system write finishes while Git is still blocked')
  await admin(system + 'records', {
    kind: 'dev',
    num: abc.num,
    base: 0,
    parent: design.id,
    content: { changes: '登记原有效提交', sha: bound.sha, self: '', notes: '' },
  })
} finally {
  await rm(gate)
  next = await pending
}
assert.equal(next.bindingId, bound.bindingId)
assert.notEqual(next.path, bound.path)
assert.equal(next.sha, git('rev-parse', 'HEAD'))
await access(bound.path)
const db = new pg.Client()
await db.connect()
try {
  const abandoned = randomUUID()
  const staging = join(home, 'repos', abandoned)
  await mkdir(staging)
  await db.query("INSERT INTO git_tasks(id,sid,uid,action,state) VALUES($1,$2,1,'sync','running')", [
    abandoned,
    id,
  ])
  const rebound = await admin(system + 'manage/bind', { source, branch: 'main' })
  assert.notEqual(rebound.bindingId, bound.bindingId)
  assert.equal(existsSync(staging), false)
  const unchanged = await admin(system + 'manage/sync', {})
  assert.equal(unchanged.path, rebound.path)
  assert.equal(unchanged.bindingId, rebound.bindingId)
  const {
    rows: [task],
  } = await db.query('SELECT state,message FROM git_tasks WHERE id=$1', [abandoned])
  assert.match(task.message, /任务中断/)
  assert.equal(task.state, 'failed')
  const { rowCount } = await db.query('SELECT id FROM git_bindings WHERE sid=$1', [id])
  assert.equal(rowCount, 2)
  await admin(system + 'manage/bind', { source, branch: 'missing' }, 422)
  let settings = await admin(system + 'settings')
  assert.equal(settings.repoTask.state, 'failed')
  assert.equal(settings.repo.dir, rebound.dir)
  git('reset', '--hard', 'HEAD~1')
  git('commit', '--allow-empty', '-m', 'diverged')
  await admin(system + 'manage/sync', {}, 422)
  settings = await admin(system + 'settings')
  assert.equal(settings.repo.sha, rebound.sha)
  assert.equal(settings.repoTask.state, 'failed')
} finally {
  await db.end()
}
console.log(
  'PASS Git task split, pending writes, exact snapshots, serialization, retry recovery and binding history',
)
