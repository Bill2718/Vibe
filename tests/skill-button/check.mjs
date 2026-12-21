import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const file = process.argv[2]
const {service,model} = JSON.parse(readFileSync(file, 'utf8'))
const events = (rows, event) => rows.filter(row => row.event === event)
const opens = events(service, 'resolve')
const reads = events(service, 'read')
const before = events(model, 'before-context')
const after = events(model, 'after-context')
const names = ['design','detailed-design','development','requirement','testing'].map(x => 'vibe-' + x)
assert.deepEqual(service.map(row=>row.event), ['ready','resolve','resolve','read','read','overlap'])
assert.deepEqual(service.at(-1).systems.toSorted(), [1,2])
assert.deepEqual(model.map(row=>row.event), ['before-context','before-context','after-context','after-context'])
assert.equal(new Set(model.map(row=>row.pid)).size,1)
assert.equal(new Set(opens.map(row=>row.sessionId)).size,2)
assert.equal(new Set(opens.map(row=>row.runId)).size,2)
assert.equal(new Set(after.map(row=>row.source)).size,2)
for (const code of ['MES','WMS']) {
  const key = row => row.code === code
  const binding = opens.find(key)
  assert.equal(binding.sid, code === 'MES' ? 1 : 2)
  const read = reads.find(row => row.runId === binding.runId)
  assert.equal(read.sessionId,binding.sessionId)
  assert.equal(read.sha256,binding.sha256)
  const first = before.find(key)
  assert.equal(first.complete,true)
  assert.deepEqual(first.verified.toSorted(), names)
  assert.deepEqual(first.entries.map(([name,provider]) => {
    assert.equal(provider,'vibe-workbench')
    return name
  }).toSorted(), names)
  assert.deepEqual(first.tags,[])
  const result = after.find(key)
  assert.equal(result.ok,true)
  assert.equal(result.role,'tool')
  assert.equal(result.provider,'vibe-workbench')
  assert.match(result.source,/^vibe-run-/)
  assert.deepEqual(result.tags,[binding.tag])
  assert.ok(binding.tag.startsWith('VB3-'+code+'-'))
  for (const field of ['runId','version','sha256']) assert.equal(result[field],binding[field])
  const text = (code === 'MES' ? '先确认工单或订单。' : '先核对库位与冻结库存。') + binding.tag
  assert.equal(createHash('sha256').update(text).digest('hex'), result.sha256)
}
console.log('PASS single provider 5/5, concurrent reads, version, session, digest and model tool inputs')
