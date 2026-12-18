import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from '@playwright/test'
import { client, password, origin } from '../scripts/local-client.mjs'
import graph from './fixtures/ua-procurement.json' with { type: 'json' }

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'FIRSTDELIVERY', name: '采购图谱验收', description: '' })
const root = 'systems/' + sid + '/'
await admin(root + 'manage/bind', { source: 'https://example.invalid/purchase.git', branch: 'main' })
const pass = randomUUID()
const { id: uid } = await admin('users', { username: 'reqfirstweb', name: '需求用户', password: pass })
await admin(root + 'manage/member', { uid, roles: ['req'] })
const builder = client()
const builderPass = randomUUID()
const { id: builderId } = await admin('users', { username: 'graphbuilder', name: '建库人员', password: builderPass })
await admin(root + 'manage/member', { uid: builderId, roles: ['dev'] })
await builder('login', { username: 'graphbuilder', password: builderPass })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  async function open(username, password, session) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
    page.setDefaultTimeout(6000)
    if (username !== 'reqfirstweb')
      await page.route('**/vibe/api/me', async (route) => {
        const response = await route.fetch()
        if (!response.ok()) return route.fulfill({ response })
        const headers = response.headers()
        if (session) headers['x-vibe-desktop-session'] = session
        await route.fulfill({ response, headers, json: { ...(await response.json()), localGit: session !== 'ready' } })
      })
    await page.goto(origin + '/vibe/')
    await page.getByLabel('账号').fill(username)
    await page.getByLabel('密码').fill(password)
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    await click('登录')
    await page.locator('#system').selectOption(String(sid))
    await click('系统管理')

    return { page, click }
  }
  const manager = await open('admin', password, 'ready')
  await manager.page.getByRole('heading', { name: '系统初始化' }).waitFor()
  await manager.click('指定知识库管理员')
  await manager.page.locator('dialog [name=ownerId]').selectOption(String(builderId))
  await manager.page.locator('dialog [type=submit]').click()
  await manager.page.getByText('待初始化', { exact: true }).waitFor()
  assert.equal(await manager.page.locator('[data-graph-action=directory]').count(), 0)
  await manager.page.getByText(/当前账号不是知识库管理员/).waitFor()
  const missing = await open('graphbuilder', builderPass, 'missing')
  await missing.page.getByText(/未识别到 DSH 桌面会话/).waitFor()
  await missing.click('配置本地目录')
  await missing.page.getByRole('dialog', {name:'在桌面插件中继续'}).waitFor()
  await missing.click('知道了')
  const owner = await open('graphbuilder', builderPass, 'ready')
  await owner.page.getByRole('heading', { name: '系统初始化' }).waitFor()
  for (const name of ['配置成员与角色', '绑定代码仓库', '管理仓库', '移交管理员', '编辑档案'])
    assert.equal(await owner.page.getByRole('button', { name, exact: true }).count(), 0)
  await owner.page.getByRole('button', { name: '配置本地目录' }).waitFor()
  await owner.click('查看系统知识库')
  await owner.page.getByRole('button', { name: '配置本地目录' }).waitFor()
  await owner.click('系统档案')
  await admin(root + 'manage/member', { uid: builderId, roles: ['req'] })
  const revoked = await open('graphbuilder', builderPass)
  await revoked.page.getByText(/同步需要技术或管理角色/).waitFor()
  assert.equal(await revoked.page.locator('[data-graph-action=directory]').count(), 0)
  const binding = randomUUID()
  const {modeRevision} = await admin(root + 'graph')
  await builder(root + 'graph/mode', {mode:'local', binding, modeRevision}, 403)
  await admin(root + 'manage/member', { uid: builderId, roles: ['dev'] })
  const directoryCalls = []
  const directory = 'C:\\代码目录\\.ua'
  await owner.page.route('**/local/graph-directory', async (route) => {
    const request = route.request().postDataJSON()
    directoryCalls.push(request.action)
    if (request.action === 'read') return route.fulfill({json: {directory:null,bound:false}})
    assert.equal(request.directory, directory)
    const {modeRevision} = await admin(root + 'graph')
    await builder(root + 'graph/mode', {mode:'local', binding, modeRevision})
    await route.fulfill({json: {directory,bound:true}})
  })
  await owner.click('配置本地目录')
  await owner.page.getByLabel('本地目录').fill(directory)
  await owner.click('保存并检查更新')
  await owner.page.getByText(/等待知识库管理员登录/).waitFor()
  assert.deepEqual(directoryCalls, ['read', 'save'])
  const { job } = await builder('graph-agent/claim', { sid, binding })
  const data = { sid, lease: job.lease, binding }
  const target = 'graph-agent/jobs/' + job.id + '/'
  await builder(target + 'upload', { ...data, graph, sha: 'c'.repeat(40), digest:'a'.repeat(64)+':'+ 'b'.repeat(64) })
  await builder(target + 'complete', { ...data, unchanged: false })
  const { page, click } = await open('reqfirstweb', pass)
  await click('系统知识库')
  await page.getByText('可用 · V1', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '代码仓库' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '移交管理员' }).count(), 0)
  await click('检查更新')
  await page.waitForFunction(() => !document.querySelector('[data-graph-action=update]')?.disabled)
  await click('更新记录')
  await page
    .locator('.graph-history')
    .getByText(/手动更新/)
    .waitFor()
  assert.equal((await admin(root + 'graph')).job.status, 'queued')
  assert.equal((await builder('graph-agent/claim', { sid, binding })).job.trigger, 'update')
  await click('新建需求')
  await page.locator('dialog [name=title], #workspace [name=title]').first().waitFor()
  const requirement = await admin(root + 'records', {
    kind: 'req',
    base: 0,
    content: {
      title: '首条需求交接',
      background: '',
      goal: '',
      detail: '支持撤回申请',
      cases: [],
      notes: '',
    },
  })
  const designer = await open('admin', password)
  await designer.click('需求管理')
  await designer.page
    .getByRole('button', { name: /FIRSTDELIVERY-0*1/ })
    .first()
    .click()
  await designer.click('AI 新建方案')
  await designer.page.getByRole('dialog', {name:'在桌面插件中继续'}).waitFor()
  await designer.click('知道了')
  await designer.click('开始方案设计')
  const basis = designer.page.locator('dialog [name=parent], #workspace [name=parent]').first()
  await basis.waitFor()
  assert.equal(await basis.inputValue(), String(requirement.id))
  console.log(
    'PASS setup checklist, administrator directory configuration, member update and first requirement',
  )
} finally {
  await browser.close()
}
