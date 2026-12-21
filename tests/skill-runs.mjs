import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

export async function trialTests({ api, member, client, db, mes, wms, uid }) {
  const skills = mes + '/skills',
    m = mes + '/skill-runs',
    w = wms + '/skill-runs'
  const version = (await api(skills)).items[0].version
  const draft = (await api(skills + '/drafts', { version })).id
  const path = skills + '/drafts/' + draft
  const file = 'references/interview.md'
  const change = async (revision, text) => api(path + '/edit', { revision, changes: { [file]: text } })
  await change(1, 'MES-独有-1')
  const preview = await api(path + '/preview?action=new')
  assert.equal(preview.revision, 2)
  assert.match(preview.content, /MES-独有-1/)
  assert(!preview.content.includes('prompts/revision.md'))
  assert(!preview.content.includes('examples/'))
  assert.equal(preview.sha256, createHash('sha256').update(preview.content).digest('hex'))
  assert.equal((await api(m)).length, 0)
  await api(path + '/preview?action=execute', undefined, 400)
  for (const item of (await api(skills)).items) {
    const preview = await api(skills + '/versions/' + item.version + '/preview')
    assert.ok(preview.files.length >= 3)
  }
  const trial = { draft, revision: 2, sha256: preview.sha256 }
  const target = (trial) => ({
    skill: 'vibe-requirement',
    action: 'new',
    record: null,
    base: 0,
    trial,
    sessionId: 'session-' + randomUUID(),
  })
  await member(m, target(trial), 403)
  await api(m, { ...target(trial), action: 'edit' }, 400)
  await api(m, target({ ...trial, sha256: 'a'.repeat(64) }), 409)
  await api(w, target(trial), 404)
  const request = target(trial)
  const a = await api(m, request)
  await api(m, request, 409)
  const url = m + '/' + a.runId
  const auth = { sessionId: a.sessionId }
  const loaded = { ...auth, source: 'vibe-run-' + randomUUID(), sha256: a.sha256 }
  await api(url + '/loaded', loaded, 409)
  await api(url + '/requirement', { sessionId: target(trial).sessionId }, 404)
  await api(w + '/' + a.runId + '/requirement', auth, 404)
  await (
    await client('admin')
  )(url + '/requirement', auth, 404)
  await change(2, 'MES-独有-2')
  await api(m, target(trial), 409)
  const next = await api(path + '/preview?action=new')
  const b = await api(m, target({ draft, revision: 3, sha256: next.sha256 }))
  const base = (await api(wms + '/skills')).items[0].version
  const standard = await api(wms + '/skills/versions/' + base + '/preview?action=new')
  assert(!standard.content.includes('MES-独有'))
  const defaults = { version: base, sha256: standard.sha256 }
  const c = await api(w, target(defaults)),
    d = await api(w, target(defaults))
  const original = (await api('skills')).versions.find((v) => v.stage === 'req' && v.id !== base)
  await api('skills/select', { changes: [{ stage: 'req', version: original.id, revision: 2 }] })
  await api(w, target(defaults), 409)
  assert.equal((await api(wms + '/skills')).items[0].version, original.id)
  const read = async (root, run, expected) => {
    const result = await api(root + '/' + run.runId + '/requirement', { sessionId: run.sessionId })
    assert.equal(result.content, expected.content)
    assert.equal(result.version, run.version)
    assert.equal(result.runId, run.runId)
  }
  for (let i = 0; i < 20; i++) {
    await Promise.all([read(m, a, preview), read(w, c, standard)])
    await Promise.all([read(m, a, preview), read(m, b, next), read(w, c, standard), read(w, d, standard)])
  }
  await api(url + '/loaded', { ...loaded, sha256: 'b'.repeat(64) }, 409)
  await api(url + '/loaded', loaded)
  const list = await api(m)
  assert.equal(list.find((r) => r.runId === a.runId).source, loaded.source)
  assert(!JSON.stringify(list).includes('MES-独有'))
  assert(!JSON.stringify(list).includes('session-'))
  await api(url + '/stop', {})
  await api(url + '/stop', {})
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM management_audit WHERE action='skill.stop'")).rows[0].n,
    1,
  )
  await api(url + '/requirement', auth, 409)
  await api(url + '/loaded', loaded, 409)
  await db.query("UPDATE skill_runs SET expires=now()-interval '1 second' WHERE id=$1", [b.runId])
  await api(m + '/' + b.runId + '/requirement', { sessionId: b.sessionId }, 409)
  const { cleanTrials } = await import('../server/skill-runs.ts')
  await cleanTrials()
  assert.equal((await db.query('SELECT count(*)::int n FROM skill_runs WHERE content IS NULL')).rows[0].n, 2)
  await change(3, 'a'.repeat(65536))
  const large = await api(path + '/preview?action=new')
  assert.equal(large.trialSizeOk, false)
  await api(m, target({ draft, revision: 4, sha256: large.sha256 }), 400)
  await change(4, 'MES-独有-2')
  await api(mes + '/manage/member', { uid, roles: ['admin', 'req'] })
  const r = await member(m, target({ draft, revision: 5, sha256: next.sha256 }))
  await api(mes + '/manage/member', { uid, roles: ['req'] })
  await member(m + '/' + r.runId + '/requirement', { sessionId: r.sessionId }, 403)
  await member(m, undefined, 403)
  await api(mes + '/manage/member', { uid, roles: ['admin'] })
  assert.equal((await db.query('SELECT count(*)::int n FROM records')).rows[0].n, 0)
  console.log(
    'PASS all stage previews, 120 concurrent reads, pinned revisions, scope, role, expiry, stop and receipt',
  )
}
