import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { executionRules } from '../plugin/development.mjs'
import { installSkills } from '../plugin/skill-provider.mjs'
import { openWorkbench, client, origin, password } from '../scripts/local-client.mjs'

let provider
installSkills({ skills: { registerProvider: (factory) => { provider = factory() } } })
const entries = await provider.list()
for (const name of ['vibe-requirement', 'vibe-design', 'vibe-development']) {
  const meta = entries.find((entry) => entry.name === name)
  assert.deepEqual(meta.invocation, { userInvocable: true, modelInvocable: false })
  const loaded = await provider.get(meta)
  const body = readFileSync('plugin/skills/' + name + '/SKILL.md', 'utf8').split(/^---$/m)[2]
  assert.equal(loaded.content, name === 'vibe-development' ? body + '\n' + executionRules : body)
}
assert.equal(await provider.get({ locator: 'unknown' }), undefined)

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { code: 'DEV', name: '开发交接', description: '版本切换' })
const root = 'systems/' + id
await api(root + '/manage/bind', { source: 'https://fixture.invalid/dev.git', branch: 'feature/dev-check' })
const designs = []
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
}
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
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
  await app.getByLabel('账号').fill('admin', { timeout: 60000 })
  await app.getByLabel('密码').fill(password)
  await app.getByRole('button', { name: '登录', exact: true }).click()
  await app.getByLabel('切换系统').selectOption(String(id))
  await app.locator('nav').getByText('代码开发').click()
  await app.locator('table').getByText('登记开发').first().click()
  const form = app.locator('dialog[open]')
  await form.locator('[name=changes]').fill('保留人工填写')
  for (const base of [1, 0]) {
    if (!base) await form.locator('select[name=parent]').selectOption(String(designs[base].id))
    await form.getByText('代码开发助手 · 准备技术设计').click()
    const text = await form.getByLabel('开发依据').inputValue()
    assert.ok(text.includes('feature/dev-check') && text.includes('SHA') && !text.includes('undefined'), text)
    assert.ok(text.includes('刷新 | 保留' + base) && text.includes('逻辑' + base), text)
    assert.ok(!text.includes('保留' + (1 - base)))
    await form.getByText('复制开发依据', { exact: true }).click()
    assert.equal(await form.evaluate(() => window.copiedBrief), text)
    assert.equal(await form.locator('[name=changes]').inputValue(), '保留人工填写')
  }
  console.log('PASS 开发技能注册、绑定分支与基线提示、方案切换与需求版本对应、保留手填字段')
} finally {
  await browser.close()
}
