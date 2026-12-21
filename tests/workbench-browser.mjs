import assert from 'node:assert/strict'
import { ZipFile } from 'yazl'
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
  if (process.env.VIBE_COMPOSITIONS === '1') {
    await action('methodProgress').click()
    await expect(page.locator('dialog[open]')).toContainText('暂无运行记录')
    await page.keyboard.press('Escape')
    const requestPath = '**/' + path + 'method-runs'
    const runId = '18408ef7-961c-4077-922a-6e2dd938ea95'
    const confirmation = '18408ef7-961c-4077-922a-6e2dd938ea96'
    await page.route(requestPath, route => route.fulfill({ json: { items: [{
      runId, stage: 'req', created: new Date().toISOString(), active: true,
      steps: [{ key: 'method-test', position: 1, required: true, version: 1, status: 'failed', attempt: 1, reason: '模型超时', decision: '需要分析', confirmation }]
    }] } }))
    await action('methodProgress').click()
    await expect(page.locator('dialog[open]')).toContainText('模型超时')
    await expect(page.locator('dialog[open]')).toContainText('需要分析')
    await action('methodSkip').click()
    await page.getByLabel('跳过原因').fill('本次仅核对现状')
    let skipped = false
    await page.route(requestPath + '/' + runId + '/skip', route => {
      assert.deepEqual(route.request().postDataJSON(), { position: 1, attempt: 1, confirmation, reason: '本次仅核对现状' })
      skipped = true
      return route.fulfill({ json: { ok: true } })
    })
    await page.getByRole('button', { name: '确认本次跳过', exact: true }).click()
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    assert.ok(skipped)
    await page.unroute(requestPath)
    await page.unroute(requestPath + '/' + runId + '/skip')
    console.log('PASS method history entry and explicit skip confirmation UI (fixture)')
  }
  await action('knowledgeAsk').click()
  await expect(page.locator('#message')).toContainText('绑定知识库')
  // This case isolates the local pause policy from the upstream binding check.
  await page.route('**/' + path + 'knowledge', r => r.fulfill({
    json: { state: 'active', available: true, model: true },
  }), { times: 1 })
  await action('knowledgeAsk').click()
  await expect(page.locator('#message')).toContainText('暂停')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  const systemCalls = []
  const watchScope = req => {
    if (new URL(req.url()).pathname.startsWith('/vibe/api/systems/')) systemCalls.push(req.url())
  }
  page.on('request', watchScope)
  await nav('Skills 管理')
  await expect(page.locator('.sk-title h2').first()).toHaveText('平台默认 · Skills')
  await expect(system).toHaveCount(0)
  await expect(action('knowledgeAsk')).toHaveCount(0)
  await expect(page.locator('#account .who')).not.toContainText('试点验收')
  await page.locator('[data-action=methodConfigure][data-id=req]').click()
  await expect(page.locator('dialog[open]')).toContainText('平台默认')
  await page.keyboard.press('Escape')
  page.off('request', watchScope)
  assert.deepEqual(systemCalls, [])
  console.log('PASS platform Skills show no system context and make no scoped requests')
  await page.getByRole('button', { name: '系统专属', exact: true }).click()
  await expect(system).toHaveValue('')
  await expect(action('skillUpload')).toHaveCount(0)
  await expect(system.locator('option[value="' + other.id + '"]')).toHaveCount(0)
  await system.selectOption(String(id))
  await expect(page.locator('.sk-title h2').first()).toContainText('试点验收')
  for (const trigger of [action('skillUpload').first(), action('skillUpload').last()]) {
    await trigger.click()
    await expect(page.locator('dialog[open]')).toContainText('试点验收（QAUI）')
    await page.keyboard.press('Escape')
  }
  await action('skillScope').first().click()
  await expect(page.locator('.sk-title h2').first()).toContainText('平台默认')
  await expect(system).toHaveCount(0)
  await action('skillScope').nth(1).click()
  await expect(system).toHaveValue('')
  await expect(action('skillUpload')).toHaveCount(0)
  await system.selectOption(String(id))
  await expect(rows).toHaveCount(5)
  await expect(action('skillScope').nth(1)).toHaveAttribute('aria-pressed', 'true')
  const platformBefore = await api('skills')
  for (const [index, item] of items.entries()) {
    const row = rows.nth(index)
    await expect(row.locator('button')).toHaveText(['查看', '下载', '上传'])
    await row.getByText('查看').click()
    await expect(page.getByLabel('文件正文')).toHaveJSProperty('readOnly', true)
    await page.keyboard.press('Escape')
    const [download] = await Promise.all([page.waitForEvent('download'), row.getByText('下载').click()])
    assert.equal(download.suggestedFilename(), item.name + '.zip')
    await row.getByText('上传').click()
    await page.locator('dialog input[type=file]').setInputFiles(await download.path())
    await page.getByRole('button', { name: '确认上传' }).click()
    await expect(row.locator('.sk-version')).toHaveText('系统专属')
  }
  const updated = await api(path + 'skills')
  assert.ok(updated.items.every(item => item.custom))
  assert.equal(updated.drafts.length, 5)
  assert.deepEqual(await api('skills'), platformBefore)
  console.log('PASS five independent read-only views, downloads and atomic system uploads')
  // Upload standard Skill packages and configure the system's ordered methods.
  const pack = async key => {
    const zip = new ZipFile()
    zip.addBuffer(Buffer.from('---\nname: ' + key + '\ndescription: Test professional method\n---\nReview the confirmed facts.\n'), 'SKILL.md')
    const chunks = []
    const ready = new Promise((resolve, reject) => {
      zip.outputStream.on('data', chunk => chunks.push(chunk))
      zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
      zip.outputStream.on('error', reject)
    })
    zip.end()
    return ready
  }
  for (const key of ['review-method', 'explore-method']) {
    await page.locator('[data-action=methodUpload][data-id=new]').click()
    await page.locator('dialog input[type=file]').setInputFiles({ name: key + '.zip', mimeType: 'application/zip', buffer: await pack(key) })
    await page.getByRole('button', { name: '确认上传' }).click()
    await expect(action('methodView')).toHaveCount(key === 'review-method' ? 1 : 2)
  }
  await page.locator('[data-action=methodConfigure][data-id=req]').click()
  for (const key of ['review-method', 'explore-method']) {
    await page.getByRole('button', {name:'添加 '+key}).click()
    await expect(page.getByRole('group',{name:key+' 执行方式'}).getByText('必选')).toHaveAttribute('aria-pressed','true')
  }
  await page.getByRole('group',{name:'review-method 执行方式'}).getByText('可选').click()
  await page.locator('dialog [data-index="1"] [data-move="-1"]').click()
  await page.getByRole('button', { name: '保存组合' }).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  const composition = await api(path + 'compositions/req')
  assert.deepEqual(composition.items.map(({ key, required }) => ({ key, required })), [
    { key: 'explore-method', required: true },
    { key: 'review-method', required: false },
  ])
  await page.locator('[data-action=methodConfigure][data-id=req]').click()
  await page.getByRole('button', { name: '恢复平台组合' }).click()
  await page.getByRole('button', { name: '保存组合' }).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  assert.equal((await api(path + 'compositions/req')).source, 'platform')
  console.log('PASS professional Skill upload, ordered required/optional composition and inheritance')
  await action('skillScope').first().click()
  await expect(system).toHaveCount(0)
  await page.locator('[data-action=methodUpload][data-id=new]').click()
  await page.locator('dialog input[type=file]').setInputFiles({ name: 'brainstorming.zip', mimeType: 'application/zip', buffer: await pack('brainstorming') })
  await page.getByRole('button', { name: '确认上传' }).click()
  await expect(action('methodView')).toHaveCount(1)
  const reqButton = page.locator('[data-action=methodConfigure][data-id=req]')
  await reqButton.click()
  await page.getByRole('button',{name:'添加 brainstorming'}).click()
  await page.getByRole('button', { name: '保存组合' }).click()
  await expect(page.locator('.method-row').filter({has:reqButton})).toContainText('brainstorming · 必选')
  assert.deepEqual((await api('compositions/req')).items.map(i => i.key), ['brainstorming'])
  await reqButton.click()
  await expect(page.getByRole('group',{name:'brainstorming 执行方式'}).getByText('必选')).toHaveAttribute('aria-pressed','true')
  await expect(page.getByText('已添加全部 Skill')).toBeVisible()
  await page.getByRole('button',{name:'移除 brainstorming'}).click()
  await expect(page.locator('dialog [data-note]')).toContainText('未保存')
  await page.getByRole('button',{name:'添加 brainstorming'}).click()
  await expect(page.locator('dialog')).not.toHaveAttribute('data-dirty','1')
  await page.keyboard.press('Escape')
  await action('skillScope').nth(1).click()
  await expect(system).toHaveValue('')
  await system.selectOption(String(id))
  await expect(page.locator('.method-chip').filter({hasText:'brainstorming · 必选'})).toBeVisible()
  console.log('PASS platform selection saves immediately, reopens and is inherited by system')
  await system.selectOption(String(other.id))
  await expect(page.locator('#workspace')).toContainText('系统专属 Skills 暂不可用')
  await expect(action('skillUpload')).toHaveCount(0)
  await system.selectOption(String(id))
  await expect(rows).toHaveCount(5)
  const tab = name => page.getByRole('button', { name, exact: true }).first().click()
  const publish = async () => {
    await page.locator('.sk-ack input').check()
    await tab('确认发布')
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await expect(page.locator('#app')).toHaveJSProperty('inert', false)
  }
  await tab('编辑问答指令')
  await expect(page.locator('dialog select[name=allowModel]')).toHaveCount(0)
  await page.locator('dialog textarea[name=opening]').fill('测试问答指令')
  await publish()
  assert.equal((await api(path + 'policies/qa')).config.allowModel, false)
  await page.route('**/' + path + 'skill-runs', r => r.abort(), { times: 1 })
  await action('skillReload').first().click()
  await page.locator('.sk-trials').getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.sk-trials [role=status]')).toHaveCount(0)
  await nav('系统管理')
  await tab('企业知识库')
  await fail('policies', 503)
  await tab('AI 使用授权')
  await expect(page.locator('#refresh-failed')).toContainText('503')
  await page.locator('#refresh-failed button').click()
  await expect(action('skillPolicy')).toHaveCount(6)
  await action('skillPolicy').nth(2).click()
  await expect(page.locator('dialog[open]')).not.toContainText(/Token|计划模型|命中段数|自动修订/i)
  await page.locator('dialog select[name=allowModel]').selectOption('false')
  await publish()
  assert.deepEqual((await api(path + 'policies/devDesign')).config, { allowModel: false })
  await action('skillPolicy').last().click()
  await page.locator('#policy-version').selectOption('base')
  await publish()
  const qa = (await api(path + 'policies/qa')).config
  assert.equal(qa.opening, '测试问答指令')
  assert.equal(qa.allowModel, true)
  await tab('业务字典')
  await expect(action('mcpEdit')).toBeVisible()
  await tab('AI 运行记录')
  await expect(action('skillPolicy')).toHaveCount(0)
  await expect(runHistory).toBeVisible()
  console.log('PASS separate Skills, QA instructions, knowledge access, dictionary and monitoring')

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
  await runHistory.getByRole('button', { name: '重试' }).click()
  await expect(runHistory).toContainText('最近 20 次')
  await expect(runHistory).not.toContainText('记录 #72')
  console.log('PASS partial history, independent trial history network failure and retry')

  for (const [key, status] of [['stage-runs', 403]]) {
    await fail(key, status)
    await action('skillReload').first().click()
    await expect(page.locator('#refresh-failed')).toContainText(String(status))
    await expect(page.locator('#app')).toHaveJSProperty('inert', true)
    if (status === 403) await expect(runHistory).toHaveCount(0)
    await page.locator('#refresh-failed button').click()
    await expect(page.locator('#refresh-failed')).toHaveCount(0)
    await expect(runHistory).toBeVisible()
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
