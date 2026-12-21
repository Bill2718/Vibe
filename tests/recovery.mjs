import { chromium } from '@playwright/test'
import { client, origin, password, home } from '../scripts/local-client.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const api = client()
await api('login', { username: 'admin', password })
const sys = await api('systems', {
  code: 'R' + randomUUID().slice(0, 7),
  name: '设备维修 · 恢复检查',
  description: '操作回执验证',
})
const path = 'systems/' + sys.id + '/'
const input = {
  requestId: randomUUID(),
  kind: 'req',
  base: 0,
  content: { title: '工单分配', background: '', goal: '', detail: '按产线分配工单', cases: [], notes: '' },
  timing: { base: 0, ps: '2026-12-01', pe: '2026-12-12' },
}
const send = (payload, status = 200) => api(path + 'records', payload, status)
const rows = await Promise.all(Array.from({ length: 10 }, () => send(input)))
for (const row of rows) assert.deepEqual(row, rows[0])
assert.deepEqual((await api(path + 'receipts/' + input.requestId)).record, rows[0])
assert.equal((await api(path + 'schedule')).times.length, 1)
await send({ ...input, content: { ...input.content, title: '修改过的内容' } }, 409)
const change = { ...input, requestId: randomUUID(), num: 1, base: 1, timing: undefined }
const v2 = await send(change)
assert.deepEqual(await send(change), v2)
assert.equal(v2.version, 2)
const failed = { ...input, requestId: randomUUID(), timing: { base: 0, ps: '2026-12-31', pe: '2026-12-20' } }
await send(failed, 400)
assert.equal((await api(path + 'receipts/' + failed.requestId)).record, null)
console.log('PASS ten concurrent replays, fingerprint conflict, revision replay, single schedule, rollback')

const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
p.on('pageerror', (error) => errors.push(error.message))
p.setDefaultTimeout(7000)
const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
const submit = () => click('提交需求')
const write = async (title) => {
  await click('新建需求')
  await p.locator('dialog input[name=title]').fill(title)
  await p
    .locator('dialog .bn-block-outer')
    .filter({ hasText: '需求背景' })
    .locator('xpath=following-sibling::div[1]')
    .locator('.bn-inline-content')
    .first()
    .click()
  await p.keyboard.insertText('按设备编号显示维修记录。')
  assert.equal(await p.locator('.analysis-toggle').count(), 0)
}
const count = async (n) =>
  p.waitForFunction((n) => document.querySelectorAll('.board tbody tr').length === n, n)
const fail = (route) => route.fulfill({ status: 503, json: { error: '临时不可用' } })
try {
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await click('登录')
  await p.selectOption('#system', String(sys.id))
  await p.locator('.board').getByText('工单分配').first().waitFor()
  await write('回执核对')
  await p.route(
    '**/' + path + 'records',
    async (route) => {
      const result = await route.fetch()
      assert.equal(result.status(), 200)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await submit()
  await count(2)
  assert.equal((await api(path + 'records')).length, 3)
  await write('重新认证')
  await p.context().clearCookies()
  await submit()
  await p.locator('#reauth').waitFor()
  assert.equal(await p.locator('[name=title]').isVisible(), false)
  await p.screenshot({ path: home + '/reauth.png' })
  await click('放弃编辑')
  await p.locator('#reauth dialog[open]').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('#reauth dialog').waitFor({ state: 'detached' })
  assert.equal(await p.locator('[name=title]').isVisible(), false)
  await p.locator('#reauth input[name=password]').fill(password)
  await click('重新登录')
  await p.locator('#reauth').waitFor({ state: 'detached' })
  assert.equal(await p.locator('dialog input[name=title]').inputValue(), '重新认证')
  assert.ok((await p.locator('.bn-editor').first().innerText()).includes('按设备编号显示维修记录'))
  await p.route('**/' + path + 'board/records', fail, { times: 1 })
  await submit()
  await p.locator('#refresh-failed').waitFor()
  assert.match(await p.locator('#refresh-failed').innerText(), /已提交/)
  await click('重新加载')
  await count(3)
  assert.equal((await api(path + 'records')).length, 4)
  await p.route('**/' + path + 'schedule', fail, { times: 1 })
  await click('甘特图')
  await p.locator('#refresh-failed').waitFor()
  assert.equal(await p.locator('.login').count(), 0)
  assert.equal((await p.request.get(origin + '/vibe/api/me')).status(), 200)
  await click('重新加载')
  await p.locator('.g-group').first().waitFor()
  await click('成果')
  await count(3)
  await send({ ...input, requestId: randomUUID(), content: { ...input.content, title: '另一会话新增' } })
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await count(4)
  await click('工单分配')
  await click('修改需求')
  await p.locator('dialog input[name=title]').fill('本次保留标题')
  await send({
    ...input,
    num: 1,
    base: 2,
    requestId: randomUUID(),
    timing: undefined,
    content: { ...input.content, title: '其他人已提交' },
  })
  await submit()
  await p.locator('.conflict').waitFor()
  assert.equal(await p.locator('dialog input[name=title]').inputValue(), '本次保留标题')
  assert.match(await p.locator('.conflict').innerText(), /其他人已提交/)
  await p.locator('.conflict input').check()
  await submit()
  await p.locator('.board').getByText('本次保留标题').waitFor()
  assert.equal((await api(path + 'records'))[0].version, 4)
  console.log('PASS concurrent edit retains input and requires explicit confirmation for next revision')
  await p.locator('#query').fill('另一会话')
  await count(1)
  await click('排期')
  await p.locator('.schedule-table').waitFor()
  assert.equal(await p.locator('.schedule-table tbody tr').count(), 1)
  await click('甘特图')
  await p.locator('.g-group').first().waitFor()
  assert.equal(await p.locator('.g-group').count(), 1)
  assert.deepEqual(errors, [])
  console.log(
    'PASS lost response reconciliation, session recovery, read-only reload after 503, focus invalidation and filter handoff',
  )
} catch (error) {
  console.log((await p.locator('body').innerText()).slice(-400), errors)
  throw error
} finally {
  await browser.close()
}
