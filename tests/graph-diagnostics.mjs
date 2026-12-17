import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { gitError, gitOptions, graphDiagnostics } from '../plugin/graph-diagnostics.mjs'
import { runGraphCommand, buildGraph } from '../plugin/graph-build.mjs'
import { inspectEnvironment } from '../plugin/graph-environment.mjs'

import { toolDisplay } from '../plugin/graph-commands.mjs'
assert.equal(toolDisplay('bash', {command:'node /private/scan-project.mjs --token fake-token'}), 'bash · node <UA>/scan-project.mjs <参数> <参数>')
const args = ['checkout', '--detach', 'abc']
assert.deepEqual(gitOptions(args, 'win32'), ['-c', 'core.longpaths=true', ...args])
assert.deepEqual(gitOptions(args, 'darwin'), args)
for (const [op, message, kind] of [
  ['fetch', 'Authentication failed', 'auth'], ['fetch', 'SSL certificate problem','tls'],
  ['checkout', 'Filename too long', 'long'], ['checkout', 'unable to create file: Permission denied', 'permission'],
  ['checkout', 'invalid path', 'invalid'], ['checkout', 'bad', 'checkout'],
  ['fetch', 'RPC failed; curl 18', 'network'], ['fetch', 'bad', 'fetch'],
  ['fetch', "couldn't find remote ref", 'branch'], ['init', 'No space left on device', 'space'],
]) {
  const error = gitError(op, 128, message + ' https://private:fake-token@fixture.invalid/path')
  assert.equal(error.info.kind, kind)
  assert.doesNotMatch(JSON.stringify(error) + error.message, /fake-token|private|fixture/)
}
const root = await mkdtemp(join(tmpdir(), 'graph-test-'))
const cwd = process.cwd()
const effects = [], servers = []
async function serve(handler) {
  const instance = createServer(handler)
  servers.push(instance)
  instance.listen(0, '127.0.0.1')
  await once(instance, 'listening')
  return 'http://127.0.0.1:' + instance.address().port
}
try {
  const desktop = join(root, 'profiles', 'desktop')
  const home = join(desktop, '.vibe')
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'graph-worker.json'), JSON.stringify({ command: process.execPath, args: [] }), { mode: 0o600 })
  const repo = { bindingId: randomUUID(), branch: 'main' }
  let failure
  const record = { id: 91, status: 'failed', stage: '请检查本机仓库访问' }
  const origin = await serve(async (req, res) => {
    if (req.url.startsWith('/private-repo')) return res.writeHead(403).end('fake-token')
    res.setHeader('content-type', 'application/json')
    const send = value => res.end(JSON.stringify(value))
    if (req.url.endsWith('/login')) {
      res.setHeader('set-cookie', 'vibe_' + new URL(origin).port + '=fixture')
      return send({})
    }
    if (req.url.endsWith('/me')) return send({ user: { id: 7 }, systems: [{ id: 3, enabled: true, graphOwner: true, repo }] })
    if (req.url.endsWith('/claim')) return send({ job: { id: 91, lease: randomUUID(), repo } })
    if (req.url.endsWith('/fail')) {
      let raw = ''
      for await (const part of req) raw += part
      failure = JSON.parse(raw)
    }
    if (req.url.endsWith('/graph')) return send({ job: record })
    if (req.url.endsWith('/jobs')) return send({ jobs: [record, { ...record, id: 90 }] })
    return send({})
  })
  repo.source = origin + '/private-repo'
  Object.assign(process.env, { DSH_HOME: root, VIBE_SERVER_URL: origin, VIBE_ANALYSIS: '0', VIBE_SESSIONS: '0',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-gitconfig'), GIT_TERMINAL_PROMPT: '0', NO_PROXY: '127.0.0.1' })
  delete process.env.VIBE_HOME
  process.chdir(desktop)
  const result = await inspectEnvironment(home, 3, repo)
  assert.match(result.checks.at(-1).detail, /git ls-remote.*认证.*命令 git .*ls-remote/)
  let handler
  const { apply } = await import('../plugin/host.mjs')
  await apply({ effect: fn => effects.push(fn()), webServer: { register: route => { handler = route.handler } } })
  const bridge = await serve(handler)
  const request = async (path, user = 7, method = 'GET') => {
    const response = await fetch(bridge + '/vibe/api/' + path, {
      method, headers: { cookie: 'desktop=test', origin: bridge, 'x-vibe-user': String(user) },
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  await request('login', 7, 'POST')
  for (let n = 0; n < 100 && !failure; n++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(failure?.reason, 'git')
  assert.deepEqual(Object.keys(failure).sort(), ['lease', 'reason', 'sid'])
  const progress = async cookie => (await fetch(bridge + '/vibe/_graph-progress', { headers: { cookie } })).json()
  const local = await progress('desktop=test')
  assert.equal(local.jobs[0].status, 'failed')
  const cmd = local.jobs[0].commands[0]
  assert.match(cmd.text, /git .*fetch .*<仓库地址> refs\/heads\/<基准分支>/)
  assert.equal(cmd.code, 128)
  assert.equal(cmd.outcome, 'error')
  assert.match(local.jobs[0].message, /git fetch/)
  assert.doesNotMatch(JSON.stringify(local), /private-repo|fake-token|lease|fixture/)
  assert.deepEqual(await progress('desktop=other'), { jobs: [] })
  const path = 'systems/3/graph'
  const status = (await request(path)).job
  assert.ok(status.stage.endsWith(cmd.text))
  assert.match(status.stage, /git fetch.*认证/)
  assert.deepEqual((await request(path + '/jobs')).jobs.map(j => j.stage), [status.stage, record.stage])
  assert.equal((await request(path, 8)).job.stage, record.stage)
  assert.equal((await request('systems/4/graph')).job.stage, record.stage)
  const base = join(home, 'graph-worker')
  const dir = join(base, (await readdir(base))[0], '7', '3')
  const log = await readFile(join(dir, 'git-diagnostics.json'), 'utf8')
  assert.doesNotMatch(log + status.stage, /private-repo|fake-token|127\.0\.0\.1|fixture|graph-test-/)
  const fresh = { job: { ...record } }
  await graphDiagnostics().annotate(dir, fresh)
  assert.equal(fresh.job.stage, status.stage)
  await assert.rejects(runGraphCommand('git', ['checkout', '--detach', 'bad-ref'], {
    operation: 'checkout', cwd: join(dir, repo.bindingId), repo: 2,
  }), e => e.info?.kind === 'checkout' && e.message.includes('仓库 2'))
  const blocked = join(root, 'blocked')
  await writeFile(blocked, '')
  await assert.rejects(buildGraph({ directory: join(blocked, 'child'), job: { repo } }),
    e => e.cause?.info?.op === 'mkdir')
  console.log('PASS Git 403 preflight, fetch, checkout, local-only desktop status, history, restart, redaction and Windows arguments')
} finally {
  process.chdir(cwd)
  for (const stop of effects) stop?.()
  for (const server of servers) server.close()
  await rm(root, { recursive: true, force: true })
}
