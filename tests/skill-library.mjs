import { formalTests } from './requirement-runs.mjs'
import { trialTests } from './skill-runs.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { db } from '../server/core.ts'
import { seedSkills } from '../server/skills.ts'
import { unpack, archive } from '../server/skill-pack.ts'

const name = process.env.PGDATABASE
assert.match(name, /^vibe_skills_[0-9a-f]{20}$/)
assert.equal((await db.query('select current_database() as db')).rows[0].db, name)
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
socket.close()
const origin = 'http://127.0.0.1:' + port
const password = process.env.VIBE_ADMIN_PASSWORD
const server = spawn(process.execPath, ['server/main.ts'], {
  env: { ...process.env, VIBE_COMPOSITIONS:"1", VIBE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const exited = once(server, 'exit')
async function client(username) {
  let cookie = ''
  async function call(path, body, status = 200) {
    const binary = Buffer.isBuffer(body)
    const response = await fetch(origin + '/vibe/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        cookie,
        origin,
        'x-vibe': '1',
        'content-type': binary ? 'application/octet-stream' : 'application/json',
      },
      body: binary ? body : JSON.stringify(body),
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
    const data = response.headers.get('content-type')?.includes('application/zip')
      ? Buffer.from(await response.arrayBuffer())
      : await response.json()
    assert.equal(response.status, status, path + ' ' + (data.error || ''))
    return data
  }
  await call('login', { username, password })
  return call
}
try {
  await Promise.race([
    once(server.stdout, 'data'),
    exited.then(() => {
      throw Error('server exited')
    }),
  ])
  const api = await client('admin')
  const system = (code) => api('systems', { code, name: code, description: '试点' })
  const mes = 'systems/' + (await system('MES')).id
  const wms = 'systems/' + (await system('WMS')).id
  const m = mes + '/skills'
  const w = wms + '/skills'
  const initial = await api('skills')
  assert.equal(initial.items.length, 5)
  assert.equal(initial.versions.length, 5)
  const base = initial.items[0].version
  const zip = await api('skills/export')
  const packs = await unpack(zip)
  assert.equal(packs.length, 5)
  assert.equal((await api(m + '/import', zip)).drafts.length, 5)
  const single = await api('skills/versions/' + base + '/export')
  const [pack] = await unpack(single, 'req')
  const {
    drafts: [draft],
  } = await api(m + '/import/req', single)
  const path = m + '/drafts/' + draft.id
  assert.deepEqual((await api(path)).changed, [])
  assert.equal((await unpack(await api(path + '/export'), 'req'))[0].digest, pack.digest)
  await api(m + '/import/design', single, 400)
  await api(m + '/import/req', Buffer.from('bad'), 400)
  const broken = packs.map((p) => ({ ...p, files: { ...p.files } }))
  delete broken.at(-1).files['SKILL.md']
  await api(m + '/import', await archive(broken), 400)
  assert.equal((await api(m)).drafts.length, 6)
  console.log('PASS 5 seeds, collection and single ZIP, round trip, invalid multi-import rollback')
  const file = 'references/interview.md'
  const changes = { [file]: '请先确认按订单还是工单判断齐套。' }
  const edit = await api(path + '/edit', { revision: 1, changes })
  assert.equal(edit.revision, 2)
  assert.deepEqual((await api(path)).changed, [file])
  await api(path + '/edit', { revision: 1, changes }, 409)
  await api(path + '/edit', { revision: 2, changes: { [file]: null } }, 400)
  const { version } = await api(path + '/publish', { revision: 2 })
  await api(path + '/publish', { revision: 2 }, 409)
  await api(path + '/edit', { revision: 2, changes }, 409)
  await assert.rejects(db.query("UPDATE skill_versions SET digest='changed' WHERE id=$1", [version]), /immutable/)
  const selected = async (scope) => (await api(scope)).items[0]
  assert.equal((await selected(m)).version, base)
  const change = { stage: 'req', revision: 0, version }
  await api(m + '/select', { changes: [change, { stage: 'design', revision: 0, version }] }, 400)
  assert.equal((await selected(m)).revision, 0)
  const results = await Promise.allSettled([1, 2].map(() => api(m + '/select', { changes: [change] })))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.actual, 409)
  assert.equal((await selected(m)).version, version)
  assert.equal((await selected(w)).version, base)
  await api(w + '/versions/' + version, undefined, 404)
  await api(w + '/select', { changes: [change] }, 404)
  console.log(
    'PASS immutable publish, exact diff, stale writes, atomic switch, same-revision race, system boundary',
  )
  const { id: uid } = await api('users', { username: 'staff', name: '工程师', password })
  await api(mes + '/manage/member', { uid, roles: ['req'] })
  const member = await client('staff')
  assert.equal((await member(m)).admin, false)
  await member(m + '/versions/' + version + '/export')
  await member(path, undefined, 403)
  await member(m + '/import/req', single, 403)
  const uploadScope = 'systems/' + (await system('SINGLE')).id + '/skills'
  const upload = '/upload/req?revision=0&defaultRevision=1'
  await member(m + upload, single, 403)
  await api(uploadScope + upload, zip, 400)
  await api(uploadScope + upload, Buffer.from('bad'), 400)
  await api(uploadScope + upload.replace('/req?', '/design?'), single, 400)
  assert.equal((await api(uploadScope)).items[0].custom, false)
  const saved = await api(uploadScope + upload, single)
  await api(uploadScope + upload, single, 409)
  assert.equal((await api(uploadScope)).items[0].version, saved.version)
  assert.equal((await api(uploadScope)).drafts.length, 0)
  console.log('PASS single upload rejects bundles, wrong stage, damaged files, stale edits and unauthorized writes')
  await member(w, undefined, 403)
  await api(mes + '/manage/member', { uid, roles: ['admin'] })
  await member('skills/drafts', { version: base }, 403)
  const same = await member(m + '/drafts', { version })
  assert.equal((await member(m + '/drafts/' + same.id + '/publish', { revision: 1 })).version, version)
  const platform = await api('skills/drafts', { version: base })
  const p = 'skills/drafts/' + platform.id
  await api(p + '/edit', { revision: 1, changes: { [file]: '新默认规则' } })
  const next = (await api(p + '/publish', { revision: 2 })).version
  await api('skills/select', { changes: [{ stage: 'req', version: next, revision: 1 }] })
  assert.equal((await selected(w)).version, next)
  assert.equal((await selected(m)).version, version)
  await member(m + '/select', { changes: [{ stage: 'req', version: null, revision: 1, defaultRevision: 1 }] }, 409)
  assert.equal((await selected(m)).version, version)
  await member(m + '/select', { changes: [{ stage: 'req', version: null, revision: 1, defaultRevision: 2 }] })
  assert.equal((await selected(m)).version, next)
  await member(m + '/select', { changes: [{ stage: 'req', version, revision: 2 }] })
  assert.equal((await selected(m)).version, version)
  assert.equal((await api(m)).history.length, 3)
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM management_audit WHERE action='skill.select'")).rows[0].n,
    5, // Four explicit selections and one direct upload.
  )
  console.log('PASS member, admin, root permissions, deduplication, default update, restore, rollback and audit')
  const bare = await archive([{ stage: 'req', files: { 'SKILL.md': pack.files['SKILL.md'] } }])
  const incomplete = (await api(m + '/import/req', bare)).drafts[0]
  assert.equal(incomplete.issues.length, 1)
  await api(m + '/drafts/' + incomplete.id + '/publish', { revision: 1 }, 400)
  assert.equal((await selected(m)).version, version)
  for (const item of initial.items) {
    const exported = await api('skills/versions/' + item.version + '/export')
    const imported = await api(w + '/import/' + item.stage, exported)
    assert.equal(imported.drafts[0].digest, packs.find((p) => p.stage === item.stage).digest)
  }
  console.log('PASS incomplete draft cannot publish, all five stage imports and exports via HTTP')
  await api(mes + '/manage/enabled', { enabled: false })
  await member(m, undefined, 403)
  await member(m + '/import/req', single, 403)
  await api(mes + '/manage/enabled', { enabled: true })
  assert.equal((await selected(m)).version, version)
  console.log('PASS disabled system cannot read or import, re-enable preserves selection')
  await trialTests({ api, member, client, db, mes, wms, uid })
  await formalTests({api,member,client,db,mes,wms,uid})
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    await seedSkills(c, false)
    assert.equal((await c.query('SELECT count(*)::int n FROM skill_versions')).rows[0].n, 8)
    await c.query('TRUNCATE composition_events,composition_steps,composition_runs,stage_runs,requirement_runs,skill_runs,skill_versions,skill_drafts,skill_selections')
    await seedSkills(c, false)
    assert.equal((await c.query('SELECT count(*)::int n FROM skill_versions')).rows[0].n, 5)
    assert.equal((await c.query('SELECT count(*)::int n FROM skill_selections')).rows[0].n, 0)
    console.log('PASS upgrade candidates only, idempotent re-seeding')
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
  const {stageTests}=await import('./stage-runs.mjs')
  await stageTests({api,member,mes,wms,db})
  const { policyTests } = await import('./policies.mjs')
  await policyTests({api,member,mes,wms,db})
  const {mcpTests}=await import('./mcp.mjs')
  await mcpTests({api,member,mes,wms,db,client})
  const {methodTests}=await import('./methods.mjs')
  await methodTests({api,db,member})
} finally {
  server.kill()
  await exited
  await db.end()
}
