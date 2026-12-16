import assert from 'node:assert/strict'
import { request } from 'node:http'
import { chromium } from '@playwright/test'
import { password } from '../scripts/local-client.mjs'

const standalone = process.env.VIBE_SERVER_URL
const dsh = 'http://127.0.0.1:' + process.env.VIBE_WEB_PORT
const head = { 'X-Vibe': '1', 'Content-Type': 'application/json' }
const title = '双入口联合验收'
const body = JSON.stringify({ username: 'admin', password })
const browserOptions = { ignoreHTTPSErrors: process.env.VIBE_ENTRY_TEST_CERT === '1' }
assert.equal((await fetch(standalone + '/')).url, standalone + '/vibe/')
assert.equal((await fetch(standalone + '/vibe/api/health')).status, 200)
const wrongOrigin = await fetch(standalone + '/vibe/api/login', {
  method: 'POST',
  headers: { ...head, Origin: dsh },
  body,
})
assert.equal(wrongOrigin.status, 403)
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage({ ...browserOptions, viewport: { width: 1440, height: 900 } })
  const errors = []
  p.setDefaultTimeout(10000)
  p.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error.message)
  })
  const login = async (frame) => {
    await frame.getByLabel('账号').fill('admin')
    await frame.getByLabel('密码').fill(password)
    await frame.getByRole('button', { name: '登录', exact: true }).click()
  }
  if (process.argv[2] === 'standalone') {
    await p.goto(standalone)
    await login(p)
    await p.getByRole('button', { name: '新建系统', exact: true }).first().click()
    const dialog = p.locator('dialog')
    await dialog.locator('[name=name]').fill(title)
    await dialog.locator('[name=code]').fill('ENTRY')
    await dialog.locator('[name=description]').fill('双入口共享正式数据')
    await dialog.locator('[type=submit]').click()
    await p.locator('#system').getByRole('option', { name: title }).waitFor({ state: 'attached' })
    assert.equal((await p.request.get(standalone + '/vibe/api/me')).status(), 200)
    console.log('PASS standalone browser sign-in and create system without DSH')
  } else {
    const context = p.context()
    await context.clearCookies()
    const sharedPage = await fetch(standalone + '/vibe/app.js').then((res) => res.text())
    const pluginPage = await fetch(dsh + '/vibe/app.js').then((res) => res.text())
    assert.equal(pluginPage, sharedPage)
    const nativeLogin = await new Promise((resolve, reject) => {
      const req = request(
        dsh + '/vibe/api/login',
        {
          method: 'POST',
          headers: { ...head, Origin: dsh },
        },
        (res) => {
          res.resume()
          res.once('end', () => resolve(res))
        },
      )
      req.once('error', reject)
      req.end(body)
    })
    assert.equal(nativeLogin.statusCode, 200)
    assert.match(nativeLogin.headers['set-cookie'][0], /HttpOnly.*SameSite=Strict/)
    if (standalone.startsWith('https:')) {
      assert.match(nativeLogin.headers['set-cookie'][0], /; Secure;/)
    }
    await p.goto(dsh + '/?vibe=1')
    for (const label of ['继续', '稍后配置']) {
      const button = p.getByRole('button', { name: label, exact: true })
      await p.addLocatorHandler(button, () => button.click())
    }
    const frame = p.frameLocator('#vibe-surface')
    await login(frame)
    await frame.locator('#system').getByRole('option', { name: title }).waitFor({ state: 'attached' })
    await frame.getByRole('button', { name: '系统管理', exact: true }).click()
    await frame.getByRole('button', { name: '新建系统', exact: true }).first().click()
    const dialog = frame.locator('dialog')
    await dialog.locator('[name=name]').fill('DSH 登记')
    await dialog.locator('[name=code]').fill('FROMDSH')
    await dialog.locator('[name=description]').fill('与浏览器共用数据库')
    await dialog.locator('[type=submit]').click()
    await frame.locator('#system').getByRole('option', { name: 'DSH 登记' }).waitFor({ state: 'attached' })
    await frame.getByRole('button', { name: '返回 DSH' }).click()
    await p.locator('#vibe-surface').waitFor({ state: 'detached' })
    const browserPage = await browser.newPage(browserOptions)
    await browserPage.goto(standalone)
    await login(browserPage)
    await browserPage
      .locator('#system')
      .getByRole('option', { name: 'DSH 登记' })
      .waitFor({ state: 'attached' })
    console.log(
      'PASS DSH iframe uses the same front-end assets, reads browser writes, and writes back to the same server',
    )
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
