import { password, origin } from '../scripts/local-client.mjs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const headers = { origin, 'x-vibe': '1', 'Content-Type': 'application/json' }
const root = origin + '/vibe/api/'
const login = await fetch(root + 'login', {
  method: 'POST',
  headers,
  body: JSON.stringify({ username: 'admin', password }),
})
assert.equal(login.status, 200)
headers.cookie = login.headers.get('set-cookie').split(';')[0]
const system = root + 'systems/1/'
const kind = process.argv[2] || 'req'
const upload = (body) =>
  fetch(system + 'uploads/' + kind + '?name=limit.bin', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body,
  })
const file = Buffer.alloc(100 * 1024 * 1024 + 1)
for (let i = 0; i < file.length; i += 65537) file[i] = i % 251
const exact = file.subarray(0, -1)
const resp = await upload(exact)
const info = await resp.json()
assert.equal(resp.status, 200, JSON.stringify(info))
try {
  const read = await fetch(origin + info.url, { headers })
  assert.equal(read.status, 200)
  // DSH 0.2 may stream the response without a Content-Length header.
  const declared = read.headers.get('content-length')
  if (declared !== null) assert.equal(Number(declared), exact.length)
  const hash = createHash('sha256')
  let received = 0
  for await (const part of read.body) {
    received += part.byteLength
    hash.update(part)
  }
  assert.equal(received, exact.length)
  assert.equal(hash.digest('hex'), createHash('sha256').update(exact).digest('hex'))
  console.log('PASS 100 MB upload and SHA-256 download via DSH', kind)
  const over = await upload(file)
  assert.equal(over.status, 413, await over.text())
  assert.equal((await upload(Buffer.alloc(0))).status, 400)
  console.log('PASS rejected 100 MB + 1 byte and empty upload')
} finally {
  const discard = await fetch(system + 'discard', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ids: [info.id] }),
  })
  assert.equal(discard.status, 200)
  assert.equal((await fetch(origin + info.url, { headers })).status, 404)
}
