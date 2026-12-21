import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fromBufferPromise } from 'yauzl'
import { buffer } from 'node:stream/consumers'
import { root, json, sums, hash, lf, deployId } from '../scripts/windows-pack/common.mjs'
import { checkLock } from '../scripts/windows-pack/dependencies.mjs'
import { base, migrations } from '../scripts/windows-pack/dist.mjs'

assert.equal(deployId(root), base.deploy)
const lock = json(join(root, 'package-lock.json'))
checkLock(lock)
for (const value of [
  { link: true },
  { integrity: null },
  { resolved: 'file:../foo' },
  { resolved: 'https://test:secret@localhost/pkg' },
]) {
  const invalid = structuredClone(lock)
  Object.assign(invalid.packages['node_modules/pg'], value)
  assert.throws(() => checkLock(invalid), /npm/)
}
const temp = mkdtempSync(join(tmpdir(), 'Vibe 测试 '))
try {
  const path = join(temp, 'server/migrations'),
    history = join(temp, 'deployed.json')
  const migrationsDir = join(root, 'server/migrations')
  mkdirSync(path, { recursive: true })
  for (const file of readdirSync(migrationsDir)) copyFileSync(join(migrationsDir, file), join(path, file))
  const first = join(path, Object.keys(base.migrations)[0])
  writeFileSync(first, lf(first).replaceAll('\n', '\r\n'))
  const original = migrations(temp, history)
  for (const [file, digest] of Object.entries(base.migrations)) assert.equal(original.files[file], digest)
  writeFileSync(history, JSON.stringify({ migrations: original }))
  const next = String(Math.max(...Object.keys(original.files).map((n) => parseInt(n))) + 1).padStart(3, '0')
  const added = next + '-test.sql',
    extra = join(path, next + '-duplicate.sql')
  writeFileSync(join(path, added), 'SELECT 1;\r\n')
  const result = migrations(temp, history)
  assert.deepEqual(result.added, [added])
  assert.equal(result.files[added], hash('SELECT 1;\n'))
  writeFileSync(history, JSON.stringify({ migrations: result }))
  assert.deepEqual(migrations(temp, history).added, [])
  writeFileSync(extra, 'SELECT 2;')
  assert.throws(() => migrations(temp, history), /新编号/)
  rmSync(extra)
  rmSync(join(path, added))
  assert.throws(() => migrations(temp, history), /已发布/)
  writeFileSync(first, 'changed')
  assert.throws(() => migrations(temp, history), /已发布/)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
console.log('PASS deployment fingerprint, dependency restrictions and migration history')

if (process.argv[2]) {
  const dir = process.argv[2],
    meta = json(join(dir, 'release.json'))
  const names = Object.keys(meta.artifacts)
  assert.deepEqual(readdirSync(dir).sort(), [...names, 'release.json', 'SHA256SUMS'].sort())
  assert.equal(sums(dir, [...names, 'release.json']), lf(join(dir, 'SHA256SUMS')))
  assert.equal(names.length, 2)
  assert.equal(meta.mode, 'all')
  assert.equal(meta.linuxRuntimeTest, 'not_run')
  for (const file of names) {
    const bytes = readFileSync(join(dir, file))
    assert.equal(hash(bytes), meta.artifacts[file])
    const archive = await fromBufferPromise(bytes)
    const data = new Map()
    for await (const entry of archive.eachEntry()) {
      const path = entry.fileName.replace(/^Vibe-Plugin-[^/]+\//, '')
      assert(!data.has(path))
      if (/^(deploy\.sh|push-image\.sh|install\.command)$/.test(path))
        assert((entry.externalFileAttributes >>> 16) & 0o111)
      data.set(path, await buffer(await archive.openReadStreamPromise(entry)))
    }
    if (file.startsWith('Vibe-dist-')) {
      assert.equal(data.get('IMAGE_TAG').toString().trim(), meta.buildId)
      assert.deepEqual(data.get('vibe.env'), data.get('vibe.env.example'))
      for (const row of data.get('SHA256SUMS').toString().trim().split('\n'))
        assert.equal(hash(data.get(row.slice(66))), row.slice(0, 64))
    } else {
      const manifest = JSON.parse(data.get('manifest.json')).files
      assert.equal(data.size, Object.keys(manifest).length + 1)
      for (const [path, digest] of Object.entries(manifest)) assert.equal(hash(data.get(path)), digest)
      for (const [path, digest] of Object.entries(meta.shared)) assert.equal(manifest[path], digest)
      assert(!data.has('plugin/.env'))
    }
  }
  console.log('PASS paired output, plugin manifest, shared sources, Linux ZIP modes and checksums')
}
