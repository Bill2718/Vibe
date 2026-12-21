import { fixture } from './design-session-fixture.mjs'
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
const { parent, sha, upgrade } = await fixture(
  api,
  root,
  join(process.env.DSH_HOME, 'profiles/desktop/.vibe'),
)
const app = await _electron.launch({
  timeout: 90000,
  executablePath: process.env.VIBE_DESKTOP,
  args: ['--user-data-dir=' + home + '/electron'],
  env: { ...process.env, VIBE_HOME: '' },
})
const page = await app.firstWindow({ timeout: 90000 })
page.setDefaultTimeout(20000)
const frame = page.frameLocator('#vibe-surface')
const open = async () => page.getByText('Vibe 工作台', { exact: true }).first().click({ timeout: 90000 })
const capture = async (name) => page.screenshot({ path: '.local/design-session-screens/' + name + '.png' })
const start = async (label) => {
  await frame.getByText(label, { exact: true }).first().click()
  await frame.getByRole('button', { name: '使用代码仓库', exact: true }).click()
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
        return rows.records.find((r) => r[2] === 'design')?.[3]
      },
      { timeout: 60000 },
    )
    .toBe(n)
  await expect(page.locator('body')).toContainText(/EAM-0001/, { timeout: 30000 })
}
try {
  await open()
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  const board = async () => frame.getByRole('button', { name: '方案设计', exact: true }).first().click()
  const assertProof = async (row) => {
    const proof = await api(root + '/design-analysis/evidence/' + row.id)
    assert.equal(row.parent, parent.id)
    assert.equal(proof.parent, parent.id)
    assert.equal(proof.uses[0].sha, sha)
    assert.ok(proof.uses[0].references.some((r) => r.path === 'src/orders.js' && r.from <= 2 && r.to >= 2))
    assert.doesNotMatch(JSON.stringify(proof), /orchidFilter492|DIRTY_ONLY|SYNTHETIC_REDACT/)
  }
  await board()
  await start('AI 新建方案')
  await capture('01-draft')
  assert.equal((await versions()).length, 1)
  await say('提交方案', 2)
  await receipt(1)
  const first = (await versions()).find((r) => r.kind === 'design')
  const v1 = await read(first)
  await assertProof(first)
  assert.deepEqual(
    v1.doc.blocks.filter((x) => x.type === 'heading').map((x) => x.content[0].text),
    ['业务设计', '技术设计', '界面说明', '实施任务', '测试建议'],
  )
  assert.match(JSON.stringify(v1), /orchidFilter492/)
  assert.doesNotMatch(JSON.stringify(v1), /DIRTY_ONLY|SYNTHETIC_REDACT/)
  await capture('02-v1')
  console.log(
    'PASS Desktop native V1 with five chapters, parent',
    parent.id,
    'SHA',
    sha,
    'src/orders.js:2 orchidFilter492',
  )
  await upgrade()
  await open()
  await board()
  await frame.getByText('AI 编辑方案', { exact: true }).first().waitFor()
  await capture('03-board')
  await start('AI 编辑方案')
  await say(
    '只在界面说明正文最末尾追加一句“空列表显示暂无匹配工单。”其余正文一字不动，仍依据原需求 V1。请直接出修订稿。',
    2,
  )
  await capture('04-edit')
  await say('提交方案', 3)
  await receipt(2)
  const rows = (await versions()).filter((r) => r.kind === 'design')
  assert.deepEqual(
    rows.map((r) => r.version),
    [2, 1],
  )
  await assertProof(rows[0])
  const v2 = await read(rows[0])
  const changed = v2.doc.blocks[5].content[0].text
  assert.match(changed, /空列表显示暂无匹配工单。$/)
  assert.equal(changed.replace(/\s*空列表显示暂无匹配工单。$/, ''), v1.doc.blocks[5].content[0].text)
  v2.doc.blocks[5] = v1.doc.blocks[5]
  assert.deepEqual(v1, v2)
  assert.deepEqual(await read(first), v1)
  await capture('05-v2')
  await say('提交方案', 4)
  assert.equal((await versions()).filter((r) => r.kind === 'design').length, 2)
  await open()
  await board()
  await frame.locator('tbody tr').first().getByText('V2', { exact: true }).last().click()
  await frame
    .getByText(/空列表显示暂无匹配工单/)
    .first()
    .waitFor()
  await capture('06-detail')
  console.log(
    'PASS Desktop V2, original parent despite requirement upgrade, exact patch, no duplicate, detail',
  )
  await frame.getByLabel('返回 DSH').click()
  await page.getByText('新会话', { exact: true }).first().click()
  await page.getByText('探索未至之境', { exact: true }).first().waitFor()
  await say('连接 Vibe，查询我在 EAM 提交的方案，列出标题、方案版本和需求编号。', 1)
  await expect(page.locator('body')).toContainText('工单筛选')
  await capture('07-query')
  await say(
    'Vibe 编辑方案 EAM-0001，沿用原需求版本，只将界面说明中的“暂无匹配工单”改成“未找到符合条件的工单”，其余不动。直接出修订稿。',
    2,
  )
  await say('提交方案', 3)
  await receipt(3)
  const third = (await versions()).find((r) => r.kind === 'design')
  await assertProof(third)
  const expected = await read(rows[0])
  expected.doc.blocks[5].content[0].text = changed.replace('暂无匹配工单', '未找到符合条件的工单')
  assert.deepEqual(await read(third), expected)
  await capture('08-direct')
  console.log('PASS ordinary DSH chat, query and V3 exact change')
} catch (error) {
  await capture('failure')
  console.error((await page.locator('body').innerText()).slice(-450))
  throw error
} finally {
  const timeout = setTimeout(() => app.process().kill('SIGKILL'), 12000)
  try {
    await app.close()
  } finally {
    clearTimeout(timeout)
  }
}
