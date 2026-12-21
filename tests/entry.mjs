import assert from 'node:assert/strict'
import { request } from 'node:http'
import { chromium } from '@playwright/test'
import { openWorkbench, password } from '../scripts/local-client.mjs'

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
    const me = await (await p.request.get(standalone + '/vibe/api/me')).json()
    assert.equal(me.localGit, false)
    const endpoint = standalone + '/vibe/api/systems/' + me.systems[0].id
    const send = async (path, data) => {
      const response = await p.request.post(endpoint + path, {
        headers: { ...head, Origin: standalone },
        data,
      })
      assert.equal(response.status(), 200)
      return response.json()
    }
    const { bindingId } = await send('/manage/bind', {
      source: 'https://example.invalid/team.git',
      branch: 'main',
    })
    const r = await send('/records', {
      kind: 'req',
      base: 0,
      content: { title: '浏览器登记', detail: '登记提交', notes: '', cases: [], goal: '', background: '' },
    })
    await send('/records', {
      kind: 'design',
      num: r.num,
      base: 0,
      parent: r.id,
      content: { business: '手填', technical: '', ui: '', tasks: '', verify: '' },
    })
    await p.reload()
    const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
    await click('系统管理')
    await click('代码仓库')
    await p.getByText(/请打开 DSH 桌面插件/).waitFor()
    assert.equal(await p.getByRole('button', { name: '下载代码' }).count(), 0)
    assert.equal(await p.getByRole('button', { name: '同步代码' }).count(), 0)
    const gitRequests = []
    p.on('request', req => { if (req.url().includes('/local/')) gitRequests.push(req.method()) })
    await click('查看 DSH 操作步骤')
    const guide = p.getByRole('dialog', { name: '在桌面插件中继续' })
    assert.ok((await guide.innerText()).includes(title + ' › 系统管理 › 代码仓库 › 选择目录或同步代码'))
    await guide.getByRole('button', { name: '知道了' }).click()
    assert.deepEqual(gitRequests, [])
    await click('添加仓库')
    await dialog.locator('[name=name]').fill('前端')
    await dialog.locator('[name=source]').fill('http://git.internal:8080/team/web.git')
    await dialog.locator('[name=branch]').fill('release')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({ state: 'hidden' })
    const front = p.locator('.repo-item').filter({hasText:'前端'})
    await front.waitFor()
    const frontend = await front.getAttribute('data-binding')
    assert.ok(frontend && frontend !== bindingId)
    assert.equal(await p.locator('[data-action=analysisScope]').count(),0)
    const ranges = await (await p.request.get(endpoint + '/design-session')).json()
    assert.deepEqual(ranges.repositories.map(r => r.directories), [[], []])
    await p.getByText('https://example.invalid/team.git', { exact:false }).first().waitFor()
    await click('代码开发')
    await click('开发设计')
    await p.locator('table').getByRole('button', { name: '创建开发设计' }).click()
    await dialog.locator('#notebook .bn-editor p').first().click()
    await p.keyboard.insertText('浏览器编写详细设计，DSH 查阅')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({ state: 'hidden' })
    await click('开发记录')
    // Switch repositories while the reference document is still loading.
    let releaseBasis
    const basis = new Promise(resolve => { releaseBasis = resolve })
    await p.route('**/board/records/*', async route => {
      await basis
      await route.continue()
    })
    const loading = p.waitForRequest('**/board/records/*')
    await p.locator('table').getByRole('button', { name: '登记开发', exact: true }).first().click()
    await loading
    try {
      assert.equal(await dialog.locator('[name=repository]').inputValue(), bindingId)
      await dialog.locator('input[name=sha]').fill('b'.repeat(40))
      await dialog.locator('[name=repository]').selectOption(frontend)
      assert.equal(await dialog.locator('input[name=sha]').inputValue(), '')
    } finally {
      releaseBasis()
    }
    await dialog.locator('#source h2').first().waitFor()
    await p.unroute('**/board/records/*')
    assert.equal(await dialog.locator('[name=repository]').inputValue(), frontend)
    assert.equal(await dialog.locator('input[name=sha]').inputValue(), '')
    await dialog.locator('input[name=sha]').fill('a'.repeat(40))
    await dialog.locator('[name=changes]').fill('浏览器登记验证')
    await dialog.locator('[name=self]').fill('测试通过')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({ state: 'hidden' })
    const [row, detail] = await (await p.request.get(endpoint + '/records')).json()
    assert.equal(detail.kind, 'devDesign')
    assert.equal(row.parent, detail.id)
    assert.equal(row.content.git.repoId, frontend)
    assert.equal(row.content.git.branch, 'release')
    const delivery = await (await p.request.get(endpoint + '/delivery/' + row.id)).json()
    assert.equal(delivery.repo.bindingId, frontend)
    assert.equal(row.content.git.sha, 'a'.repeat(40))
    console.log('PASS standalone browser sign-in, create system and manual SHA without local Git')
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
    await openWorkbench(p)
    for (const label of ['继续', '稍后配置']) {
      const button = p.getByRole('button', { name: label, exact: true })
      await p.addLocatorHandler(button, () => button.click())
    }
    const frame = p.frameLocator('#vibe-surface')
    await login(frame)
    await frame.locator('#system').getByRole('option', { name: title }).waitFor({ state: 'attached' })
    assert.equal(await p.locator('#vibe-surface').evaluate(el => getComputedStyle(el).webkitAppRegion), 'no-drag')
    const root = frame.locator('html')
    for (const side of ['left', 'right']) {
      await root.evaluate((el, value) => { el.dataset.windowControls = value }, side)
      for (const width of [390, 768, 961, 1280, 1440]) {
        await p.setViewportSize({ width, height: 800 })
        const geometry = await root.evaluate(el => {
          const rect = selector => el.querySelector(selector).getBoundingClientRect()
          const nav = el.querySelector('nav')
          return {
            left: rect('.brand').left,
            right: innerWidth - rect('.dsh-return').right,
            top: Math.min(rect('.brand').top, rect('.dsh-return').top),
            overflow: nav.scrollWidth - nav.clientWidth,
          }
        })
        assert.ok(geometry.top >= 40 || (side === 'left' ? geometry.left >= 100 : geometry.right >= 164))
        if (width >= 768) assert.ok(geometry.overflow <= 1)
      }
    }
    await root.evaluate(el => { delete el.dataset.windowControls })
    await p.setViewportSize({ width: 1440, height: 900 })
    const menu = frame.locator('nav button')
    for (const item of await menu.all()) {
      await item.hover()
      assert.equal(await item.evaluate(el => el.matches(':hover') && getComputedStyle(el).cursor), 'pointer')
    }
    await frame.getByRole('button', { name: 'Skills 管理', exact: true }).click()
    await frame.getByRole('main', { name: 'Skills 管理' }).getByText('平台默认 · Skills', { exact: true }).waitFor()
    await frame.getByRole('button', { name: '代码开发', exact: true }).click()
    await frame.getByRole('button', { name: '开发设计', exact: true }).click()
    await frame.locator('.board.devDesign td:nth-child(4) button').click()
    await frame.locator('.paper').getByText('浏览器编写详细设计，DSH 查阅').waitFor()
    await frame.getByRole('button', { name: '返回列表', exact: true }).click()
    await frame.getByRole('button', { name: '系统管理', exact: true }).click()
    const dialog = frame.locator('dialog')
    const click = name => frame.getByRole('button', { name, exact:true }).first().click()
    await click('代码仓库')
    const picker = frame.locator('.repo-item')
    assert.equal(await picker.count(), 2)
    await click('添加仓库')
    await dialog.locator('[name=name]').fill('订单模块')
    await dialog.locator('[name=source]').fill('http://git.internal:8080/team/orders.git')
    await dialog.locator('[name=branch]').fill('develop')
    await click('保存配置')
    await dialog.waitFor({state:'hidden'})
    await frame.getByText('http://git.internal:8080/team/orders.git', {exact:true}).waitFor()
    assert.equal(await picker.count(), 3)
    await frame.getByText('http://git.internal:8080/team/web.git', {exact:true}).waitFor()
    console.log('PASS DSH Git settings add HTTP module and list three repositories')
    await click('新建系统')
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
