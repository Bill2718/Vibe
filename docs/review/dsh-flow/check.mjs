import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'

const browser = await chromium.launch()
try {
  for (const width of [1440, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(new URL('index.html', import.meta.url).href)
    const click = async label => {
      const primary = page.locator('.primary')
      assert.ok((await primary.innerText()).includes(label), label)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await primary.click()
    }
    for (const step of ['回答','采用','提交需求','生成方案','采用','提交方案','进入项目']) await click(step)
    await page.getByText('模拟评审阻断').click()
    await click('修订并重新评审')
    await page.getByText('模拟需求升版').click()
    await click('保留 V1')
    await page.locator('nav button').first().click()
    assert.match(await page.locator('article').innerText(), /需求 V1/)
    await click('返回当前任务')
    for (const step of ['采用','提交开发设计','确认 V1','确认本地','模拟同步','回填','登记开发']) await click(step)
    assert.match(await page.locator('article').innerText(), /尚未验证/)
    await click('重新演练')
    await page.getByText('尚未提交', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log(width, 'OK')
    await page.close()
  }
} finally {
  await browser.close()
}
