import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { installSkills } from '../plugin/skill-provider.mjs'
import { openWorkbench, client, origin, password } from '../scripts/local-client.mjs'

let provider
installSkills({ skills: { registerProvider: (factory) => { provider = factory() } } })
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
  const repeated = [...report.cases[0]]
  repeated[0] = 'TC-04 · 再查'
  await json.fill(JSON.stringify({ ...report, cases: [...report.cases, repeated] }))
  await inspect.click()
  const summary = form.locator('.testing-assistant > [role=status]')
  assert.match(await summary.textContent(), /3 条测试项 · 通过 2 · 未通过 0 · 阻塞 1 · 未执行 0。2 项与其他项共用/)
  await json.fill(JSON.stringify(report))
  await inspect.click()
  assert.doesNotMatch(await summary.textContent(), /共用/)
  assert.match(await summary.textContent(), /合计次数只写在备注/)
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
    const json = await response.json()
    const system = json.systems.find(s => s.id === id)
    system.skillStages = { ...system.skillStages, test: true }
    await route.fulfill({ response, json, headers: {...response.headers(), 'x-vibe-sessions':'1', 'x-vibe-stages':'1'} })
  })
  let linkedReport = reports[0].id
  await page.route('**/vibe/api/testing-session/report', async route => {
    const data = route.request().postDataJSON()
    assert.equal(data.record, plan.devId)
    assert.equal(data.id, 'handoff-test')
    await route.fulfill({json:{report:{draft:report},retest:linkedReport}})
  })
  await page.reload()
  await app.getByLabel('切换系统').selectOption(String(id))
  await app.locator('nav').getByText('系统测试').click()
  await app.locator('table').getByText('登记测试').first().click()
  assert.equal(await parent.inputValue(), String(plan.devId))
  await form.getByText('系统测试助手 · 设计、执行与报告').click()
  const history = form.getByLabel('参考历史报告')
  assert.equal(await history.isVisible(), true, '原生复测入口应直接显示历史报告')
  await history.selectOption(String(reports[0].id))
  assert.equal(await form.getAttribute('data-dirty'), null, '仅选择历史依据不能阻止启动复测')
  await form.evaluate((_,key)=>sessionStorage.setItem(key,'handoff-test'),'vibe-test-session:1:'+id+':'+plan.devId)
  linkedReport = null
  await form.getByText('读取会话报告', {exact:true}).click()
  await summary.filter({hasText:'历史报告不一致'}).waitFor()
  assert.equal(await adopt.isVisible(), false)
  linkedReport = reports[0].id
  await history.selectOption('')
  await form.getByText('读取会话报告', {exact:true}).click()
  await adopt.click()
  assert.equal(await history.inputValue(), String(reports[0].id))
  assert.equal(await history.isDisabled(), true)
  assert.equal(await cells.nth(9).textContent(), '阻塞')
  assert.equal(await form.locator('[name=result]').inputValue(), '未完成')
  assert.ok((await form.locator('#notebook').textContent()).includes(report.environment))
  await form.getByText('撤销回填', { exact:true }).click()
  assert.equal(await form.getAttribute('data-dirty'), null, '原样撤销后应可再次发起会话')
  await form.getByText('读取会话报告', {exact:true}).click()
  await adopt.click()
  await form.locator('[name=result]').selectOption({ label:'未通过' })
  await form.getByText('撤销回填', { exact:true }).click()
  assert.equal(await form.getAttribute('data-dirty'), '1', '保留另行编辑的报告结论')
  assert.equal(await form.locator('[name=result]').inputValue(), '未通过')
  console.log('PASS 证据重复提醒、逐项汇总、原样撤销和手工结论保护')
  console.log('PASS 从同一开发记录读取会话报告、预览并采用')
  assert.deepEqual(errors, [])
  console.log('PASS 测试技能、两种开发依据、历史报告、版本错配、五列回填、保护人工结果、提交回读')
} finally {
  await browser.close()
}
