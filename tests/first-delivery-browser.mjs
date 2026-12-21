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
  await click('企业知识库')
  await page.getByLabel('知识库名称').fill('采购知识')
  await click('保存配置')
  await page.getByText('知识库配置已保存',{exact:false}).first().waitFor()
  assert.equal((await admin(root+'manage/knowledge')).name,'采购知识')
  assert.equal(await page.getByLabel('服务器地址').count(),0)
  assert.equal(await page.getByLabel('登录密码').count(),0)
  await page.setViewportSize({ width:390, height:844 })
  assert.ok(await page.getByLabel('知识库名称').isVisible())
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const member = await open('reqfirstweb',pass)
  await member.click('企业知识库')
  await member.page.getByText('采购知识',{exact:true}).waitFor()
  assert.equal(await member.page.getByRole('button',{name:'保存配置'}).count(),0)
  await page.getByLabel('知识库名称').fill('')
  await click('保存配置')
  await page.waitForFunction(()=>document.querySelector('#knowledge-config-form input')?.value === '')
  assert.equal((await admin(root+'manage/knowledge')).name,'')
  console.log('PASS simplified enterprise knowledge configuration, hidden password, change and unbind, member read-only')
} finally {
  await browser.close()
}
