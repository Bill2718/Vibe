import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { client, home, origin, password } from '../scripts/local-client.mjs'

// Reuse the real adjustment and retest performed by schedule-browser.mjs.
const api = client()
await api('login', { username: 'admin', password })
const sys = (await api('me')).systems.find((t) => t.name === '工单交付管理系统')
const path = 'systems/' + sys.id + '/schedule'
const before = await api(path)
const other = await api('systems', {
  code: 'G' + randomUUID().slice(0, 6),
  name: '甘特空系统',
  description: '检查切换系统和调研隔离',
})
await api('systems/' + other.id + '/schedule', {
  kind: 'req',
  title: '尚未提交的调研',
  base: 0,
  ps: before.today,
  pe: before.today,
})
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 1440, height: 900 } })
const errors = [],
  requests = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('console', (e) => {
  if (e.type() === 'error' && /Content Security Policy|Uncaught|attribute/.test(e.text()))
    errors.push(e.text().slice(0, 200))
})
p.setDefaultTimeout(25000)
const count = async (selector, expected) =>
  assert.equal(await p.locator(selector).count(), expected, selector)
const click = async (name) => p.getByRole('button', { name, exact: true }).first().click()
const shot = async (name) => p.screenshot({ path: join(home, 'gantt-' + name + '.png') })
try {
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await click('登录')
  await p.selectOption('#system', String(sys.id))
  // The same system may already be selected. Its previous grid remains visible
  // until the results refresh finishes, before the read-only Gantt interval.
  await p.locator('#app:not([inert]) .board').waitFor()
  await p.locator('.board').getByText('工单列表默认只看未完成工单').first().waitFor()
  p.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push([r.method(), r.url()])
  })
  await click('甘特图')
  await p.locator('.g-group').nth(3).waitFor()
  await count('.g-row', 16)
  await count('.g-plot .previous', 1)
  await count('.g-ruler .now', 1)
  assert.equal(await p.innerText('[data-metric=late] b'), '1')
  for (const [width, height] of [
    [1024, 700],
    [1280, 800],
    [1440, 900],
    [1728, 1050],
  ]) {
    await p.setViewportSize({ width, height })
    assert.ok(
      await p.evaluate(() =>
        ['main', '.g-scroll', '.g-foot', '.g-tools', '.g-row'].every((s) => {
          const e = document.querySelector(s)
          return e.scrollWidth <= e.clientWidth + 1
        }),
      ),
    )
    const prev = await p.locator('.g-axis').boundingBox()
    await p.locator('.g-scroll').evaluate((e) => (e.scrollTop = e.scrollHeight))
    assert.equal((await p.locator('.g-axis').boundingBox()).y, prev.y)
    await p.locator('.g-scroll').evaluate((e) => (e.scrollTop = 0))
    if (width === 1440) await shot('system')
  }
  const dev = p.locator('[data-num="1"] [data-kind=dev]')
  await dev.hover()
  await p.locator('#g-tip:not([hidden])').waitFor()
  assert.match(await p.innerText('#g-tip'), /实际/)
  await dev.click()
  const detail = p.locator('dialog[open]')
  assert.match(await detail.innerText(), /较当前计划早 1 天，较首次计划晚 2 天/)
  await count('dialog input,dialog select,dialog [type=submit]', 0)
  await p.keyboard.press('Escape')
  await p.locator('.previous rect.plan').click()
  await count('dialog article', 2)
  assert.match(await p.locator('dialog article').first().innerText(), /第 1 轮（历史）/)
  await p.mouse.click(60, 120)
  await detail.waitFor({ state: 'hidden' })
  await p.uncheck('#g-history')
  await count('.previous', 0)
  await p.check('#g-history')
  await click('全部收起')
  await count('.fold', 4)
  await click('周')
  await count('.g-ruler div:last-child span', 10)
  await p.locator('.fold .g-name').first().click()
  await count('.fold', 3)
  await click('全部展开')
  await click('日')
  await count('.g-ruler div:last-child span', 21)
  const label = await p.innerText('#g-range')
  await click('向前一周')
  assert.notEqual(await p.innerText('#g-range'), label)
  await click('向后一周')
  assert.equal(await p.innerText('#g-range'), label)
  await click('今天')
  await click('全程')
  await p.locator('[data-metric=late]').click()
  await count('.g-group', 1)
  await click('清除筛选')
  await p.selectOption('#g-stage', 'test')
  await count('.g-row', 4)
  await p.selectOption('#g-state', 'none')
  await count('.g-row', 3)
  await p.getByLabel('搜索需求').fill(sys.code + '-0002')
  await count('.g-row', 1)
  await p.locator('.g-name').click()
  assert.match(await detail.innerText(), /尚未登记日期/)
  assert.doesNotMatch(await detail.innerText(), /历史/)
  await p.keyboard.press('Escape')
  await p.getByLabel('搜索需求').fill('无匹配项')
  await count('#g-body .empty', 1)
  await click('清除筛选')
  await p.getByLabel('搜索需求').fill('维修记录')
  await count('.g-group', 1)
  await p.click('#g-init')
  assert.match(await detail.innerText(), /系统初始化/)
  await p.keyboard.press('Escape')
  await p.selectOption('#system', String(other.id))
  await p.getByText('暂无正式需求').waitFor()
  assert.equal(await p.getByLabel('搜索需求').inputValue(), '')
  assert.doesNotMatch(await p.innerText('#workspace'), /维修记录|尚未提交的调研/)
  // Add real numbered work only after checking the empty state.
  const prefix = 'systems/' + other.id + '/'
  for (let i = 0; i < 12; i++) {
    const title = i === 0 ? '生产线设备 <质检> & 工单追踪'.repeat(5) : '设备检修任务 ' + i
    await api(prefix + 'records', {
      kind: 'req',
      base: 0,
      content: { title, detail: '现场确认', background: '', goal: '', cases: [], notes: '' },
    })
  }
  const change = (data) => api(prefix + 'schedule', { base: 0, ...data })
  await change({ num: 1, kind: 'req', finished: before.today })
  await change({ num: 2, kind: 'dev', ps: before.today, pe: before.today })
  await change({ num: 2, kind: 'design', ps: before.today, pe: before.today })
  const wrong = await change({ num: 3, kind: 'test', ps: '2010-01-01', pe: '2010-01-05' })
  await change({ num: 3, kind: 'test', id: wrong.id, base: wrong.revision, action: 'cancel', reason: '误填' })
  await p.setViewportSize({ width: 1024, height: 700 })
  await click('甘特图')
  await p.locator('.g-group').nth(11).waitFor()
  await count('.g-row', 48)
  await count('.g-plot circle.actual', 1)
  await count('.g-plot rect.plan', 2)
  await count('.g-plot .previous', 0)
  assert.equal(await p.innerText('[data-metric=due] b'), '1')
  assert.match(await p.locator('.g-name').first().innerText(), /<质检> & 工单追踪/)
  await p.locator('.g-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight))
  assert.ok(
    await p.locator('.g-scroll').evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1),
  )
  await p.click('[data-metric=due]')
  await count('.g-group', 1)
  await p.selectOption('#g-state', 'due')
  await count('.g-row', 2)
  assert.ok(requests.some(([, url]) => url.endsWith('/schedule')))
  assert.ok(requests.every(([method, url]) => method === 'GET' && !url.endsWith('/records')), JSON.stringify(requests))
  assert.deepEqual((await api(path)).times, before.times)
  await click('排期')
  await p.locator('.pending').getByText('尚未提交的调研').waitFor()
  await click('成果')
  await click('方案设计')
  await p.locator('main[aria-label=方案设计]').waitFor()
  await count('[data-id=gantt]', 0)
  assert.deepEqual(errors, [])
  console.log(
    'PASS Gantt UI: all stages, read-only details, adjustment, history, folding, sticky axis, scales, filters, system isolation, no document reads or writes',
  )
} catch (error) {
  await shot('error')
  console.error((await p.innerText('body')).slice(-650), errors)
  throw error
} finally {
  await b.close()
}
