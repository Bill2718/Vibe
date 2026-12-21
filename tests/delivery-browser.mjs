import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { origin } from '../scripts/local-client.mjs'
import { prepareDelivery } from '../plugin/delivery.mjs'

// Chrome talks to the actual API. Intercept only the DSH-local transport.
export async function checkDeliveryBrowser(actor, options) {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await page.route('**/vibe/api/me', async (route) => {
      const response = await route.fetch()
      if (!response.ok()) return route.fulfill({ response })
      return route.fulfill({ response, json: { ...(await response.json()), localGit: true } })
    })
    let result
    await page.route('**/local/delivery/**', async (route) => {
      const request = route.request()
      assert.ok(request.url().endsWith('/' + options.recordId + '/' + options.action))
      if (options.action === 'push') assert.equal(request.postDataJSON().confirm, true)
      result = await prepareDelivery(options)
      await route.fulfill({ json: { sha: result.sha } })
    })
    await page.goto(origin + '/vibe/')
    await page.getByLabel('账号').fill(actor.username)
    await page.getByLabel('密码').fill(actor.password)
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    await click('登录')
    await page.locator('#system').selectOption(String(options.sid))
    await page.locator('nav').getByText('系统测试').click()
    await page
      .locator('table [data-action=detail][data-id="' + options.recordId + '"]')
      .first()
      .click()
    if (options.action === 'push') {
      await click('交付测试')
      await page.getByText(/目标仓库 https:/).waitFor()
      await click('确认推送')
      await page.getByText('已交付，待测试端核对', { exact: true }).waitFor()
    } else {
      await click('核对测试提交')
      await page.getByText('测试端已独立核对提交', { exact: true }).waitFor()
      await page.getByText('若包含可直接使用的交付文件，请先测试原件，再另行构建作对照。', { exact: true }).waitFor()
      await click('开始测试')
      const parent = page.locator('dialog[open] select[name=parent]')
      await parent.waitFor()
      assert.equal(await parent.inputValue(), String(options.recordId))
    }
    assert.ok(result)
    return result
  } finally {
    await browser.close()
  }
}
