import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function policyTests({ api, member, mes, wms, db }) {
  const root = mes + '/policies'
  const all = await member(root)
  assert.deepEqual(
    all.map((p) => p.stage),
    ['req', 'design', 'devDesign', 'dev', 'test', 'qa'],
  )
  assert(all.every((p) => p.revision === 0 && p.config.hits === 5 && !p.custom))
  const qa = root + '/qa'
  const { config } = await api(qa)
  const change = { revision: 0, config: { ...config, opening: '先核对工单号', hits: 2 } }
  await member(qa, change, 403)
  for (const invalid of [
    { chars: 601 },
    { hits: 0 },
    { opening: '{{origin}}' },
    { guidance: 'password = invalidvalue' },
    { url: 'http://invalid' },
  ])
    await api(qa, { ...change, config: { ...config, ...invalid } }, 400)
  await api(wms + '/manage/enabled', { enabled:false })
  await api(wms + '/policies/qa', change, 409)
  await api(wms + '/manage/enabled', { enabled:true })
  const race = await Promise.allSettled([api(qa, change), api(qa, change)])
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  assert.match(race.find(x=>x.status === 'rejected').reason.message, /配置已变化/)
  await api(qa, change, 409)
  assert.deepEqual((await member(qa)).config, change.config)
  assert.equal((await member(qa)).history, undefined)
  assert.equal((await api(wms + '/policies/qa')).revision, 0)
  await api(qa, { revision: 1, config: null })
  const reset = await api(qa)
  assert.equal(reset.history.length, 2)
  assert.equal(reset.custom, false)
  assert.deepEqual(reset.config, config)
  const dd = root + '/devDesign'
  const base = (await api(dd)).config
  for (const invalid of [
    { model: 'unknown' },
    { generateTokens: 0 },
    { reviewTokens: 6001 },
    { revisions: 3 },
    { provider: 'other' },
  ])
    await api(dd, { revision: 0, config: { ...base, ...invalid } }, 400)
  await api(dd, { revision: 0, config: { ...base, revisions: 0 } })
  const task = { sessionId: randomUUID(), skill: 'vibe-requirement', action: 'new', record: null, base: 0 }
  const run = await api(mes + '/requirement-runs', task)
  const read = () => mes + '/requirement-runs/' + run.runId + '/requirement'
  await api(root + '/test', { revision: 0, config: { ...all[4].config, hits: 3 } })
  await api(read(), { sessionId: task.sessionId })
  const result = await api(root + '/req', { revision: 0, config: { ...all[0].config, allowModel: false } })
  assert.equal(result.stopped, 1)
  await api(read(), { sessionId: task.sessionId }, 409)
  const { rows } = await db.query("SELECT detail FROM management_audit WHERE action='skill.policy'")
  assert.equal(rows.length, 5)
  assert(!JSON.stringify(rows).includes('工单号'))
  assert.equal((await api(mes + '/board/records/1')).skillSource.policy.revision, 0)
  console.log(
    'PASS policy roles, concurrent publish, history, baseline, schema, stop isolation, audit and provenance',
  )
}
