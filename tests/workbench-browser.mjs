import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { client, origin, password } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { name: '试点验收', code: 'QAUI', description: '运行记录与草稿' })
const other = await api('systems', { name: '暂停的系统', code: 'PAUSE', description: '' })
const path = 'systems/' + id + '/'
const policy = await api(path + 'policies/qa')
await api(path + 'policies/qa', {
  revision: policy.revision, config: { ...policy.config, allowModel: false },
})
await api('systems/' + other.id + '/manage/enabled', { enabled: false })
const { items } = await api(path + 'skills')
const { version } = items.find(item => item.stage === 'req')
for (let i = 0; i < 5; i++) await api(path + 'skills/drafts', { version })

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const action = key => page.locator('[data-action="' + key + '"]')
  const nav = name => page.locator('nav').getByRole('button', { name, exact: true }).click()
  const system = page.locator('#system')
  const rows = page.locator('.sk-row')
  const runHistory = page.locator('.sk-trials').filter({ hasText: '正式运行' })
  const fail = (key, status) => page.route('**/' + path + key,
    r => r.fulfill({ status, json: { error: '模拟服务故障 ' + status } }), { times: 1 })
  await page.goto(origin + '/vibe/')
  await page.getByLabel('账号').fill('admin')
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await system.selectOption(String(id))
  await page.locator('#account summary').click()
  await page.getByRole('button', { name: '账号管理' }).click()
  await page.locator('main[aria-label="账号管理"]').waitFor()
  await expect(action('knowledgeAsk')).toBeHidden()
  await nav('需求管理')
  await action('knowledgeAsk').click()
  await expect(page.locator('#message')).toContainText('绑定知识库')
  // This case isolates the local pause policy from the upstream binding check.
  await page.route('**/' + path + 'knowledge', r => r.fulfill({
    json: { state: 'active', available: true, model: true },
  }), { times: 1 })
  await action('knowledgeAsk').click()
  await expect(page.locator('#message')).toContainText('暂停')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await nav('Skills 管理')
  await page.getByRole('button', { name: '系统专属', exact: true }).click()
  await expect(page.locator('.sk-title h2')).toContainText('试点验收')
  await expect(action('skillScope').nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(action('skillPublish')).toHaveCount(3)
  await action('skillExpand').first().click()
  await expect(action('skillPublish')).toHaveCount(5)
  await action('skillExpand').first().click()
  await expect(page.locator('[data-action=skillPublish]:visible')).toHaveCount(3)
  await action('skillPolicy').nth(2).click()
  const fields = page.locator('dialog[open] .sk-policy-fields').first()
  await fields.waitFor()
  assert.ok(await fields.evaluate(el => el.offsetWidth > 0.85 * el.closest('fieldset').offsetWidth))
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  const lastCopy = action('skillCopy').last()
  await lastCopy.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const originalY = (await lastCopy.boundingBox()).y
  await lastCopy.click()
  const latest = page.locator('[data-action="skillView"][data-id^="drafts/"]').last()
  await expect(latest).toBeFocused({ timeout: 15000 })
  await expect(latest).toBeInViewport()
  const shift = Math.abs((await lastCopy.boundingBox()).y - originalY)
  assert.ok(shift < 60, '创建第一份草稿后按钮偏移 ' + shift)
  await expect(action('skillPublish')).toHaveCount(4)
  await action('skillCopy').first().click()
  await expect(page.locator('#message')).toContainText('草稿')
  await expect(action('skillExpand').first()).toContainText('其余 3 个草稿')
  await system.selectOption(String(other.id))
  await expect(page.locator('#workspace')).toContainText('系统专属 Skills 暂不可用')
  await expect(action('skillCopy')).toHaveCount(0)
  await system.selectOption(String(id))
  await expect(rows).toHaveCount(5)
  console.log('PASS account context, paused QA, disabled system, scope, policy width and expandable drafts')

  // Return one known row and fail its sibling request. Never show an incomplete list as empty.
  await page.route('**/' + path + 'requirement-runs', r => r.fulfill({ json: [{
    id: 'example', uid: 1, version, created: new Date().toISOString(), result: 72, sha256: 'example',
  }] }), { times: 1 })
  await fail('stage-runs', 503)
  await action('skillReload').first().click()
  await expect(runHistory).toContainText('记录不完整')
  await expect(runHistory).toContainText('记录 #72')
  await expect(runHistory).not.toContainText('暂无正式运行')
  await expect(page.locator('#app')).toHaveJSProperty('inert', false)
  await expect(rows).toHaveCount(5)
  await page.route('**/' + path + 'skill-runs', r => r.abort(), { times: 1 })
  await runHistory.getByRole('button', { name: '重试' }).click()
  await expect(runHistory).toContainText('最近 20 次')
  await expect(runHistory).not.toContainText('记录 #72')
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.sk-trials [role=status]')).toHaveCount(0)
  console.log('PASS partial history, independent trial history network failure and retry')

  for (const [key, status] of [['policies', 503], ['stage-runs', 403]]) {
    await fail(key, status)
    await action('skillReload').first().click()
    await expect(page.locator('#refresh-failed')).toContainText(String(status))
    await expect(page.locator('#app')).toHaveJSProperty('inert', true)
    if (status === 403) await expect(rows).toHaveCount(0)
    await page.locator('#refresh-failed button').click()
    await expect(page.locator('#refresh-failed')).toHaveCount(0)
    await expect(rows).toHaveCount(5)
  }
  await fail('requirement-runs', 401)
  await action('skillReload').first().click()
  await page.getByRole('heading', { name: '登录工作台' }).waitFor()
  await expect(rows).toHaveCount(0)
  assert.deepEqual(errors, [])
  console.log('PASS failed policy blocks edits, 403 clears page, 401 returns to login')
} finally {
  await browser.close()
}
