import { BlockNoteEditor } from '@blocknote/core'
import { template } from '../editor/templates.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, _electron } from '@playwright/test'
import { openWorkbench, client, home, password } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const { id: sid } = await api('systems', {
  code: 'D' + Date.now().toString().slice(-6),
  name: '设备运维方案验收',
  description: '维修人员在设备工单列表筛选待处理和已关闭工单。',
})
const systemPath = 'systems/' + sid
// The browser form cannot inspect an individual's clone. The separate native
// design-session test checks the real checkout, commit and source references.
await api(systemPath + '/manage/bind', { source: 'https://fixture.invalid/work-orders.git', branch: 'main' })
await api(systemPath + '/manage/analysis', { deepseek: true, design: true, directories: ['src'] })

const reqBody = {
  title: '工单筛选默认未完成',
  background: '历史工单和待处理工单混在一起。',
  goal: '维修人员快速看到待处理工单。',
  detail: '首次从菜单进入工单列表时默认只显示未完成工单，可手动切换至全部。',
  sections: [],
  cases: [{ scene: '首次进入', expected: '只显示未完成工单' }],
  notes: '',
}
const req1 = await api(systemPath + '/records', { kind: 'req', base: 0, content: reqBody })
const req2 = await api(systemPath + '/records', {
  kind: 'req',
  num: req1.num,
  base: 1,
  content: {
    title: reqBody.title,
    doc: {
      type: 'blocknote',
      version: 1,
      blocks: BlockNoteEditor.create({
        tables: { headers: true },
        initialContent: template('req', {
          ...reqBody,
          detail: reqBody.detail + '手动切换至全部后，浏览器刷新仍显示全部。',
          cases: [
            ...reqBody.cases,
            { scene: '切换到全部后刷新', expected: '保留全部，列表同时显示未完成和已关闭工单' },
          ],
        }),
      }).document,
    },
  },
})

const body = {
  num: req1.num,
  parent: req2.id,
  base: 0,
  mode: 'review',
  messages: ['检查遗漏'],
  targets: [],
  scope: [],
  withoutGit: false,
}
const endpoint = systemPath + '/design-analysis'
await api(endpoint, { ...body, num: req1.num + 1 }, 400)
await api(endpoint, { ...body, base: 1 }, 409)
await api(systemPath + '/manage/analysis', { deepseek: true, directories: ['src'] })
await api(endpoint, body, 409)
await api(systemPath + '/manage/analysis', { deepseek: true, design: true, directories: ['src'] })
const denied = await api(endpoint, body, 409)
assert.match(denied.error, /个人副本/)
const limited = client()
const username = 'limited' + sid
const account = await api('users', { username, password, name: '受限管理员' })
await api(systemPath + '/manage/member', { uid: account.id, roles: ['admin', 'req'] })
await limited('login', { username, password })
await limited(endpoint, body, 403)
console.log('PASS 需求号、方案基版、禁止服务端读取个人 Git、角色隔离')
const desktop = await _electron.launch({
  executablePath: process.env.VIBE_DESKTOP,
  timeout: 90000,
  args: ['--user-data-dir=' + home + '/electron'],
  env: { ...process.env, VIBE_HOME: '' },
})
try {
  const shell = await desktop.firstWindow({ timeout: 90000 })
  await shell.getByText('Vibe 工作台', { exact:true }).first().waitFor({ timeout: 90000 })
  await exerciseForm()
} finally {
  const timer = setTimeout(() => desktop.process().kill('SIGKILL'), 12000)
  try { await desktop.close() } finally { clearTimeout(timer) }
}

