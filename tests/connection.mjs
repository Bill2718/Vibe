import assert from 'node:assert/strict'
import { realpathSync, mkdtempSync, mkdirSync, statSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { connection, serviceUrl } from '../plugin/connection.mjs'
import { installAnalysisBridge } from '../plugin/requirement.mjs'

assert.equal(serviceUrl(' https://VIBE.example.org:443/vibe/ ').origin, 'https://vibe.example.org')
assert.equal(serviceUrl('http://vibe.example.org/vibe/').origin, 'http://vibe.example.org')
assert.equal(serviceUrl('http://192.168.1.10:8080/vibe').origin, 'http://192.168.1.10:8080')
for (const bad of [
  'http://alice:password@vibe.internal',
  'http://vibe.internal?token=x',
  'http://vibe.internal:0',
  'http://vibe.internal/admin',
  'ftp://vibe.internal',
  'https://a:b@vibe.example.org',
  'https://vibe.example.org/?a',
  'https://vibe.example.org/#',
  'https://vibe.example.org/admin',
  'file:///tmp',
  '',
])
  assert.throws(() => serviceUrl(bad))
const home = realpathSync(mkdtempSync(join(tmpdir(), 'vibe-connection-')))
if (process.platform !== 'win32') {
  let dispose
  const warn = console.warn
  const messages = []
  try {
    console.warn = (...args) => messages.push(args.join(' '))
    installAnalysisBridge({ effect: fn => { dispose = fn() } }, join(home, 'x'.repeat(128)))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(messages.length, 1)
    assert.match(messages[0], /同机方案助手/)
    assert.ok(!messages[0].includes(home))
  } finally {
    console.warn = warn
    dispose?.()
  }
  console.log('PASS oversized optional local socket does not terminate the workbench')
}
const cwd = process.cwd()
let protocol = 4, valid = false,
  changes = 0
const server = createServer((req, res) => {
  assert.equal(req.headers.cookie, undefined)
  assert.equal(req.headers.authorization, undefined)
  if (req.url === '/vibe/api/health')
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ok:true,workbenchProtocol:protocol}))
  assert.equal(req.url, '/vibe/')
  res.writeHead(200, { 'content-type': 'text/html' }).end(valid ? '<title>Vibe 研发管理</title>' : 'other')
})
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = 'http://[::ffff:7f00:1]:' + server.address().port
  for (const key of ['VIBE_SERVER_URL', 'VIBE_ANALYSIS', 'VIBE_SESSIONS', 'VIBE_HOME'])
    delete process.env[key]
  const config = () => connection(home, true, () => changes++)
  const initial = config()
  assert.equal(initial.target, null)
  async function save(instance, key = 'desktop', previous = '') {
    const req = Readable.from([JSON.stringify({ address: address + '/vibe/', previous })])
    req.method = 'POST'
    req.headers = { 'x-vibe-config': '1', 'content-type': 'application/json' }
    let status
    await instance.handle(
      req,
      {
        writeHead(code) {
          status = code
          return this
        },
        end() {},
      },
      key,
    )
    return status
  }
  assert.equal(await save(initial, null), 403)
  assert.equal(await save(initial), 400)
  assert.equal(initial.target, null)
  valid = true
  assert.equal(await save(initial), 400)
  protocol = 5
  assert.equal(await save(initial), 200)
  assert.equal(await save(initial), 409)
  assert.equal(await save(initial, 'desktop', address), 200)
  assert.equal(changes, 1)
  assert.equal(config().target.origin, address)
  assert.equal(statSync(join(home, 'server-url')).mode & 0o777, 0o600)
  process.env.VIBE_SERVER_URL = 'http://managed.example.org:8080'
  const managed = config()
  assert.equal(managed.target.origin, process.env.VIBE_SERVER_URL)
  assert.equal(await save(managed), 403)
  process.env.DSH_HOME = home
  const desktop = join(home, 'profiles', 'desktop')
  mkdirSync(desktop, { recursive: true })
  process.chdir(desktop)
  const inject = async (name) => (await import('../plugin/host.mjs?' + name)).inject.sort()
  assert.deepEqual(await inject('default'), ['llm', 'skills', 'tools', 'webServer'])
  process.env.VIBE_ANALYSIS = '0'
  assert.deepEqual(await inject('sessions'), ['llm', 'skills', 'tools', 'webServer'])
  process.env.VIBE_SESSIONS = '0'
  assert.deepEqual(await inject('off'), ['webServer'])
  console.log(
    'PASS desktop defaults, administrator overrides, public service validation, scoped writes and persistence',
  )
} finally {
  server.close()
  process.chdir(cwd)
  rmSync(home, { recursive: true, force: true })
}
