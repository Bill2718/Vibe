import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { client, password } from '../scripts/local-client.mjs'
const root = client(),
  staff = client()
await root('login', { username: 'admin', password })
const pwd = randomUUID(),
  who = 'time' + pwd.slice(0, 6)
const { id: person } = await root('users', { username: who, password: pwd, name: '周宁' })
await staff('login', { username: who, password: pwd })
const code = 'T' + pwd.slice(0, 6)
const sys = await root('systems', {
  code,
  name: '排期验证',
  description: '独立时间测试',
  timing: { base: 0, ps: '2024-02-29', pe: '2024-03-01' },
})
const base = 'systems/' + sys.id + '/',
  path = base + 'schedule',
  records = base + 'records'
const post = (data, status = 200) => root(path, data, status)
const roles = ['admin', 'req', 'design', 'dev', 'test']
const member = (uid, roles) => root(base + 'manage/member', { uid, roles })
assert.deepEqual((await root('me')).systems.find((s) => s.id === sys.id).roles, roles)
await staff(path, undefined, 403)
await member(person, ['design', 'req'])
const initial = (await root(path)).times[0]
assert.equal(initial.ps, '2024-02-29')
const ref = (t) => ({ id: t.id, base: t.revision })
const save = (t) => ({ ...ref(t), kind: t.kind, num: t.num ?? undefined })
await staff(path, { ...save(initial), started: '2025-02-01' }, 403)
await post({ ...save(initial), started: '2024-03-01', finished: '2024-03-01' })
const research = await post({
  kind: 'req',
  title: '工单进度跟踪',
  base: 0,
  ps: '2024-12-31',
  pe: '2025-01-03',
})
assert.deepEqual(await root(records), [])
const content = { title: '工单进度跟踪', detail: '调研纪要', background: '', goal: '', cases: [], notes: '' }
const first = { kind: 'req', base: 0, content, timing: { ...ref(research), finished: '2025-01-02' } }
await staff(records, first, 403)
const r1 = await root(records, first)
await root(records, first, 409)
assert.equal(r1.num, 1)
const req = (await root(path)).times.find((t) => t.kind === 'req')
assert.equal(req.num, 1)
await staff(path, { ...save(req), action: 'correct', finished: '2025-01-01', reason: '修改' }, 403)
await post({ ...save(req), pe: '2025-01-02', reason: '更正' }, 409)
await post({ ...save(req), action: 'correct', pe: '2025-01-02' }, 400)
const fixed = await post({ ...save(req), action: 'correct', pe: '2025-01-02', reason: '纠正录入' })
assert.equal(fixed.initial_end, '2025-01-03')
assert.equal((await root(records))[0].timing.pe, '2025-01-03')
const next = await post({ ...save(fixed), action: 'next', ps: '2025-01-04', pe: '2025-01-05' })
assert.equal(next.finished, null)
assert.equal(next.round, 2)
await post({ ...save(next), action: 'next' }, 409)
await root(records, {
  kind: 'req',
  num: 1,
  base: 1,
  content,
  timing: { ...ref(next), started: '2025-01-04' },
})
await post({ ...save(next), action: 'cancel', reason: '不可撤销' }, 409)
const d = { kind: 'design', base: 0, num: 1, ps: '2025-01-02', pe: '2025-01-05', owner: person }
await post({ ...d, ps: '2025-02-29' }, 400)
await post({ ...d, ps: null }, 400)
await post({ ...d, ps: '2025-01-06' }, 400)
await post({ ...d, started: '2099-01-01' }, 400)
await post({ ...d, owner: 1, finished: '2099-01-01' }, 400)
const design = await post(d)
const start = await post({ ...save(design), started: '2025-01-03' })
assert.equal(start.owner, person)
const assigned = await post({ kind: 'dev', num: 1, base: 0, owner: 1 })
await member(person, ['admin', 'dev', 'design', 'req'])
await staff(path, { ...save(assigned), started: '2025-01-03' }, 403)
await member(person, ['design', 'req'])
await post({ ...save(start), pe: '2025-01-08' }, 400)
const move = async (pe) => {
  try {
    await post({ ...save(start), pe, reason: '联调' })
    return 200
  } catch (e) {
    assert.match(e.message, /排期已被更新/)
    return 409
  }
}
assert.deepEqual((await Promise.all([move('2025-01-07'), move('2025-01-08')])).sort(), [200, 409])
const history = await root(path + '/history?id=' + design.id)
assert.equal(history.length, 3)
assert.equal(history[0].snapshot.initial_end, d.pe)
const sd = {
  kind: 'design',
  num: 1,
  base: 0,
  parent: r1.id,
  content: { business: '接入看板', technical: '', ui: '', tasks: '', verify: '' },
}
await root(records, { ...sd, timing: { ...ref(start), finished: '2025-01-06' } }, 409)
assert.equal((await root(records)).length, 2)
await staff(records, { ...sd, timing: { ...ref(history[0].snapshot), finished: '2025-01-06' } })
const test = { kind: 'test', num: 1, base: 0, ps: '2026-12-31', pe: '2027-01-01' }
await post({ ...test, owner: person }, 400)
const plan = await post(test)
await post({ ...save(plan), action: 'cancel' }, 400)
const canceled = await post({ ...save(plan), action: 'cancel', reason: '取消误排' })
assert.equal(canceled.canceled, true)
const second = await root('systems', { code: code + 'X', name: '隔离系统', description: '' })
const other = 'systems/' + second.id + '/schedule'
assert.deepEqual(await root(other + '/history?id=' + design.id), [])
await root(other, save(design), 409)
const pending = await staff(path, { kind: 'req', title: '代办调研', base: 0, ps: d.ps, pe: d.pe })
const delegated = await root(records, { ...first, timing: ref(pending) })
const submitted = (await root(records)).find((r) => r.id === delegated.id)
assert.equal(submitted.uid, 1)
assert.equal(submitted.maintainer, person)
assert.equal(submitted.timing.owner, person)
const basis = (await root(records)).find((r) => r.kind === 'design')
const detail = {
  kind: 'devDesign', num: 1, base: 0, parent: basis.id,
  content: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '接口约定' }] }] } },
}
await staff(records, detail, 403)
await member(person, ['dev'])
await staff(records, { ...detail, num: delegated.num }, 400)
await staff(records, { ...detail, timing: { base: 0, ps: d.ps, pe: d.pe } }, 409)
const savedDetail = await staff(records, { ...detail, timing: { ...ref(assigned), ps: d.ps, pe: d.pe } })
assert.equal((await root(path)).records.find((r) => r.id === savedDetail.id).slot, assigned.id)
assert.equal((await root(path)).times.filter((t) => t.kind === 'dev' && t.num === 1).length, 1)
console.log('PASS developer without Git binding can submit design, design-only role and wrong requirement rejected')
await member(person, [])
await staff(path, undefined, 403)
await staff(path, save(plan), 403)
assert.equal((await root(path)).records.find((r) => r.kind === 'design').slot, design.id)
assert.ok(!(await root(path)).records.some((r) => r.content))
console.log(
  'PASS initialization, research binding & rollback, stage roles, corrections, date validation, revisions, concurrency, isolation and audit snapshots',
)
