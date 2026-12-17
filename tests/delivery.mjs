import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareDelivery } from '../plugin/delivery.mjs'

const home = await mkdtemp(join(tmpdir(), 'vibe-delivery-'))
const fixture = join(home, 'remote')
const dev = join(home, 'development', '2', '1', 'PO-0001-a')
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
await mkdir(dev, { recursive: true })
git(home, 'init', '--bare', fixture)
git(dev, 'init', '-b', 'main')
await writeFile(join(dev, 'order.js'), 'export const limit = 2\n')
git(dev, 'add', 'order.js')
git(dev, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'init')
const sha = git(dev, 'rev-parse', 'HEAD')
const repo = { bindingId: randomUUID(), source: 'https://fixture.invalid/remote', branch: 'main' }
const branch = 'vibe-delivery/' + repo.bindingId + '/42'
let status = 'pending'
const server = createServer(async (req, res) => {
  const uid = Number(req.headers['x-vibe-user'])
  let out
  if (req.url.endsWith('/me'))
    out = { user: { id: uid }, systems: [{ id: 1, enabled: true, roles: ['dev'], sourceAccess: true, repo }] }
  else if (req.method === 'POST') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(body.sha, sha)
    assert.equal(uid, body.action === 'push' ? 2 : 3)
    status = body.action === 'push' ? 'pushed' : 'verified'
    out = { status }
  } else out = { repo, sha, branch, status, canPush: uid === 2, canVerify: uid === 3 }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(out))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const input = {
    target: new URL('http://127.0.0.1:' + server.address().port),
    session: 'test',
    sid: 1,
    recordId: 42,
    home,
    fixtures: home,
  }
  await assert.rejects(prepareDelivery({ ...input, user: 3, action: 'verify' }), /尚未交付/)
  await assert.rejects(prepareDelivery({ ...input, user: 3, action: 'push' }), /源码授权/)
  await prepareDelivery({ ...input, user: 2, action: 'push' })
  assert.equal(git(fixture, 'rev-parse', 'refs/heads/' + branch), sha)
  const result = await prepareDelivery({ ...input, user: 3, action: 'verify' })
  assert.notEqual(result.path, dev)
  assert.equal(git(result.path, 'rev-parse', 'HEAD'), sha)
  assert.equal(git(result.path, 'branch', '--show-current'), '')
  assert.equal(status, 'verified')
  console.log('PASS local Git delivery, test account independently fetched the exact commit')
} finally {
  server.close()
  await rm(home, { recursive: true, force: true })
}
