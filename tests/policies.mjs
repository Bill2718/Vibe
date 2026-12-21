import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function policyTests({ api, member, mes, wms, db }) {
  // Rehearse the migration on an isolated table, including submitted and already stopped runs.
  const conn = await db.connect()
  try {
    await conn.query('BEGIN')
    await conn.query(`CREATE TEMP TABLE stage_runs(
      id int, stage text, stopped timestamptz, result int, expires timestamptz DEFAULT now()+interval '1 hour'
    ) ON COMMIT DROP`)
    await conn.query(`INSERT INTO stage_runs(id,stage,stopped,result) VALUES
      (1,'dev',NULL,NULL),(2,'devDesign',NULL,NULL),(3,'design',NULL,NULL),(4,'test',NULL,NULL),
      (5,'dev',NULL,45),(6,'devDesign','2020-01-01Z',NULL),(7,'dev',NULL,NULL)`)
    await conn.query("UPDATE stage_runs SET expires=now()-interval '1 hour' WHERE id=7")
    const migration = readFileSync(new URL('../server/migrations/031-dsh-model-ownership.sql', import.meta.url), 'utf8')
    assert.equal((await conn.query(migration)).rowCount, 2)
    assert.equal((await conn.query(migration)).rowCount, 0)
    const { rows } = await conn.query('SELECT * FROM stage_runs ORDER BY id')
    assert.deepEqual(rows.filter(x => x.stopped).map(x => x.id), [1, 2, 6])
    assert.equal(rows[4].result, 45)
    assert.equal(rows[5].stopped.toISOString(), '2020-01-01T00:00:00.000Z')
    console.log('PASS 031 stops only active development runs and preserves submitted, stopped and expired records')
  } finally {
    await conn.query('ROLLBACK')
    conn.release()
  }
  const root = mes + '/policies'
  const all = await member(root)
  assert.deepEqual(
    all.map((p) => p.stage),
    ['req', 'design', 'devDesign', 'dev', 'test', 'qa'],
  )
  assert(all.every((p) => p.revision === 0 && p.config.allowModel === true && !('hits' in p.config) && !p.custom))
  const qa = root + '/qa'
  const { config } = await api(qa)
  const change = { revision: 0, config: { ...config, opening: '先核对工单号' } }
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
  await api(dd, { revision: 0, config: { ...base, allowModel: false } })
  // Existing rows may include retired controls. Only business settings survive projection.
  const source = await db.query("SELECT sid,actor FROM ai_policies WHERE stage='devDesign' LIMIT 1")
  const { sid, actor } = source.rows[0]
  await db.query('INSERT INTO ai_policies(sid,stage,revision,config,actor) VALUES($1,$2,$3,$4,$5)',
    [sid, 'devDesign', 2, { allowModel:false, hits:1, chars:50, model:'deepseek-flash', generateTokens:1024, reviewTokens:1024, revisions:0 }, actor])
  const legacy = await api(dd)
  assert.deepEqual(legacy.config, { allowModel:false })
  assert.deepEqual(legacy.history[0].config, legacy.config)
  assert.equal(legacy.models, undefined)
  const task = { sessionId: randomUUID(), skill: 'vibe-requirement', action: 'new', record: null, base: 0 }
  const run = await api(mes + '/requirement-runs', task)
  const read = () => mes + '/requirement-runs/' + run.runId + '/requirement'
  await api(root + '/test', { revision: 0, config: { ...all[4].config, allowModel: false } })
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
