import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { installRequirement } from '../plugin/requirement.mjs'
import { openWorkbench, client, origin, password } from '../scripts/local-client.mjs'

let provider
installRequirement({ skills: { registerProvider: (factory) => { provider = factory() } } })
const entries = await provider.list()
const meta = entries.find((entry) => entry.name === 'vibe-testing')
assert.deepEqual(meta.invocation, { userInvocable: true, modelInvocable: false })
assert.equal((await provider.get(meta)).content,
  readFileSync('plugin/skills/vibe-testing/SKILL.md', 'utf8').split(/^---$/m)[2])

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'DEV', name: '测试交接', description: '版本切换' })
const root = 'systems/' + id
const { bindingId } = await api(root + '/manage/bind', { source: 'https://fixture.invalid/dev.git', branch: 'feature/dev-check' })
const designs = [], devs = []
for (const base of [0, 1]) {
  const req = await api(root + '/records', {
    kind: 'req', base, ...(base ? { num: 1 } : {}),
    content: { title: '工单' + base, background: '', goal: '', detail: '筛选', notes: '',
      cases: [{ scene: '刷新', expected: '保留' + base }] },
  })
  designs.push(await api(root + '/records', {
    kind: 'design', num: 1, base, parent: req.id,
    content: { business: '筛选', technical: '逻辑' + base, ui: '', tasks: 'D-01', verify: '' },
  }))
  let parent = designs[base].id
  if (base) {
    const doc = { type: 'blocknote', version: 1, blocks: [
      { type: 'paragraph', props: {}, children: [], content: [{ type: 'text', text: '刷新修复设计', styles: {} }] },
    ] }
    parent = (await api(root + '/records', {
      kind: 'devDesign', num: 1, base: 0, parent, content: { doc },
    })).id
  }
  devs.push(await api(root + '/records', {
    kind: 'dev', num: 1, base, parent,
    content: { sha: String(base).repeat(40), bindingId, changes: '变更' + base, self: '自测通过', notes: '检查刷新' },
  }))
  if (!base) await api(root + '/records', {
    kind: 'test', num: 1, parent: devs[0].id, base: 0,
    content: { environment: '旧环境', cases: [{ scene: '刷新', expected: '保留', actual: '丢失筛选' }],
      result: '未通过', issues: 'BUG-01' },
  })
}
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1520, height: 960 } })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value) => { window.copiedBrief = value },
    } })
  })
  page.setDefaultTimeout(10000)
  const app = page.frameLocator('#vibe-surface')
  await openWorkbench(page)
  for (const label of ['继续', '稍后配置']) {
    const control = page.getByRole('button', { name: label, exact: true })
    await page.addLocatorHandler(control, () => control.click())
  }
  await app.getByLabel('账号').fill('admin')
  await app.getByLabel('密码').fill(password)
  await app.getByRole('button', { name: '登录', exact: true }).click()
  await app.getByLabel('切换系统').selectOption(String(id))
  await app.locator('nav').getByText('系统测试').click()
  await app.locator('table').getByText('登记测试').first().click()
  const form = app.locator('dialog[open]')
  const parent = form.locator('select[name=parent]')
  const inspect = form.getByText('预览回填', { exact: true })
  const adopt = form.getByText('采用到报告', { exact: true })
  const cells = form.locator('#notebook td')
  const json = form.getByLabel('回填报告或用例 JSON')
  const plan = { devId: devs[1].id, sha: '1'.repeat(40), cases: [['TC-02 · AC-01 刷新工单列表', '切换至「全部」，刷新页面', '保留「全部」，显示已完成和未完成工单']] }
  const open = async () => {
    await form.getByText('系统测试助手 · 设计、执行与报告').click()
    return form.getByLabel('测试依据').inputValue()
  }
  const text = await open()
  for (const part of ['刷新修复设计', '变更1', '逻辑1', '保留1', 'feature/dev-check', plan.sha, 'ID ' + plan.devId])
    assert.ok(text.includes(part), text)
  assert.ok(!text.includes('丢失筛选'))
  await form.getByLabel('参考历史报告').selectOption({ index: 1 })
  await form.getByText('复制测试依据', { exact: true }).click()
  const copied = await form.evaluate(() => window.copiedBrief)
  assert.ok(copied.includes('丢失筛选') && copied.includes('0'.repeat(40)) && copied.includes('BUG-01'))
  await parent.selectOption(String(devs[0].id))
  const old = await open()
  assert.ok(old.includes('逻辑0') && old.includes('保留0') && !old.includes('刷新修复设计'), old)
  await json.fill(JSON.stringify(plan))
  await inspect.click()
  assert.equal(await adopt.isVisible(), false)
  await parent.selectOption(String(plan.devId))
  await open()
  for (const bad of [{ sha: 'a'.repeat(40) }, { devId: devs[0].id }, { cases: [['TC', '步骤', '预期', '通过']] }]) {
    await json.fill(JSON.stringify({ ...plan, ...bad }))
    await inspect.click()
    assert.equal(await adopt.isVisible(), false)
  }
  await json.fill(JSON.stringify(plan))
  await inspect.click()
  await adopt.click()
  assert.deepEqual(await cells.allTextContents(), [...plan.cases[0], '', '未执行'])
  assert.equal(await form.locator('[name=result]').inputValue(), '未完成')
  await form.getByText('撤销回填', { exact: true }).click()
  assert.equal(await cells.count(), 15)
  const report = { ...plan, environment: '隔离环境 QA-02', issues: 'TC-02 通过，回归待执行',
    cases: [[...plan.cases[0], '全部，包含两种状态', '通过', 'QA-02/run.log:18'],
      ['TC-03 · 回归', '重新进入菜单', '恢复默认', '', '阻塞', '缺少账号']] }
  for (const bad of [{ result: '通过' }, { cases: [[...plan.cases[0], '', '通过', '日志']] },
    { cases: [[...plan.cases[0], '已显示', '通过', '']] }]) {
    await json.fill(JSON.stringify({ ...report, ...bad }))
    await inspect.click()
    assert.equal(await adopt.isVisible(), false)
  }
  await json.fill(JSON.stringify(report))
  await inspect.click()
  await adopt.click()
  assert.equal(await cells.count(), 10)
  assert.equal(await cells.nth(4).textContent(), '通过')
  assert.equal(await cells.nth(9).textContent(), '阻塞')
  assert.equal(await form.locator('[name=result]').inputValue(), '未完成')
  await form.getByText('撤销回填', { exact: true }).click()
  assert.ok(!(await form.locator('#notebook').textContent()).includes(report.environment))
  await inspect.click()
  await adopt.click()
  assert.equal(await parent.locator('option:disabled').count(), 1)
  await form.locator('#source').evaluate((node) => { node.scrollTop = 0 })
  await page.screenshot({ path: '.local/analysis-screens/testing.png' })
  await cells.nth(1).click()
  await page.keyboard.insertText('人工观测')
  await form.getByText('撤销回填', { exact: true }).click()
  assert.ok((await cells.nth(1).textContent()).includes('人工观测'))
  await inspect.click()
  assert.equal(await adopt.isVisible(), false)
  await form.getByText('预览', { exact: true }).click()
  await form.locator('#preview').getByText('人工观测').waitFor()
  await form.getByText('提交测试报告', { exact: true }).click()
  await form.waitFor({ state: 'hidden' })
  const { records } = await api(root + '/board/requirements/1')
  const reports = records.filter((r) => r.kind === 'test')
  assert.equal(reports.length, 2)
  assert.equal(reports[0].parent, plan.devId)
  const { content } = await api(root + '/board/records/' + reports[0].id)
  assert.equal(content.result, '未完成')
  assert.ok(JSON.stringify(content.doc).includes('人工观测'))
  for (const part of [report.environment, report.issues, 'QA-02/run.log:18', '缺少账号'])
    assert.ok(JSON.stringify(content.doc).includes(part), part)
  assert.ok(!JSON.stringify(content.doc).includes('BUG-01'))
  // The host session contract is isolated here. The real tool runs separately in testing-session.mjs.
  await page.route('**/vibe/api/me', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: {...response.headers(), 'x-vibe-sessions':'1'} })
  })
  await page.route('**/vibe/api/testing-session/report', async route => {
    const data = route.request().postDataJSON()
    assert.equal(data.record, plan.devId)
    assert.equal(data.id, 'handoff-test')
    await route.fulfill({json:{report:{draft:report}}})
  })
  await page.reload()
  await app.getByLabel('切换系统').selectOption(String(id))
  await app.locator('nav').getByText('系统测试').click()
  await app.locator('table').getByText('登记测试').first().click()
  await parent.selectOption(String(plan.devId))
  await form.getByText('系统测试助手 · 设计、执行与报告').click()
  await form.evaluate((_,key)=>sessionStorage.setItem(key,'handoff-test'),'vibe-test-session:1:'+id+':'+plan.devId)
  await form.getByText('读取会话报告', {exact:true}).click()
  await adopt.click()
  assert.equal(await cells.nth(9).textContent(), '阻塞')
  assert.equal(await form.locator('[name=result]').inputValue(), '未完成')
  assert.ok((await form.locator('#notebook').textContent()).includes(report.environment))
  console.log('PASS 从同一开发记录读取会话报告、预览并采用')
  assert.deepEqual(errors, [])
  console.log('PASS 测试技能、两种开发依据、历史报告、版本错配、五列回填、保护人工结果、提交回读')
} finally {
  await browser.close()
}
