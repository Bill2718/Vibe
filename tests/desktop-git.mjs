// Run under a disposable OS home, with a real HTTPS Git server and the desktop cookie bridge.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as secureServer } from 'node:https'
import { join } from 'node:path'
import { once } from 'node:events'
import { client, password, source, home } from '../scripts/local-client.mjs'

const userHome = process.env.HOME
assert.equal(userHome, join(home, 'desktop-test'))
const profile = join(userHome, '.dsh/profiles/desktop')
mkdirSync(profile, { recursive: true })
process.chdir(profile)
const cert = join(userHome, 'local.crt')
const key = join(userHome, 'local.key')
writeFileSync(
  'tls.cnf',
  '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n',
)
execFileSync(
  'openssl',
  [
    'req',
    '-config',
    'tls.cnf',
    '-new',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-x509',
    '-days',
    '1',
    '-keyout',
    key,
    '-out',
    cert,
  ],
  { stdio: 'pipe' },
)
const remote = join(userHome, 'repo.git')
execFileSync('git', ['clone', '--bare', source, remote], { stdio: 'pipe' })
execFileSync('git', ['update-server-info'], { cwd: remote })
const secret = randomUUID()
const expected = 'Basic ' + Buffer.from('alice:' + secret).toString('base64')
let accepted = 0
const git = secureServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  if (req.headers.authorization !== expected)
    return res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
  accepted++
  const path = new URL(req.url, 'https://localhost').pathname
  if (!/^\/repo\.git\/(?:info\/refs|HEAD|objects\/[a-f0-9]{2}\/[a-f0-9]{38})$/.test(path))
    return res.writeHead(404).end()
  res.end(readFileSync(join(userHome, path)))
})
git.listen(0, '127.0.0.1')
await once(git, 'listening')
const url = 'https://127.0.0.1:' + git.address().port + '/repo.git'
const plain = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  if (!/^\/repo\.git\/(?:info\/refs|HEAD|objects\/[a-f0-9]{2}\/[a-f0-9]{38})$/.test(path))
    return res.writeHead(404).end()
  res.end(readFileSync(join(userHome, path)))
})
plain.listen(0, '127.0.0.1')
await once(plain, 'listening')
const admin = client()
await admin('login', { username: 'admin', password })
const { id } = await admin('systems', { code: 'TLS', name: '个人认证', description: '' })
const { bindingId } = await admin('systems/' + id + '/manage/bind', { source: url, branch: 'main' })
assert.equal(accepted, 0)
process.env.VIBE_SERVER_URL = 'http://127.0.0.1:' + process.env.VIBE_PORT
delete process.env.VIBE_HOME
// This isolated Git fixture supplies only webServer. The native desktop suite tests both defaults.
process.env.VIBE_ANALYSIS = '0'
process.env.VIBE_SESSIONS = '0'
delete process.env.VIBE_LOCAL_GIT
delete process.env.VIBE_GIT_FIXTURES
delete process.env.XDG_CONFIG_HOME
const { apply } = await import('../plugin/host.mjs')
const desktop = createServer()
await apply({
  effect: (fn) => fn(),
  webServer: { register: ({ handler }) => desktop.on('request', handler) },
})
desktop.listen(0, '127.0.0.1')
await once(desktop, 'listening')
const cookie = 'desktop=' + randomUUID()
async function request(path, body, status = 200) {
  const result = await fetch('http://127.0.0.1:' + desktop.address().port + '/vibe/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { cookie, 'x-vibe': '1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await result.json()
  assert.equal(result.status, status, JSON.stringify(data))
  return data
}
try {
  await request('login', { username: 'admin', password })
  assert.equal((await request('me')).localGit, true)
  const local = 'systems/' + id + '/local/'
  writeFileSync(
    join(userHome, '.gitconfig'),
    '[http]\n sslCAInfo = "' + cert + '"\n[credential]\n helper =\n helper = store\n',
  )
  const denied = await request(local + 'download', { bindingId }, 422)
  assert.ok(!denied.error.includes(secret))
  assert.equal(accepted, 0)
  assert.deepEqual(await request(local + 'status', { bindingId }), {})
  writeFileSync(
    join(userHome, '.git-credentials'),
    url.replace('https://', 'https://alice:' + secret + '@') + '\n',
    { mode: 0o600 },
  )
  const copy = await request(local + 'download', { bindingId })
  assert.ok(accepted > 0)
  assert.ok(copy.path.startsWith(join(profile, '.vibe/repos/')))
  assert.equal(readFileSync(join(copy.path, 'work.txt'), 'utf8'), 'second')
  assert.equal(
    execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: copy.path,
      encoding: 'utf8',
    }).trim(),
    url,
  )
  assert.equal(existsSync(join(home, 'repos')), false)
  const manage = 'systems/' + id + '/manage/bind'
  const extra = { operation: 'add', name: '前端', branch: 'main',
    source: 'http://127.0.0.1:' + plain.address().port + '/repo.git' }
  const other = await admin(manage, extra)
  await admin(manage, extra, 409)
  const httpCopy = await request(local + 'download', { bindingId: other.bindingId })
  assert.notEqual(httpCopy.path, copy.path)
  assert.equal((await request(local + 'sync', { bindingId: other.bindingId })).sha, copy.sha)
  assert.equal((await request(local + 'status', { bindingId })).path, copy.path)
  assert.equal((await request('systems/' + id + '/settings')).repos[1].name, '前端')
  const rename = { ...extra, operation: 'replace', bindingId: other.bindingId, name: '管理前端' }
  assert.equal((await admin(manage, rename)).bindingId, other.bindingId)
  await admin(manage, { operation: 'remove', bindingId }, 409)
  await admin(manage, { operation: 'primary', bindingId: other.bindingId })
  assert.equal((await request('systems/' + id + '/settings')).repo.bindingId, other.bindingId)
  await admin(manage, { operation: 'remove', bindingId })
  await request(local + 'status', { bindingId }, 409)
  assert.equal((await request(local + 'status', { bindingId: other.bindingId })).path, httpCopy.path)
  console.log('PASS HTTP clone and sync alongside HTTPS, promotion and removal')
  await request('logout', {})
  await request(local + 'status', { bindingId }, 401)
  console.log(
    'PASS desktop session bridge, HTTPS rejection without personal credentials, authenticated Git clone and logout',
  )
} finally {
  desktop.close()
  plain.close()
  git.close()
}
