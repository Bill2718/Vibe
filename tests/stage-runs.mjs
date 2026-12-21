import { combination } from './composition-runs.mjs'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
export async function stageTests({ api, member, mes, wms, db }) {
  const root = mes + '/stage-runs',
    manage = mes + '/skills/stages'
  const list = async () => (await api(mes + '/skills')).items.slice(1)
  const {
    rows: [req],
  } = await db.query("select * from records where kind='req'")
  const open = { sessionId: randomUUID(), stage: 'design', num: req.num, parent: req.id, base: 0 }
  await api(root, open, 409)
  for (const item of await list()) {
    const change = { stage: item.stage, revision: 0, enabled: true, version: item.version }
    await member(manage, change, 403)
    await api(manage, { ...change, version: -1 }, 400)
    await api(manage, change)
    await api(manage, change, 409)
  }
  assert((await list()).every((i) => i.runtimeEnabled))
  const me = (await api('me')).systems.find((s) => s.id === req.sid)
  assert.deepEqual(Object.keys(me.skillStages).sort(), ['design', 'dev', 'devDesign', 'test'])
  await api(root, { ...open, stage: 'dev' }, 409)
  await api(root, { ...open, base: 1 }, 409)
  await combination({api,mes,open,stage:'design'})
  const run = await api(root, open)
  const url = root + '/' + run.runId + '/'
  const preview = await api(mes + '/skills/versions/' + run.version + '/preview?action=runtime')
  assert.equal(preview.sha256, run.sha256)
  const auth = { sessionId: open.sessionId }
  await api(url + 'read', { sessionId: randomUUID() }, 404)
  await api(wms + '/stage-runs/' + run.runId + '/read', auth, 404)
  await api(url + 'check', auth, 409)
  const read = await api(url + 'read', auth)
  assert.equal(createHash('sha256').update(read.content).digest('hex'), run.sha256)
  assert.match(read.content, /references\/verify.md/)
  const ack = { ...auth, source: 'vibe-run-' + randomUUID(), sha256: run.sha256 }
  await api(url + 'loaded', { ...ack, sha256: '0'.repeat(64) }, 409)
  await api(url + 'loaded', ack)
  await api(url + 'check', auth)
  const draft = await api(mes + '/skills/drafts', { version: Number(run.version) })
  await api(mes + '/skills/drafts/' + draft.id + '/edit', {
    revision: 1,
    changes: { 'references/verify.md': 'MES-验证专属规则' },
  })
  const { version } = await api(mes + '/skills/drafts/' + draft.id + '/publish', { revision: 2 })
  await api(mes + '/skills/select', {
    changes: [{ stage: 'design', version, revision: (await list())[0].revision }],
  })
  assert.equal((await api(url + 'read', auth)).content, read.content)
  const next = await api(root, { ...open, sessionId: randomUUID() })
  assert.equal(next.version, String(version))
  assert.match(
    (await api(root + '/' + next.runId + '/read', { sessionId: next.sessionId })).content,
    /MES-验证专属规则/,
  )
  await api(root + '/' + next.runId + '/stop', {})
  await api(root + '/' + next.runId + '/read', { sessionId: next.sessionId }, 409)
  await api(manage, { stage: 'design', revision: 1, enabled: false })
  await api(url + 'check', auth, 409)
  assert((await list()).slice(1).every((i) => i.runtimeEnabled))
  console.log('PASS four switches, roles, lineage, scoped readback, pin, custom selection, stop and pause')
}
