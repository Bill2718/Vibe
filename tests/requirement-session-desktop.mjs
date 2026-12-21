import { readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { client, password, home } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { name: '设备运维演练', code: 'EAM', description: '管理工单列表' })
const root = 'systems/' + id
const versions = async () => (await api(root + '/board/requirements/1')).records
const read = async (record) => (await api(root + '/board/records/' + record.id)).content
const url = process.env.VIBE_SERVER_URL
const saved = join(process.env.DSH_HOME, 'profiles/desktop/.vibe/server-url')
const env = { ...process.env }
for (const key of [
  'VIBE_SERVER_URL',
  'VIBE_HOME',
  'VIBE_SESSIONS',
  'VIBE_ANALYSIS',
  'VIBE_PORT',
  'VIBE_WEB_PORT',
])
  delete env[key]
let app, page, frame
async function launch() {
  app = await _electron.launch({
    timeout: 90000,
    executablePath: process.env.VIBE_DESKTOP,
    args: ['--user-data-dir=' + home + '/electron'],
    env,
  })
  page = await app.firstWindow({ timeout: 90000 })
  page.setDefaultTimeout(15000)
  frame = page.frameLocator('#vibe-surface')
}
async function stop() {
  const timeout = setTimeout(() => app.process().kill('SIGKILL'), 12000)
  try {
    await app.close()
  } finally {
    clearTimeout(timeout)
  }
}
await launch()
const open = async () => page.getByText('Vibe 工作台', { exact: true }).first().click()
const capture = async (name) => {
  await page.screenshot({ path: '.local/requirement-session-screens/' + name + '.png' })
}
const start = async (label) => {
  await frame.getByRole('button', { name:label, exact:true }).first().click()
  await page.locator('#vibe-surface').waitFor({ state: 'detached' })
  await turn(1)
}
const turn = async (n) => {
  await expect(page.locator('body')).toContainText(new RegExp(n + '\\s*轮\\s*\\d+\\s*步'), { timeout: 90000 })
  // A turn counter advances on admission, before the streamed preview has finished.
  await expect
    .poll(
      async () => {
        const text = await page.locator('body').innerText()
        return text.match(/用量\s*[0-9.]+[KM]?\s*tok/g)?.length ?? 0
      },
      { timeout: 90000 },
    )
    .toBeGreaterThanOrEqual(n)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 15000 })
}
async function say(text, n) {
  const box = page.locator('[data-composer-input=true]').last()
  await box.fill(text)
  await box.press('Enter')
  await turn(n)
}
async function receipt(n) {
  await expect
    .poll(
      async () => {
        const rows = await api(root + '/board/records')
        return rows.records.find((r) => r[2] === 'req')?.[3]
      },
      { timeout: 60000 },
    )
    .toBe(n)
  await expect(page.locator('body')).toContainText(/EAM-0001/, { timeout: 30000 })
}
try {
  const address = page.locator('#vibe-address')
  await address.waitFor({ timeout: 90000 })
  await capture('00-setup')
  await page.getByText('稍后设置', { exact: true }).click()
  await open()
  const save = () => page.getByText('保存并连接', { exact: true }).click()
  await address.fill('http://vibe.example.com/admin')
  await page.getByText(/HTTP 会明文传输/).waitFor()
  await save()
  await page.getByText(/请输入完整的 HTTP 或 HTTPS 服务地址/).waitFor()
  await capture('00-invalid')
  assert.equal(existsSync(saved), false)
  await address.fill(url + '/vibe/')
  await save()
  await frame.getByLabel('账号').waitFor()
  assert.equal(readFileSync(saved, 'utf8').trim(), url)
  assert.equal(statSync(saved).mode & 0o777, 0o600)
  await capture('00-login')
  console.log('PASS automatic setup, dismiss, rejection, normalization, persisted connection without flags')
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  await start('AI 新建需求')
  await say(
    '直接生成草稿，标题必须是“工单列表筛选”。维修员找单太慢，目标快速定位待办。仅工单列表，从菜单进入显示待接单，选择全部显示所有状态。分别验收这两项。',
    2,
  )
  await expect(page.locator('body')).toContainText('验收标准', { timeout: 60000 })
  assert.equal((await api(root + '/board/records')).records.length, 0)
  await capture('01-draft')
  await say('提交需求', 3)
  await receipt(1)
  const v1 = await read((await versions())[0])
  assert.equal(v1.title, '工单列表筛选')
  assert.ok(v1.doc.blocks.find((b) => b.type === 'table').content.rows.length >= 3)
  await capture('02-submitted')
  console.log('PASS native Desktop create, draft only, V1 read-back')
  await open()
  await frame.getByText(v1.title, { exact: true }).first().waitFor()
  await capture('03-board')
  await start('AI 编辑需求')
  const oldText = v1.doc.blocks[5].content[0].text
  await say(
    '只修改标题为“工单状态筛选”，并在详细需求那段末尾加上“筛选不修改工单。”，其余文字和表格保持原样，直接出稿。',
    2,
  )
  await expect(page.locator('body')).toContainText('验收标准', { timeout: 60000 })
  assert.equal((await versions()).length, 1)
  await capture('04-edit')
  await say('提交需求', 3)
  await receipt(2)
  await expect(page.locator('body')).toContainText(/V\s*2|版本.{0,5}2/, { timeout: 30000 })
  await capture('05-receipt')
  const rows = await versions()
  assert.deepEqual(
    rows.map((r) => r.version),
    [2, 1],
  )
  assert.deepEqual(await read(rows[1]), v1)
  const v2 = await read(rows[0])
  assert.equal(v2.title, '工单状态筛选')
  assert.equal(v2.doc.blocks[5].content[0].text.replace(/\s*筛选不修改工单。$/, ''), oldText)
  assert.match(v2.doc.blocks[5].content[0].text, /筛选不修改工单。$/)
  v2.doc.blocks[5] = v1.doc.blocks[5]
  assert.deepEqual(v2.doc, v1.doc)
  console.log('PASS native Desktop edit, immutable V1, exact V2, same AC table')
  await say('提交需求', 4)
  assert.equal((await versions()).length, 2)
  await open()
  await frame.getByText(v2.title, { exact: true }).first().click()
  await frame
    .getByText(/筛选不修改工单/)
    .first()
    .waitFor()
  await capture('06-detail')
  console.log('PASS duplicate submission and Vibe detail')
  await frame.getByLabel('返回 DSH').click()
  await page.getByText('新会话', { exact: true }).first().click()
  await page.getByText('探索未至之境', { exact: true }).first().waitFor()
  await say('连接 Vibe，请查询我在 EAM 提出的需求，列出名称和版本。', 1)
  await expect(page.locator('body')).toContainText('工单状态筛选', { timeout: 45000 })
  await capture('07-query')
  await say('Vibe 编辑需求 EAM-0001，仅把标题改为“工单列表状态筛选”，别的内容全部原样保留，直接出稿。', 2)
  await expect(page.locator('body')).toContainText('验收标准', { timeout: 45000 })
  await say('提交需求', 3)
  await receipt(3)
  const v3 = await read((await versions())[0])
  assert.equal(v3.title, '工单列表状态筛选')
  assert.deepEqual(v3.doc, (await read(rows[0])).doc)
  await expect(page.locator('body')).toContainText(/V\s*3|版本.{0,5}3/, { timeout: 30000 })
  await capture('08-direct')
  console.log('PASS ordinary DSH conversation, my requirements and V3 title-only change')
  await page.getByRole('button', { name: 'Vibe 服务设置', exact: true }).click()
  const second = 'http://127.0.0.1:' + process.env.VIBE_SECOND_PORT
  await address.fill(second)
  await save()
  await frame.getByLabel('账号').waitFor()
  const secondPassword = readFileSync(join(home, 'second/access.txt'), 'utf8').trim().split(' ').pop()
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(secondPassword)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  await frame.getByRole('button', { name: '新建系统', exact: true }).first().waitFor()
  await capture('08-second')
  await frame.getByLabel('返回 DSH').click()
  await page.getByRole('button', { name: 'Vibe 服务设置', exact: true }).click()
  await expect(address).toHaveValue(second)
  await address.fill(url)
  await save()
  await frame.getByLabel('账号').waitFor()
  assert.equal((await versions()).length, 3)
  console.log('PASS second server, separate credentials, login required after switching back')
  await stop()
  await launch()
  await page.getByRole('button', { name: 'Vibe 工作台', exact: true }).waitFor({ timeout: 90000 })
  await page.getByRole('button', { name: 'Vibe 服务设置', exact: true }).click()
  await expect(page.locator('#vibe-address')).toHaveValue(url)
  await capture('09-settings')
  await page.locator('#vibe-address').fill('http://127.0.0.1:1')
  await save()
  await page.getByText(/无法连接/).waitFor()
  assert.equal(readFileSync(saved, 'utf8').trim(), url)
  await page.getByText('返回 DSH', { exact: true }).click()
  await open()
  await frame.getByLabel('账号').waitFor()
  console.log('PASS restart, edit, failed change retained prior connection')
} catch (error) {
  await capture('failure')
  console.error((await page.locator('body').innerText()).slice(-450))
  throw error
} finally {
  await stop()
}
