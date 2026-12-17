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
const browser = await chromium.launch({ channel: 'chrome' })
try {
  async function open(username, password) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
    page.setDefaultTimeout(6000)
    if (username === 'admin')
      await page.route('**/vibe/api/me', async (route) => {
        const response = await route.fetch()
        if (!response.ok()) return route.fulfill({ response })
        await route.fulfill({ response, json: { ...(await response.json()), localGit: true } })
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
  const owner = await open('admin', password)
  await owner.page.getByRole('heading', { name: '系统初始化' }).waitFor()
  await owner.click('指定知识库管理员')
  await owner.page.locator('dialog [name=ownerId]').selectOption('1')
  await owner.page.locator('dialog [type=submit]').click()
  await owner.page.getByText('待初始化', { exact: true }).waitFor()
  const environmentCalls = []
  await owner.page.route('**/local/graph-environment', async (route) => {
    environmentCalls.push(route.request().method())
    await route.fulfill({
      json: {
        ready: true,
        engine: '测试模型',
        checks: [{ name: 'UA', ok: true, detail: '已安装' }],
      },
    })
  })
  await owner.click('下载代码并初始化')
  await owner.page.getByText(/测试模型/).waitFor()
  await owner.click('确认并初始化')
  await owner.page.getByText(/等待知识库管理员登录/).waitFor()
  assert.deepEqual(environmentCalls, ['GET', 'POST'])
  const { job } = await admin('graph-agent/claim', { sid })
  const data = { sid, lease: job.lease }
  const target = 'graph-agent/jobs/' + job.id + '/'
  await admin(target + 'upload', { ...data, graph, sha: 'c'.repeat(40) })
  await admin(target + 'complete', { ...data, unchanged: false })
  const { page, click } = await open('reqfirstweb', pass)
  await click('系统知识库')
  await page.getByText('可用 · V1', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '代码仓库' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '移交管理员' }).count(), 0)
  await click('立即更新')
  await page.waitForFunction(() => !document.querySelector('[data-graph-action=update]')?.disabled)
  await click('更新记录')
  await page
    .locator('.graph-history')
    .getByText(/手动更新/)
    .waitFor()
  assert.equal((await admin(root + 'graph')).job.status, 'queued')
  assert.equal((await admin('graph-agent/claim', { sid })).job.trigger, 'update')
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
  await designer.click('开始方案设计')
  const basis = designer.page.locator('dialog [name=parent], #workspace [name=parent]').first()
  await basis.waitFor()
  assert.equal(await basis.inputValue(), String(requirement.id))
  console.log(
    'PASS setup checklist, administrator preflight and confirmation, member update and first requirement',
  )
} finally {
  await browser.close()
}
