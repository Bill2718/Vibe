import { combination } from './composition-runs.mjs'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { makeDraft } from '../plugin/session.mjs'
export async function formalTests({ api, member, client, db, mes, wms, uid }) {
  const root = mes + '/requirement-runs',
    manage = mes + '/skills/runtime'
  const selected = async () => (await api(mes + '/skills')).items[0]
  const item = await selected()
  assert.equal(item.runtimeEnabled, false)
  const open = (record = null, base = 0) => ({
    skill: 'vibe-requirement',
    action: record ? 'edit' : 'new',
    sessionId: 'session-' + randomUUID(),
    record,
    base,
  })
  await api(root, open(), 409)
  const enable = { enabled: true, revision: 0, version: item.version }
  await api(manage, enable)
  await api(manage, enable, 409)
  assert.equal((await selected()).runtimeEnabled, true)
  const who = await api('me')
  assert.equal(who.systems.find((x) => mes === 'systems/' + x.id).requirementSkillProtocol, 2)
  assert.equal(who.systems.find((x) => wms === 'systems/' + x.id).requirementSkillProtocol, undefined)
  await combination({api,mes,open:open(),stage:'req',client})
  const task = open(),
    run = await api(root, task)
  const url = root + '/' + run.runId,
    auth = { sessionId: run.sessionId }
  const other = await client('admin')
  await other(url + '/requirement', auth, 404)
  await api(wms + '/requirement-runs/' + run.runId + '/requirement', auth, 404)
  await api(url + '/check', auth, 409)
  const file = await api(url + '/requirement', auth)
  assert.equal(createHash('sha256').update(file.content).digest('hex'), run.sha256)
  const ack = { ...auth, source: 'vibe-run-' + randomUUID(), sha256: run.sha256 }
  await api(url + '/loaded', { ...ack, sha256: '0'.repeat(64) }, 409)
  await api(url + '/loaded', ack)
  const selectedBefore = await selected()
  await api(mes + '/skills/select', {
    changes: [
      {
        stage: 'req',
        version: null,
        revision: selectedBefore.revision,
        defaultRevision: selectedBefore.defaultRevision,
      },
    ],
  })
  assert.equal((await api(url + '/requirement', auth)).content, file.content)
  const newer = await api(root, open())
  assert.notEqual(newer.version, run.version)
  const content = makeDraft(null, {
    action: 'draft',
    title: '工单齐套',
    background: '背景',
    goal: '目标',
    detail: '核对清单',
    cases: [{ scene: '齐套', expected: '显示完成' }],
  })
  const request = { kind: 'req', content, base: 0, requestId: randomUUID() }
  const prep = await api(url + '/prepare', { ...auth, request })
  const input = { ...request, managed: { ...auth, revision: prep.revision, runId: run.runId } }
  await api(mes + '/records', input, 400)
  await api(url + '/submit', { ...input, content: { ...content, title: '被改写' } }, 409)
  await api(url + '/invalidate', auth)
  await api(url + '/submit', input, 409)
  request.requestId = randomUUID()
  const next = await api(url + '/prepare', { ...auth, request })
  const final = { ...request, managed: { ...input.managed, revision: next.revision } }
  const [a, b] = await Promise.all([api(url + '/submit', final), api(url + '/submit', final)])
  assert.deepEqual(a, b)
  assert.equal(a.version, 1)
  await api(url + '/submit', { ...final, content: { ...content, title: '不同正文' } }, 409)
  await other(url + '/submit', final, 404)
  const detail = await api(mes + '/board/records/' + a.id)
  assert.equal(detail.skillSource.runId, run.runId)
  assert.equal(detail.skillSource.sha256, run.sha256)
  assert(!JSON.stringify(detail).includes(run.sessionId))
  await api(mes + '/manage/member', { uid, roles: ['req'] })
  await member(root, open(a.id, 1), 403)
  await member(manage, { enabled: false, revision: 1 }, 403)
  const edited = await api(root, open(a.id, 1))
  assert.match(
    (await api(root + '/' + edited.runId + '/requirement', { sessionId: edited.sessionId })).content,
    /prompts\/revision.md/,
  )
  await api(root + '/' + edited.runId + '/stop', {})
  await api(root + '/' + edited.runId + '/requirement', { sessionId: edited.sessionId }, 409)
  await api(manage, { enabled: false, revision: 1 })
  assert.ok((await api(root)).find(r=>r.id===newer.runId).stopped)
  await api(manage, { enabled: true, revision: 2, version: (await selected()).version })
  await api(root + '/' + newer.runId + '/requirement', { sessionId: newer.sessionId }, 409)
  assert.equal((await db.query('select count(*)::int n from records')).rows[0].n, 1)
  console.log(
    'PASS formal opt-in, scope, version pin, preview invalidation, concurrent submit, trace, stop and pause',
  )
}
