import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'
async function pack(key, body) {
  const zip = new ZipFile(),
    out = buffer(zip.outputStream)
  zip.addBuffer(Buffer.from('---\nname: ' + key + '\ndescription: Method\n---\n' + body), 'SKILL.md')
  zip.end()
  return out
}
export async function combination({ api, mes, open, stage, client }) {
  const path = mes + '/compositions/' + stage
  const keys = ['one', 'two', 'three'].map((x) => stage + '-' + x)
  for (const k of keys)
    await api(mes + '/methods/new/upload?revision=0&defaultRevision=0', await pack(k, 'initial'))
  const items = keys.map((key, i) => ({ key, required: i !== 1 }))
  await api(path, { revision: 0, defaultRevision: 0, items })
  const req = stage === 'req',
    root = mes + (req ? '/requirement-runs' : '/stage-runs')
  const sessionId = randomUUID(),
    auth = { sessionId }
  await api(root, { ...open, ...auth }, 409)
  const run = await api(root, { ...open, ...auth, compositionProtocol: 1 })
  assert.deepEqual(
    run.composition.items.map((x) => x.key),
    keys,
  )
  const url = root + '/' + run.runId + '/'
  await api(url + 'progress', auth, 409)
  await api(url + (req ? 'requirement' : 'read'), auth)
  await api(url + 'loaded', { ...auth, source: 'vibe-run-' + randomUUID(), sha256: run.sha256 })
  const step = (pos, op, body = {}, code = 200) =>
    api(url + 'steps/' + pos + '/' + op, { ...auth, requestId: randomUUID(), attempt: 1, ...body }, code)
  await api(url + 'progress', { sessionId: randomUUID() }, 404)
  await api(url + 'prepare', auth, 409)
  await step(2, 'read', {}, 409)
  await step(1, 'decide', { use: false, reason: 'no' }, 409)
  await step(1, 'result', { summary: 'test', evidence: ['a'] }, 409)
  await api(
    mes + '/methods/' + keys[0] + '/upload?revision=1&defaultRevision=0',
    await pack(keys[0], 'replacement'),
  )
  const read = await step(1, 'read')
  assert.match(read.content, /initial/)
  await step(1, 'loaded', { sha256: '0'.repeat(64) }, 409)
  await step(1, 'loaded', { sha256: read.sha256 })
  await step(1, 'result', { summary: 'test', evidence: [] }, 400)
  const result = { summary: '核对状态', evidence: ['需求.状态'], requestId: randomUUID() }
  const saved = await step(1, 'result', result)
  assert.equal(saved.next, 2)
  assert.deepEqual(await step(1, 'result', result), saved)
  await step(1, 'result', { ...result, summary: 'changed' }, 409)
  await step(2, 'read', {}, 409)
  const use = !req
  const decision = await step(2, 'decide', { use, reason: '按场景判断' })
  assert.equal(decision.steps[1].status, use ? 'selected' : 'omitted')
  if (use) {
    const data = await step(2, 'read')
    await step(2, 'loaded', { sha256: data.sha256 })
    await step(2, 'result', { summary: '复核权限', evidence: ['验收.权限'] })
  }
  const fail = await step(3, 'fail', { reason: '缺少依据' })
  assert.equal(fail.steps[2].confirmation, undefined)
  const history = mes + '/method-runs'
  const token = async () =>
    (await api(history)).items.find((i) => i.runId === run.runId).steps[2].confirmation
  const confirm = await token()
  assert.ok(confirm)
  await step(3, 'retry')
  await step(3, 'read', {}, 409)
  await step(3, 'fail', { attempt: 2, reason: '依然缺少依据' })
  const skip = history + '/' + run.runId + '/skip'
  const payload = { confirmation: confirm, attempt: 2, position: 3, reason: '人工补齐' }
  await api(skip, payload, 409)
  payload.confirmation = await token()
  if (client) await (await client('admin'))(skip, payload, 409)
  await api(skip, payload)
  await api(skip, payload, 409)
  const progress = await api(url + 'progress', auth)
  assert.equal(progress.ready, true)
  assert.equal(progress.steps[2].status, 'skipped')
  await api(path + '/inherit', { revision: 1, defaultRevision: 0 })
  await api(url + 'stop', auth)
  await api(url + 'progress', auth, 409)
  console.log(
    'PASS',
    stage,
    'pinned versions, optional choice, order, evidence, replay, retry, manual confirmation and stop',
  )
}
