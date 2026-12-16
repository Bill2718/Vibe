import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { client, origin, password } from '../scripts/local-client.mjs'
const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', {
  name: '编辑冲突验证',
  code: 'T' + Date.now().toString().slice(-6),
  description: '隔离测试',
})
const root = 'systems/' + id + '/'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  const btn = (name) => p.getByRole('button', { name, exact: true }).first()
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await btn('登录').click()
  await p.getByLabel('切换系统').selectOption(String(id))
  await btn('新建需求').click()
  await btn('需求分析').click()
  const title = p.getByLabel('需求标题', { exact: true })
  const question = p.getByLabel('描述需求或回答问题')
  let fail = false
  await p.route('**/analysis/verify', (r) => r.fulfill({ json: { ok: true } }))
  await p.route('**/analysis', (r) =>
    fail
      ? r.fulfill({ status: 502, json: { error: 'DeepSeek 异常' } })
      : r.fulfill({
          json: {
            session: 'test',
            ticket: 'test',
            status: 'unverified',
            questions: [],
            warnings: [],
            coverage: [],
            findings: [],
            suggestions: [
              { target: 'title', after: '候选标题' },
              { target: 'detail', after: '未采用的正文' },
            ],
          },
        }),
  )
  await question.fill('给出标题')
  await btn('生成建议').click()
  await btn('采用').click()
  await p.getByText('已采用建议，可继续编辑。').waitFor()
  assert.equal(await title.inputValue(), '候选标题')
  assert.doesNotMatch(await p.locator('.bn-editor').innerText(), /未采用/)
  await btn('撤销采用').click()
  assert.equal(await title.inputValue(), '')
  await question.fill('再次生成')
  await btn('生成建议').click()
  await btn('全部采用').waitFor()
  await title.fill('人工填写')
  await btn('全部采用').click()
  await p.getByText(/正文已变更/).waitFor()
  assert.equal(await title.inputValue(), '人工填写')
  await btn('放弃建议').click()
  fail = true
  await question.fill('异常')
  await btn('生成建议').click()
  await p.getByText('DeepSeek 异常').waitFor()
  assert.equal(await title.inputValue(), '人工填写')
  assert.equal((await api(root + 'records')).length, 0)
  console.log(
    'PASS fixed responses: partial adoption, undo, conflict, discard, model failure, no automatic records',
  )
} finally {
  await browser.close()
}
