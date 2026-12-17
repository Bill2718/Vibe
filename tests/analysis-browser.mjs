import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { openWorkbench, client, home, origin, password, source } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const { id: sid } = await api('systems', {
  code: 'Q' + Date.now().toString().slice(-6),
  name: '需求分析验收',
  description: '使用 Vibe 现有的需求标题校验实现进行验收',
})

const repository = join(source, 'requirements' + sid)
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim()
// Never send the developer's working tree or repository to a remote model during QA.
const files = ['web/documents.js', 'server/records.ts']
for (const dir of ['web', 'server']) mkdirSync(join(repository, dir), { recursive: true })
writeFileSync(
  join(repository, files[0]),
  `export const titleInput = '<input aria-label="需求标题" maxlength="180">' `,
)
writeFileSync(
  join(repository, files[1]),
  'export const validateTitle = (title:string) => title.length <= 180',
)
git('init', '-q', '-b', 'main')
git('add', '.')
git('-c', 'user.name=Vibe Test', '-c', 'user.email=vibe-test@example.invalid', 'commit', '-qm', 'Title limit')
const sha = git('rev-parse', 'HEAD')
const systemPath = 'systems/' + sid
await api(systemPath + '/manage/bind', { source: repository, branch: 'main' })
await api(systemPath + '/manage/analysis', { deepseek: true, directories: files })

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
page.setDefaultTimeout(10000)
const app = page.frameLocator('#vibe-surface')
const form = app.locator('dialog[open]')
const editor = form.locator('.bn-editor[contenteditable=true]')
const reader = app.locator('#reader:not([hidden])')
const button = (name, root = app) => root.getByRole('button', { name, exact: true }).first()
const headings = ['需求背景', '需求目标', '详细需求', '验收标准']

async function suggest(input, { sufficient = true } = {}) {
  const panel = form.locator('#requirement-analysis')
  if (!(await panel.isVisible())) await button('需求分析', form).click()
  await panel.getByLabel('描述需求或回答问题').fill(input)
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith('/' + systemPath + '/analysis') && response.request().method() === 'POST',
    { timeout: 180000 },
  )
  await button('生成建议', panel).click()
  const response = await pending
  const result = await response.json()
  assert.equal(response.status(), 200, JSON.stringify(result))
  if (sufficient) {
    assert.ok(result.suggestions.length, '充分输入应生成建议')
    await panel.locator('.analysis-suggestion').first().waitFor({ timeout: 180000 })
    if (result.suggestions.some((x) => x.target === 'title')) {
      await page.screenshot({ path: join(home, 'analysis-panel.png') })
      await page.setViewportSize({ width: 1024, height: 800 })
      assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await page.setViewportSize({ width: 1440, height: 1000 })
    }
    await button('全部采用', panel).click()
    await panel.getByText('已采用建议，可继续编辑。').waitFor()
    await button('需求分析', form).click()
  }
  return result
}

async function submit() {
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith('/' + systemPath + '/records') && response.request().method() === 'POST',
  )
  await button('提交需求', form).click()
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
  await button('新建需求').click()
  await editor.waitFor()
  const first = await suggest(
    '请直接成稿。标题为「需求标题达到长度上限时显示说明」。背景：需求提出人输入长标题时无法知道长度限制。' +
      '目标：让需求提出人在提交前了解标题限制。详细需求：新建或修改需求时，保留本地 Git 中现有的需求标题长度规则。' +
      '在输入框下显示长度上限，达到上限时显示「标题已达到长度上限」。不改现有校验逻辑。' +
      '验收用例一：录入未达到上限的有效标题后，提示区显示标题长度上限，且不显示已达上限提示。' +
      '验收用例二：录入恰好达到当前实现上限的标题后，可保留全部字符并显示「标题已达到长度上限」。' +
      '请从当前仓库查证既有需求标题长度约束。其他业务选择均已确定，按上述内容生成四章节和验收表。',
  )
  await editor.getByText('标题已达到长度上限', { exact: false }).first().waitFor()
  assert.match(first.findings.join(' '), /180/)
  assert.match(await editor.innerText(), /180/)
  assert.doesNotMatch(await editor.innerText(), /\*\*|```/)
  assert.deepEqual(await editor.locator('h2').allInnerTexts(), headings)
  assert.ok((await editor.locator('table tr').count()) >= 3)
  assert.deepEqual(await editor.locator('table tr').first().locator('th, td').allInnerTexts(), [
    '验收场景',
    '预期结果',
  ])
  await form.locator('.body').evaluate((el) => (el.scrollTop = 0))
  await page.screenshot({ path: join(home, 'analysis-editor.png') })
  const lastCell = editor.locator('table tr:last-child td:last-child')
  await lastCell.click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.insertText('（人工核对）')
  await editor.getByText('人工核对', { exact: false }).first().waitFor()
  const title = await form.getByLabel('需求标题').inputValue()
  assert.ok(title.length)
  await button('预览', form).click()
  await form.locator('#preview .prose table').waitFor()
  assert.match(await form.locator('#preview').innerText(), /人工核对/)
  await page.screenshot({ path: join(home, 'analysis-preview.png') })
  await button('继续编辑', form).click()
  assert.match(await editor.innerText(), /人工核对/)
  await button('预览', form).click()
  const v1 = await submit()
  const saved = (await api(systemPath + '/records')).find((row) => row.id === v1.id)
  assert.equal(v1.version, 1)
  assert.equal(saved.content.title, title)
  assert.equal(saved.content.doc.type, 'blocknote')

  const evidence = await api(systemPath + '/analysis/evidence/' + v1.id)
  assert.equal(evidence.sha, sha)
  assert.ok(evidence.references.some((e) => e.path === 'web/documents.js'))
  assert.ok(evidence.references.every((e) => !('content' in e)))
  await page.reload()
  await button(title).click()
  await reader.locator('.paper .prose table').waitFor()
  assert.deepEqual(await reader.locator('.paper .prose h2').allInnerTexts(), headings)
  assert.match(await reader.innerText(), /人工核对/)
  assert.equal(
    await reader.locator('.paper .prose tr').count(),
    saved.content.doc.blocks.find((b) => b.type === 'table').content.rows.length,
  )
  await page.screenshot({ path: join(home, 'analysis-record.png') })
  await button('修改需求').click()
  await editor.waitFor()
  const second = await suggest(
    '只修改详细需求，将「标题已达到长度上限」替换为「标题长度已满」，其他原文保留。现阶段先保留验收表原文，提示我验收表需要后续同步。直接给局部修订建议。',
  )
  await editor.getByText('标题长度已满', { exact: false }).first().waitFor()
  const v2 = await submit()
  assert.equal(v2.version, 2)
  assert.equal(v2.num, v1.num)
  const records = await api(systemPath + '/records')
  const current = records.find((row) => row.id === v2.id)
  assert.deepEqual(records.find((row) => row.id === v1.id).content, saved.content)
  const unchanged = (content) => content.doc.blocks.filter((block) => block.type === 'table')
  assert.deepEqual(unchanged(current.content), unchanged(saved.content))
  assert.equal(git('rev-parse', 'HEAD'), sha)
  assert.equal(git('status', '--porcelain'), '')
  console.log(
    JSON.stringify({
      repositoryCommit: sha,
      first: { engine: first.engine, status: first.status, version: v1.version, findings: first.findings },
      second: { engine: second.engine, status: second.status, version: v2.version },
      result: 'PASS 需求分析、采用、富文本预览、提交、刷新回读、局部修订、历史保留',
    }),
  )
} finally {
  await browser.close()
}
