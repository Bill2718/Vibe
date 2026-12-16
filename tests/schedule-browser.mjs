import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { client, origin, password, home } from '../scripts/local-client.mjs'
import { shift } from '../web/calendar.js'
const api = client()
await api('login', { username: 'admin', password })
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const D = (n) => shift(today, n)
const code = 'P' + randomUUID().slice(0, 5).toUpperCase()
const source = join(home, 'sources', code)
mkdirSync(source, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
writeFileSync(join(source, 'work.txt'), 'schedule')
git('add', 'work.txt')
git('-c', 'user.name=Vibe', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', '工单筛选')
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('console', (e) => {
  if (e.type() === 'error' && /Content Security Policy|Uncaught/.test(e.text()))
    errors.push(e.text().slice(0, 180))
})
p.setDefaultTimeout(4900)
const modal = p.locator('dialog[open]'),
  side = p.locator('#timingForm')
const click = (v, root = p) => root.getByRole('button', { name: v, exact: true }).first().click()
const fill = (name, v, root = modal) => root.locator('[name=' + name + ']').fill(v)
const capture = async (name) => {
  await p.waitForTimeout(220)
  await p.locator('#message').evaluate((n) => (n.hidden = true))
  await p.screenshot({ path: join(home, 'time-' + name + '.png') })
}
const submit = async (name) => {
  await click(name, modal)
  await modal.waitFor({ state: 'hidden' })
  await p.locator('#app:not([inert])').waitFor()
}
const save = async (label = '保存时间') => {
  const changed = p.waitForResponse((r) => r.url().endsWith('/schedule') && r.request().method() === 'POST')
  const old = await side.elementHandle()
  await click(label, side)
  const result = await changed
  assert.equal(result.status(), 200, await result.text())
  await p.waitForFunction((n) => !n.isConnected, old)
}
const stage = async (name) => {
  await p.locator('.phase-row').filter({ hasText: name }).click()
  await side.locator('h2').getByText(name).waitFor()
}
const body = p.locator('#notebook .bn-editor')
const write = async (value) => {
  await body.locator('p').first().click()
  await p.keyboard.insertText(value)
}
const plan = async (a, b, root = side) => {
  await fill('ps', D(a), root)
  await fill('pe', D(b), root)
}
const start = async (n) => fill('started', D(n), side)
const outcome = async (label) => {
  await click(label, p.locator('nav'))
  await p.locator('main[aria-label="' + label + '"]').waitFor()
}
try {
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await click('登录')
  await outcome('系统管理')
  await click('新建系统')
  await fill('name', '工单交付管理系统')
  await fill('code', code)
  await fill('description', '设备维护、备件领用及工单处理')
  await modal.locator('.time-entry summary').click()
  await plan(-17, -16, modal)
  await submit('创建')
  const sys = (await api('me')).systems.find((s) => s.code === code)
  const prefix = 'systems/' + sys.id + '/'
  const load = () => api(prefix + 'schedule')
  const change = (v) => api(prefix + 'schedule', v)
  const { bindingId } = await api(prefix + 'manage/bind', {
    source: 'https://fixture.invalid/' + code,
    branch: 'main',
  })
  await api(prefix + 'local/download', { bindingId })
  await p.reload()
  await outcome('系统管理')
  await p.locator('.profile [data-action=timeline]').click()
  await start(-17)
  await fill('finished', D(-16), side)
  await save()
  await click('返回')
  await outcome('需求管理')
  await click('排期')
  await click('安排调研')
  await fill('title', '工单列表默认只看未完成工单')
  await plan(-15, -12, modal)
  await submit('保存安排')
  await click('新建需求', p.locator('.pending'))
  await write('优先显示未结工单。')
  await modal.locator('.time-entry summary').click()
  await fill('started', D(-15))
  await modal.getByLabel('同时确认本轮完成').check()
  assert.equal(await modal.locator('[name=finished]').inputValue(), today)
  await fill('finished', D(-12))
  await capture('entry')
  await click('预览', modal)
  assert.match(await modal.locator('#preview .record-time').innerText(), /第 1 轮/)
  await submit('提交需求')
  assert.equal((await load()).times.find((t) => t.kind === 'req').num, 1)
  await p.locator('.time-cell').nth(1).click()
  await plan(-11, -8)
  await start(-11)
  await fill('finished', D(-9), side)
  await save()
  await stage('代码开发')
  await plan(-7, -2)
  await start(-6)
  await side.locator('[name=timeOwner]').selectOption('1')
  await save()
  await stage('系统测试')
  await plan(0, 2)
  await click('今天开始', side)
  await save()
  await click('返回')
  await click('成果')
  await outcome('方案设计')
  await click('创建方案', p.locator('#tools'))
  await click('继续', modal)
  await write('增加未结工单快捷筛选。')
  await submit('提交方案')
  await outcome('代码开发')
  await click('开发设计', p.locator('#adminTools'))
  await click('创建开发设计', p.locator('.board'))
  await write('按当前用户缓存工单筛选条件。')
  await body.getByText('自测设计', { exact: true }).waitFor()
  await capture('development-design')
  const png = await p.locator('#source').screenshot()
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await p.evaluate(async (data) => {
    const image = new Blob([Uint8Array.from(atob(data), (v) => v.charCodeAt(0))], { type: 'image/png' })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
  }, png.toString('base64'))
  await p.keyboard.press('Meta+v')
  await body.locator('img.bn-visual-media').first().waitFor()
  await modal.locator('.pick-files').setInputFiles({
    name: '接口.csv', mimeType: 'text/csv', buffer: Buffer.from('字段,类型'),
  })
  await body.getByText('接口.csv', { exact: true }).waitFor()
  await click('预览', modal)
  await modal.locator('#preview a.document-file').waitFor()
  await submit('提交开发设计')
  await click('V1', p.locator('.board td:nth-child(4)'))
  await p.locator('.paper .document-image img').evaluate((img) => img.decode())
  await click('返回列表')
  await capture('development-board')
  await click('开发记录', p.locator('#adminTools'))
  await click('登记开发', p.locator('.board'))
  await modal.getByLabel('依据开发设计').waitFor()
  await modal.locator('#source').getByText('接口.csv', { exact: true }).first().waitFor()
  await fill('changes', '默认筛选未结工单')
  await fill('self', '本地校验通过')
  await modal.locator('[name=sha]').selectOption(git('rev-parse', 'HEAD'))
  await submit('提交开发记录')
  await click('开发设计', p.locator('#adminTools'))
  await click('编辑开发设计', p.locator('.board'))
  await write('补充缓存失效规则。')
  await submit('提交开发设计')
  await click('V2', p.locator('.board'))
  await click('版本对比', p.locator('#reader'))
  await p.locator('.new.changed').filter({ hasText: '补充缓存失效规则' }).first().waitFor()
  await click('返回列表')
  const [v2, entry, v1, planRecord] = await api(prefix + 'records')
  assert.deepEqual([v2.kind, v2.version, entry.parent, v1.parent, v2.parent],
    ['devDesign', 2, v1.id, planRecord.id, planRecord.id])
  assert.equal(v1.timing.pe, entry.timing.pe)
  const record = { kind: 'devDesign', parent: planRecord.id, num: 1, base: 1, content: v1.content }
  await api(prefix + 'records', record, 409)
  await api(prefix + 'records', { ...record, parent: entry.id, base: 2 }, 400)
  await api(prefix + 'records', { ...record, kind: 'dev', content: {
    changes: '旧客户端', self: '', notes: '', sha: git('rev-parse', 'HEAD'), bindingId,
  } }, 400)
  console.log('PASS development design media, preview, comparison, immutable parent, shared schedule and conflicts')
  await outcome('需求管理')
  await p.locator('.time-jump').click()
  await side.locator('h2').getByText('代码开发').waitFor()
  assert.match(await side.innerText(), /逾期 2 天/)
  await capture('timeline')
  await fill('pe', D(1), side)
  await click('保存时间', side)
  await side.getByText(/请填写调整或更正原因/).waitFor()
  await fill('timeReason', '联调窗口调整', side)
  await save()
  await p.locator('.audit summary').first().click()
  await p.getByText(/原因.*联调窗口/).waitFor()
  await capture('history')
  const revised = (await load()).times.find((t) => t.kind === 'dev')
  assert.equal(revised.initial_end, D(-2))
  assert.equal((await load()).times.find((t) => t.kind === 'test').pe, D(2))
  await click('今天完成', side)
  await save()
  await click('返回')
  await click('1 次', p.locator('.board'))
  const snapshot = await p.locator('.paper .record-time').innerText()
  assert.ok(snapshot.includes(D(-2).slice(-5).replace('-', '/')))
  await click('时间', p.locator('#reader'))
  await click('返回')
  await click('返回列表', p.locator('#reader'))
  await outcome('系统测试')
  await click('登记测试', p.locator('.board'))
  await modal.locator('#source').getByText('开发设计 V1', { exact: true }).waitFor()
  await write('筛选项仍需优化')
  await modal.locator('[name=result]').selectOption('未通过')
  await modal.locator('.time-entry summary').click()
  await modal.getByLabel('同时确认本轮完成').check()
  await submit('提交测试报告')
  await click('排期')
  await click('查看时间', p.locator('.schedule-table'))
  await click('新增一轮', side)
  await plan(3, 5)
  await save('保存新一轮')
  assert.match(await side.innerText(), /第 2 轮/)
  await click('返回')
  await p.locator('.schedule-table').getByText('本轮暂无成果').waitFor()
  assert.match(await p.locator('.schedule-table').innerText(), /未通过/)
  await capture('retest')
  await outcome('需求管理')
  for (const [i, title] of [
    '维修记录按班组导出',
    '备件库存低于安全数量时提醒库管员',
    '设备停机按产线汇总',
  ].entries()) {
    const r = await api(prefix + 'records', {
      kind: 'req',
      base: 0,
      content: { title, detail: '需求', cases: [], background: '', goal: '', notes: '' },
    })
    await change({
      num: r.num,
      kind: 'req',
      base: 0,
      ps: D(-5 + i),
      pe: D(-3 + i),
      started: D(-5 + i),
      finished: i === 1 ? undefined : D(-3 + i),
    })
    if (i !== 1)
      await change({ num: r.num, kind: 'design', base: 0, owner: 1, ps: D(-2), pe: D(1 + i), started: D(-1) })
  }
  await click('排期')
  await p.locator('.schedule-table tbody tr').nth(3).waitFor()
  for (const width of [1024, 1280, 1440, 1728]) {
    await p.setViewportSize({ width, height: width === 1024 ? 700 : 900 })
    assert.ok(
      await p
        .locator('.schedule-table')
        .evaluate((n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth),
    )
    await capture('board-' + width)
  }
  await p.locator('.overview [data-id=late]').click()
  assert.equal(await p.locator('.schedule-table tbody tr').count(), 1)
  await click('清除筛选')
  await click('计算明细')
  await modal.getByText('统计分类').waitFor()
  await p.keyboard.press('Escape')
  await click('日期范围')
  await modal.locator('[name=field]').selectOption('plan')
  await fill('from', D(5))
  await fill('to', D(6))
  await submit('应用')
  assert.equal(await p.locator('.schedule-table tbody tr').count(), 1)
  assert.equal((await load()).records.filter((r) => r.num === 1).length, 6)
  assert.deepEqual(errors, [])
  console.log(
    'PASS browser initialization, pre-V1 scheduling, 6 linked outputs, early planning, adjustment, frozen snapshot, retest, filters, desktop widths',
  )
} catch (e) {
  await capture('error')
  console.log((await p.locator('body').innerText()).slice(-500), errors)
  throw e
} finally {
  await browser.close()
}
