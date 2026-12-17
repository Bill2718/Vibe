import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { origin, password } from '../scripts/local-client.mjs'

// The selected requirement has a previous test report. Exercise retest without submitting another one.
export async function verifyRetest(devId, sha, expected, revoke) {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    page.setDefaultTimeout(8000)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.copied = text
          },
        },
      }),
    )
    await page.goto(origin + '/vibe/')
    const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
    await page.getByLabel('账号').fill('admin')
    await page.getByLabel('密码').fill(password)
    await click('登录')
    await click('系统测试')
    await page.locator('table').getByText('登记测试').first().click()
    const form = page.locator('dialog[open]')
    await form.getByText('系统测试助手 · 设计、执行与报告').click()
    const copy = form.locator('.copy-brief')
    assert.ok(await copy.isDisabled())
    const lookup = async () => {
      await click('检索并预览可复制依据')
      await copy.click()
      await form.getByText('已复制测试依据').waitFor()
      const text = await page.evaluate(() => window.copied)
      assert.ok(text.includes(expected) && text.includes(sha))
      assert.equal(await form.locator('.kb-prior').count(), 4)
      return text
    }
    const round = (text) => text.match(/round 为 ([a-f0-9-]+)/)[1]
    const first = await lookup()
    await form.getByLabel('参考历史报告').selectOption({ index: 1 })
    assert.ok(await copy.isDisabled())
    const second = await lookup()
    assert.notEqual(round(first), round(second))
    assert.ok(second.includes('原开发记录'))
    const data = {
      devId,
      sha,
      round: round(second),
      refs: [['K1']],
      cases: [['TC-01 权限', '首次进入', '仅显示授权工单']],
    }
    const adopt = form.locator('.adopt')
    const inspect = async (payload) => {
      await form.getByLabel('回填报告或用例 JSON').fill(JSON.stringify(payload))
      await click('预览回填')
      await form.locator('.testing-assistant [role=status]').filter({ hasText: /.+/ }).waitFor()
    }
    for (const bad of [
      { round: round(first) },
      { refs: [['K9']] },
      { refs: [] },
      { refs: [['K1', 'K1']] },
      { sha: '0'.repeat(40) },
    ]) {
      await inspect({ ...data, ...bad })
      assert.ok(await adopt.isHidden())
    }
    await inspect(data)
    await adopt.click()
    await form.locator('.undo').waitFor()
    assert.equal(await form.getByLabel('测试项编号 K1').inputValue(), 'TC-01')
    await form.locator('#notebook td').nth(1).click()
    await page.keyboard.insertText('人工观测')
    await form.getByLabel('知识关键词').fill('维修工单')
    assert.ok(await copy.isDisabled())
    assert.equal(await form.locator('.tc-links').count(), 0)
    assert.ok((await form.locator('#notebook').innerText()).includes('人工观测'))
    if (revoke) {
      await lookup()
      await revoke()
      await page.evaluate(() => {
        window.copied = ''
      })
      await copy.click()
      await form.locator('.testing-assistant [role=status]').filter({ hasText: '仅允许人工查阅' }).waitFor()
      assert.equal(await page.evaluate(() => window.copied), '')
      assert.ok(await copy.isDisabled())
      assert.ok(!(await form.getByLabel('测试依据').inputValue()).includes(expected))
    }
    console.log('PASS retest history, round, refs, adoption, manual edits and copy guard')
  } finally {
    await browser.close()
  }
}
