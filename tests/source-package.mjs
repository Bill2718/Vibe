import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { fromBufferPromise } from 'yauzl'

const root = fileURLToPath(new URL('../', import.meta.url))
const prefix = 'Vibe-DSH-' + JSON.parse(readFileSync(join(root, 'package.json'))).version
const path = process.argv[2] || join(root, 'output/first-delivery', prefix + '.zip')
const data = readFileSync(path)
const sha = createHash('sha256').update(data).digest('hex')
assert.equal(readFileSync(path + '.sha256', 'utf8').trim(), sha + '  ' + basename(path))
const archive = await fromBufferPromise(data, { strictFileNames: true, validateEntrySizes: true })
const files = new Set()
let unicode = 0
for await (const entry of archive.eachEntry()) {
  if (entry.fileName.endsWith('/')) continue
  assert.ok(entry.fileName.startsWith(prefix + '/'))
  const relative = entry.fileName.slice(prefix.length + 1)
  assert.doesNotMatch(relative, /(^|\/)(?:node_modules|\.env.*|\.local|\.git|.*\.(?:key|pem|sqlite|zip))($|\/)/i)
  assert.ok(!files.has(relative), relative)
  files.add(relative)
  if (/[^\x00-\x7f]/.test(relative)) {
    assert.ok(entry.generalPurposeBitFlag & 0x800, 'Missing UTF-8 filename flag')
    unicode++
  }
  const src = join(root, relative)
  assert.ok((await buffer(await archive.openReadStreamPromise(entry))).equals(readFileSync(src)), relative)
  if (process.platform !== 'win32') {
    assert.equal((entry.externalFileAttributes >>> 16) & 0o111, statSync(src).mode & 0o111, relative)
  }
}
for (const file of ['package-lock.json', 'scripts/start-web.sh', 'server/main.ts', 'web/index.html',
  'docs/guide/Vibe-研发全流程操作指南.html']) assert.ok(files.has(file), file)
console.log('PASS source ZIP digest, file contents, modes and UTF-8 names', files.size, unicode)
