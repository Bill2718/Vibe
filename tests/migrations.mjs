import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from '@playwright/test'
import { client, password } from '../scripts/local-client.mjs'
import { db } from '../server/core.ts'

const owner = client()
const successor = client()
const admin = client()
const suffix = randomUUID().slice(0, 8)
const ownerName = 'from_' + suffix
const successorName = 'to_' + suffix
const pass = randomUUID()

try {
  await admin('login', { username: 'admin', password })
  const { user } = await admin('me')
  const from = await admin('users', { username: ownerName, name: '原维护人', password: pass })
  const to = await admin('users', { username: successorName, name: '接替者', password: pass })
  const system = await admin('systems', { name: '移交测试', code: 'TR' + suffix, description: '交接验证' })
  const base = 'systems/' + system.id + '/'
  const manage = base + 'manage/'
  await admin(manage + 'member', { uid: from.id, roles: ['req'] })
  await admin(manage + 'member', { uid: to.id, roles: ['req'] })
  await owner('login', { username: ownerName, password: pass })
  await successor('login', { username: successorName, password: pass })
  const req = {
    kind: 'req',
    base: 0,
    content: {
      title: '同步设备维修时间',
      background: '',
      goal: '',
      detail: '关联维修时间',
      cases: [],
      notes: '',
    },
  }
  const { num } = await owner(base + 'records', req)
  const { today } = await owner(base + 'schedule')
  const slot = await owner(base + 'schedule', { kind: 'req', num, base: 0, ps: today, pe: today })
  await admin('users/' + from.id, { name: '原维护人', enabled: false })
  await successor(base + 'records', { ...req, num, base: 1 }, 403)
  await successor(manage + 'transfer', { from: from.id, to: to.id, reason: '离岗交接' }, 403)
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto('http://127.0.0.1:' + process.env.VIBE_PORT + '/vibe/')
    await page.getByLabel('账号').fill('admin')
    await page.getByLabel('密码').fill(password)
    await button('登录').click()
    await page.selectOption('#system', String(system.id))
    await button('系统管理').click()
    await button('成员与角色').click()
    await button('移交需求').click()
    await page.getByLabel('原维护人').selectOption(String(from.id))
    await page.getByLabel('接替者').selectOption(String(to.id))
    await page.getByLabel('移交原因').fill('离岗交接')
    const reply = page.waitForResponse((res) => res.url().endsWith('/manage/transfer'))
    await button('确认移交').click()
    const response = await reply
    assert.equal(response.status(), 200)
    assert.equal((await response.json()).transferred, 1)
  } finally {
    await browser.close()
  }
  assert.equal((await successor(base + 'records', { ...req, num, base: 1 })).version, 2)
  const detail = await admin(base + 'records')
  assert.equal(detail[0].uid, to.id)
  assert.equal(detail[0].proposer, from.id)
  assert.equal(detail[0].maintainer, to.id)
  assert.equal(detail[1].uid, from.id)
  const updated = (await successor(base + 'schedule')).times.find((t) => t.id === slot.id)
  assert.equal(updated.owner, to.id)
  assert.equal(updated.revision, slot.revision + 1)
  const finished = await successor(base + 'schedule', {
    kind: 'req',
    num,
    id: updated.id,
    base: updated.revision,
    started: today,
    finished: today,
  })
  const next = await successor(base + 'schedule', {
    kind: 'req',
    num,
    id: finished.id,
    base: finished.revision,
    action: 'next',
    ps: today,
    pe: today,
  })
  assert.equal(next.round, 2)
  assert.equal(next.owner, to.id)
  const history = (
    await db.query('SELECT action,snapshot FROM time_history WHERE slot=$1 ORDER BY revision', [slot.id])
  ).rows
  assert.equal(history[0].snapshot.owner, from.id)
  assert.equal(history[1].action, '需求移交')

  // A legacy system may have no membership for the super administrator.
  await db.query('DELETE FROM members WHERE sid=$1 AND uid=$2', [system.id, user.id])
  const roles = ['admin', 'req', 'design', 'dev', 'test']
  assert.deepEqual((await admin('me')).systems.find((s) => s.id === system.id).roles, roles)
  const settings = await admin(base + 'settings')
  assert.deepEqual(settings.users.find((u) => u.id === user.id).roles, roles)
  const schedule = await admin(base + 'schedule')
  assert.deepEqual(schedule.members.find((u) => u.id === user.id).roles, roles)
  await admin(manage + 'member', { uid: to.id, roles: ['req', 'admin'] })
  await successor(manage + 'member', { uid: user.id, roles: ['req'] }, 403)
  await successor(manage + 'member', { uid: user.id, roles: [] }, 403)
  await successor('systems', { code: 'NO', name: '禁止越权', description: '' }, 403)
  await successor(
    base + 'records',
    {
      kind: 'design',
      num,
      base: 0,
      parent: detail[0].id,
      content: { business: '无设计权限', technical: '', ui: '', tasks: '', verify: '' },
    },
    403,
  )
  await admin(base + 'records', {
    ...req,
    num,
    base: 2,
    timing: { id: next.id, base: next.revision, started: today },
  })
  const [revision] = await admin(base + 'records')
  assert.equal(revision.uid, user.id)
  assert.equal(revision.maintainer, to.id)
  assert.equal(revision.proposer, from.id)
  assert.equal(revision.timing.owner, to.id)
  assert.equal((await successor(base + 'records', { ...req, num, base: 3 })).version, 4)
  await admin(manage + 'transfer', { from: to.id, to: user.id, reason: '管理员接管' })
  await successor(base + 'records', { ...req, num, base: 4 }, 403)
  await admin('users/' + to.id, { name: '接替者', enabled: false })
  await admin(manage + 'enabled', { enabled: false })
  await admin(base + 'records', undefined, 403)
  await admin(manage + 'enabled', { enabled: true })
  console.log(
    'PASS super admin without membership, protected role, delegation, ownership, disabled system and local admin isolation',
  )
  const audit = (
    await db.query('SELECT action,detail FROM management_audit WHERE sid=$1 ORDER BY id', [system.id])
  ).rows
  assert.ok(audit.some((event) => event.action === 'requirements.transfer' && event.detail.nums[0] === num))
  await assert.rejects(
    db.query("INSERT INTO records(sid,num,kind,version,uid,content) VALUES($1,99999,'req',1,$2,'{}')", [
      system.id,
      to.id,
    ]),
    { code: '23503' },
  )
  assert.ok(
    (await db.query('SELECT name FROM schema_migrations WHERE name=$1', ['002-requirement-identity.sql']))
      .rowCount,
  )
  console.log(
    'PASS versioned migrations, requirement transfer after account disable, historical authors, open schedule revision and active administrator protection',
  )
} finally {
  await db.end()
}