async function exerciseForm() {
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(30000)
  const app = page.frameLocator('#vibe-surface')
  const form = app.locator('dialog[open]')
  const editor = form.locator('.bn-editor[contenteditable=true]')
  const button = (name, root = app) => root.getByRole('button', { name, exact: true }).first()
  const headings = ['业务设计', '技术设计', '界面说明', '实施任务', '测试建议']
  const panel = form.locator('#design-analysis')

  async function generate(message, action) {
    await panel.locator('textarea').fill(message)
    const pending = page.waitForResponse(
      (response) =>
        response.url().endsWith('/' + systemPath + '/design-analysis') &&
        response.request().method() === 'POST',
      { timeout: 180000 },
    )
    await button(action, panel).click()
    const response = await pending
    const result = await response.json()
    assert.equal(response.status(), 200, JSON.stringify(result))
    assert.equal(result.engine, 'DSH · deepseek-v4-flash')
    assert.ok(result.suggestions.length, JSON.stringify(result))
    assert.equal(result.reviewed, true)
    if (action === '生成方案') {
      await panel.locator('.analysis-results').evaluate((el) => (el.scrollTop = 0))
      await page.screenshot({ path: join(home, 'design-assistant.png') })
    }
    await button('全部采用', panel).click()
    await panel.getByText('已采用，可继续编辑。', { exact: true }).waitFor()
    return result
  }

  async function save() {
    const pending = page.waitForResponse(
      (response) =>
        response.url().endsWith('/' + systemPath + '/records') && response.request().method() === 'POST',
    )
    await button('提交方案', form).click()
    const response = await pending
    const result = await response.json()
    assert.equal(response.status(), 200, JSON.stringify(result))
    await form.waitFor({ state: 'hidden' })
    return result
  }

  try {
    await openWorkbench(page)
    for (const label of ['继续', '稍后配置']) {
      const control = page.getByRole('button', { name: label, exact: true })
      await page.addLocatorHandler(control, () => control.click())
    }
    await app.getByLabel('账号').fill('admin')
    await app.getByLabel('密码').fill(password)
    await button('登录').click()
    await app.getByLabel('切换系统').selectOption(String(sid))
    await button('方案设计', app.locator('nav')).click()
    await button('创建方案', app.locator('#tools')).click()
    await button('继续', form).click()
    await editor.waitFor()
    const sourceSelect = form.locator('select[name=parent]')
    await sourceSelect.selectOption(String(req1.id))
    await sourceSelect.selectOption(String(req2.id))
    await button('方案设计助手', form).click()
    const choice = panel.locator('.analysis-without-git')
    assert.ok(await choice.isChecked())
    assert.ok(await choice.isDisabled())
    assert.match(await panel.innerText(), /查阅个人 Git 副本请从桌面 AI 方案会话进入/)
    const result = await generate(
      '已确认按需求直接成稿。不查 Git，不推断已有实现。用路由的 status 参数记录明确选择并在刷新时恢复。生成五章，实施任务和测试建议分别覆盖 AC-01、AC-02。',
      '生成方案',
    )
    assert.equal(result.sha, undefined)
    assert.equal(result.status, 'unverified')
    assert.deepEqual(result.references, [])
    for (const kind of ['tasks', 'verify']) {
      const suggestion = result.suggestions.find((s) => s.target === kind)
      assert.match(suggestion.after, /AC-01/)
      assert.match(suggestion.after, /AC-02/)
    }
    await editor.getByText('刷新', { exact: false }).first().waitFor()
    assert.deepEqual(await editor.locator('h2').allInnerTexts(), headings)
    assert.doesNotMatch(await editor.innerText(), /```|\*\*/)
    await button('方案设计助手', form).click()
    await form.locator('#inputs').evaluate((el) => (el.scrollTop = 0))
    await page.screenshot({ path: join(home, 'design-editor.png') })
    await page.setViewportSize({ width: 1024, height: 900 })
    await editor.locator('h2').last().scrollIntoViewIfNeeded()
    assert.ok(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.screenshot({ path: join(home, 'design-narrow.png') })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await button('预览', form).click()
    const preview = form.locator('#preview .prose')
    await preview.getByText('刷新', { exact: false }).first().waitFor()
    assert.deepEqual(await preview.locator('h2').allInnerTexts(), headings)
    await page.screenshot({ path: join(home, 'design-preview.png') })
    const v1 = await save()
    const records = await api(systemPath + '/records')
    const saved = records.find((row) => row.id === v1.id)
    assert.equal(v1.version, 1)
    assert.equal(saved.parent, req2.id)
    const audit = await api(endpoint + '/evidence/' + v1.id)
    assert.equal(audit?.parent, req2.id)
    assert.equal(audit.uses[0].sha, undefined)
    assert.equal(audit.uses[0].status, 'unverified')
    assert.equal(audit.uses[0].sections.length, 5)
    assert.ok(!JSON.stringify(audit).includes('export function'))
    console.log('PASS 1024 宽度和五章证据回读')
    assert.equal(saved.content.doc.type, 'blocknote')
    assert.ok(saved.content.doc.blocks.filter((b) => b.type === 'paragraph' && b.content.length).length >= 5)
    await page.reload()
    await button('方案设计', app.locator('nav')).click()
    await button('V1', app.locator('table')).click()
    const reader = app.locator('#reader:not([hidden])')
    await reader.locator('.paper .prose').getByText('刷新', { exact: false }).first().waitFor()
    assert.deepEqual(await reader.locator('.paper .prose h2').allInnerTexts(), headings)
    await page.screenshot({ path: join(home, 'design-record.png') })
    await button('返回列表', reader).click()
    await button('编辑方案').click()
    await editor.getByText('刷新', { exact: false }).first().waitFor()
    assert.deepEqual(await editor.locator('h2').allInnerTexts(), headings)
    await page.screenshot({ path: join(home, 'design-reopened.png') })
    if (process.env.VIBE_DESIGN_TEST_REVISION !== '0') {
      await button('方案设计助手', form).click()
      const beforeCheck = await editor.innerText()
      const reviewResponse = page.waitForResponse((r) => r.url().endsWith('/' + endpoint), { timeout: 180000 })
      await button('检查遗漏', panel).click()
      const review = await (await reviewResponse).json()
      assert.deepEqual(review.suggestions, [])
      assert.equal(review.engine, result.engine)
      assert.equal(await editor.innerText(), beforeCheck)
      console.log('PASS 检查遗漏不改正文')
      const scope = panel.locator('.analysis-scope')
      const technicalTarget = await scope.locator('option[value^=technical]').first().getAttribute('value')
      await scope.selectOption(technicalTarget)
      const revision = await generate(
        '只修改技术设计。在段落中逐字写入「非法筛选状态按默认值恢复」。其他章节完全保留，直接给局部修改建议。',
        '局部修订',
      )
      await editor.getByText('非法筛选状态按默认值恢复', { exact: false }).first().waitFor()
      const v2 = await save()
      assert.equal(v2.version, 2)
      const current = await api(systemPath + '/records')
      assert.deepEqual(current.find((row) => row.id === v1.id).content, saved.content)
      const next = current.find((row) => row.id === v2.id)
      assert.equal(next.parent, req2.id)
      const withoutTechnical = (blocks) => {
        const headline = (b) => b.content.map((part) => part.text).join('')
        const technical = blocks.findIndex((b) => b.type === 'heading' && headline(b) === '技术设计')
        const ui = blocks.findIndex((b) => b.type === 'heading' && headline(b) === '界面说明')
        assert.ok(technical >= 0 && ui > technical)
        return [...blocks.slice(0, technical + 1), ...blocks.slice(ui)]
      }
      assert.deepEqual(withoutTechnical(next.content.doc.blocks), withoutTechnical(saved.content.doc.blocks))
      console.log('PASS 局部修订与历史保留', revision.engine)
    }
    console.log(
      JSON.stringify({
        engine: result.engine,
        source: result.status,
        version: v1.version,
        parent: saved.parent,
        result: 'PASS DeepSeek 无代码起草、五章富文本、预览、提交和刷新重开',
      }),
    )
  } finally {
    await browser.close()
  }
}
