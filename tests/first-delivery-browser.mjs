import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from '@playwright/test'
import { client, password, origin } from '../scripts/local-client.mjs'

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'FIRSTDELIVERY', name: '企业知识库验收', description: '' })
const root = 'systems/' + sid + '/'
await admin(root + 'manage/bind', { source: 'https://example.invalid/purchase.git', branch: 'main' })
const pass = randomUUID()
const { id: uid } = await admin('users', { username: 'reqfirstweb', name: '需求用户', password: pass })
await admin(root + 'manage/member', { uid, roles: ['req'] })

const browser = await chromium.launch({ channel: 'chrome' })
try {
  async function open(username, password, width = 1360) {
    const page = await browser.newPage({ viewport: { width, height: 860 } })
    page.setDefaultTimeout(6000)
    await page.goto(origin + '/vibe/')
    await page.getByLabel('账号').fill(username)
    await page.getByLabel('密码').fill(password)
    const click = name => page.getByRole('button', { name, exact: true }).click()
    await click('登录')
    await page.locator('#system').selectOption(String(sid))
    await click('系统管理')
    return { page, click }
  }
  const manager = await open('admin', password)
  const { page, click } = manager
  assert.equal(await page.getByRole('button', { name: '系统知识库', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '配置本地目录', exact: true }).count(), 0)
  // Mock only WeKnora-facing responses; actual authentication, workspace and routing run against Vibe.
  let state = 'unbound'
  let revision = 0
  let calls = []
  let scenario = 'normal'
  const pending = Promise.withResolvers()
  const received = Promise.withResolvers()
  const connection = { origin: 'https://example.invalid', email: 'kb@example.invalid', hasPassword: true }
  const knowledge = () => ({
    state, revision, ...(state === 'active' && { name: '采购知识', model: true, kb: 'kb-1', connection }),
  })
  await page.route('**/vibe/api/' + root + 'knowledge', route => route.fulfill({ json: knowledge() }))
  await page.route('**/vibe/api/' + root + 'manage/knowledge-connect', async route => {
    const request = route.request().postDataJSON()
    calls.push('connect')
    assert.equal(request.origin, connection.origin)
    assert.equal(request.email, connection.email)
    if (scenario === 'pending') {
      received.resolve()
      await pending.promise
    }
    if (scenario === 'empty') return route.fulfill({json:{options:[]}})
    if (scenario === 'failed') return route.fulfill({status:502,json:{error:'WeKnora 登录失败，请检查登录用户和密码'}})
    assert.ok(request.password === 'test-only-password' || (state === 'active' && request.password === ''))
    if (request.password === 'incorrect-password') throw Error('unexpected password')
    await route.fulfill({ json: { options: [{ kb: 'kb-1', name: '采购知识' }, { kb: 'kb-2', name: '物流知识' }, { kb: 'kb-3', name: '物流知识' }] } })
  })
  await page.route('**/vibe/api/' + root + 'manage/knowledge-save', async route => {
    const request = route.request().postDataJSON()
    calls.push('save')
    assert.equal(request.kb, 'kb-1')
    assert.equal(request.password, 'test-only-password')
    state = 'active'
    revision++
    await route.fulfill({ json: knowledge() })
  })
  await page.route('**/vibe/api/' + root + 'manage/knowledge-unbind', async route => {
    assert.equal(route.request().postDataJSON().revision, revision)
    calls.push('unbind')
    state = 'unbound'
    revision++
    await route.fulfill({ json: { ok: true } })
  })
  await click('企业知识库')
  await page.getByLabel('服务器地址').fill(connection.origin)
  await page.getByLabel('登录用户（邮箱）').fill(connection.email)
  await page.getByLabel('登录密码').fill('test-only-password')
  scenario = 'failed'
  await click('测试连接')
  await page.getByText(/WeKnora 登录失败/).waitFor()
  scenario = 'empty'
  await click('测试连接')
  await page.getByText(/没有可访问的知识库/).waitFor()
  scenario = 'pending'
  await click('测试连接')
  await received.promise
  await page.getByLabel('登录密码').fill('changed')
  pending.resolve()
  await page.getByText(/连接信息已修改/).waitFor()
  assert.ok(await page.locator('#kb-options').isHidden())
  scenario = 'normal'
  await page.getByLabel('登录密码').fill('test-only-password')
  await page.getByLabel('登录密码').press('Enter')
  await page.getByLabel('选择知识库').waitFor()
  assert.equal(await page.getByLabel('选择知识库').inputValue(), '')
  assert.ok(await page.locator('#kb-save').isDisabled())
  assert.equal(await page.getByLabel('选择知识库').locator('option[value="kb-2"]').textContent(), '物流知识（kb-2）')
  await page.getByLabel('选择知识库').selectOption('kb-1')
  await click('保存配置')
  await page.getByText('已绑定', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('登录密码').inputValue(), '')
  assert.equal(await page.getByText('Invalid Date').count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.getByLabel('服务器地址').isVisible())
  await click('测试连接')
  await page.getByLabel('选择知识库').waitFor()
  assert.equal(await page.getByLabel('选择知识库').inputValue(), 'kb-1')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByLabel('选择知识库').selectOption('kb-2')
  await page.getByLabel('登录用户（邮箱）').fill('other@example.invalid')
  assert.equal(await page.getByRole('button', { name: '保存配置' }).isVisible(), false)
  assert.ok(await page.getByLabel('登录密码').evaluate(el => el.required))
  assert.equal(await page.locator('#kb-feedback').textContent(), '')
  await click('解除绑定')
  await page.getByRole('dialog').getByRole('button', { name: '解除绑定' }).click()
  await page.getByText('未绑定', { exact: true }).waitFor()
  assert.deepEqual(calls, ['connect', 'connect', 'connect', 'connect', 'save', 'connect', 'unbind'])

  const member = await open('reqfirstweb', pass)
  await member.click('企业知识库')
  await member.page.getByText('未绑定', { exact: true }).waitFor()
  assert.equal(await member.page.getByLabel('服务器地址').count(), 0)
  assert.equal(await member.page.getByRole('button', { name: '测试连接' }).count(), 0)
  console.log('PASS simplified enterprise knowledge configuration, hidden password, change and unbind, member read-only')
} finally {
  await browser.close()
}
