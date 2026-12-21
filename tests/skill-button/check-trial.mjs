import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const { runs, records, model, archiveSha256 } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
assert.equal(records, 0)
assert.equal(runs.length, 2)
assert.equal(model.length, 4)
assert.equal(new Set(model.map((e) => e.pid)).size, 1)
assert.equal(new Set(runs.map((e) => e.source)).size, 2)
assert.equal(new Set(runs.map((e) => e.sha256)).size, 2)
for (const [i, code] of ['MES', 'WMS'].entries()) {
  const [before, after] = model.filter((e) => e.code === code)
  assert.equal(before.event, 'before-context')
  assert.equal(before.complete, true)
  assert.equal(new Set(before.verified).size, 5)
  assert.equal(after.event, 'trial-context')
  assert.equal(after.role, 'tool')
  assert.equal(after.provider, 'vibe-workbench')
  assert.equal(after.ok, true)
  assert.equal(after.marker, code === 'MES')
  const run = runs[i]
  assert.equal(run.sid, i + 1)
  assert.ok(run.loaded)
  assert.equal(after.version, i ? 'version-' + run.version : 'draft-' + run.draft + '-r' + run.revision)
  assert.ok(run.files.some((f) => f.path === 'references/interview.md'))
  for (const k of ['runId', 'source', 'sha256']) assert.equal(after[k], run[k])
  assert.equal(after.actual, run.sha256)
}
if (process.argv[3])
  assert.equal(createHash('sha256').update(readFileSync(process.argv[3])).digest('hex'), archiveSha256)
console.log('PASS DSH trial evidence: five entries, MES revision, WMS default, matched tool inputs, zero records')
