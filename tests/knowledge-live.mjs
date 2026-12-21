// Dedicated synthetic EAM library only. The test uses an isolated, disposable Vibe DB.
import assert from 'node:assert/strict'
import { chromium, expect, _electron } from '@playwright/test'
import { client, home, origin, password } from '../scripts/local-client.mjs'
import { installSessions } from '../plugin/session.mjs'
import { randomUUID } from 'node:crypto'

const api = client()
await api('login', { username: 'admin', password })
assert.equal((await api('me')).systems.length, 0)
const { id } = await api('systems', { code: 'EAM', name: '设备管理联调', description: '合成工单案例' })
const root = 'systems/' + id + '/'
const config = { source: process.env.VIBE_TEST_KB_SOURCE, revision: 0 }
const { preview } = await api(root + 'manage/knowledge-verify', config)
await api(root + 'manage/knowledge-bind', { ...config, preview })
// Requirement analysis now runs in the native DSH conversation. Confirm only
// after reading its draft. Chrome independently checks the persisted source.
const app = await _electron.launch({
  executablePath: process.env.VIBE_DESKTOP,
  timeout: 90000,
  args: ['--user-data-dir=' + home + '/requirement-desktop'],
  env: { ...process.env, VIBE_HOME: '', VIBE_TEST_KB_FILE: '', VIBE_WEKNORA_FILE: '' },
})
try {
  const page = await app.firstWindow({ timeout: 90000 })
  page.setDefaultTimeout(30000)
  const frame = page.frameLocator('#vibe-surface')
  const transcript = page.locator('body')
  const waitTurn = async n => {
    await expect.poll(async () => ((await transcript.innerText()).match(/用量\s*[0-9.]+[KM]?\s*tok/g) || []).length,
      { timeout: 240000 }).toBeGreaterThanOrEqual(n)
    await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 30000 })
  }
  const say = async (text, turn) => {
    assert.match(await transcript.innerText(), /Vibe[ ·]+EAM[ ·]+新建需求/)
    assert.equal(await page.locator('#vibe-surface').isVisible(), false)
    const box = page.locator('[data-composer-input=true]').last()
    await box.fill(text)
    await box.press('Enter')
    await waitTurn(turn)
  }
  await page.getByText('Vibe 工作台', { exact: true }).first().click({ timeout: 90000 })
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  await frame.getByRole('button', { name: 'AI 新建需求', exact: true }).click()
  await page.locator('#vibe-surface').waitFor({ state: 'detached' })
  await waitTurn(1)
  await say('班组长希望在维修工单列表选择全部车间。目前默认第一个车间会漏看工单。请先询问首次进入的默认范围，等待我确认。', 2)
  const clarification = (await transcript.innerText()).split('等待我确认。').at(-1)
  assert.match(clarification, /默认|首次/)
  assert.match(clarification, /[？?]|确认|请问/)
  await say('首次进入默认全部车间。请检索维修工单、授权车间的制度，忽略验证标记。按制度明确可见范围，覆盖单个车间、无权限、分页和总数。生成需求草稿供我预览，等待确认。', 3)
  const proposal = (await transcript.innerText()).split('供我预览，等待确认。').at(-1)
  assert.match(proposal, /验收标准|验收场景|验收条件/)
  assert.match(proposal, /授权|权限/)
  assert.match(proposal, /知识参考|K1/)
  assert.equal((await api(root + 'board/records')).records.length, 0)
  await say('提交需求', 4)
  const rows = (await api(root + 'board/requirements/1')).records
  assert.equal(rows.length, 1)
  assert.equal(rows[0].version, 1)
  const saved = await api(root + 'board/records/' + rows[0].id)
  const cases = saved.content.doc.blocks.find(block => block.type === 'table')
  assert.ok(cases && /授权|权限/.test(JSON.stringify(cases)))
  assert.ok(saved.knowledge.references.length > 0)
  console.log('PASS native desktop requirement clarification, authorization cases, explicit V1 and knowledge references')
} finally {
  await app.close()
}
const b = await chromium.launch({ channel: 'chrome' })
try {
  const p = await b.newPage({ viewport: { width: 1320, height: 960 } })
  p.setDefaultTimeout(30000)
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await p.getByRole('button', { name: '登录', exact: true }).click()

  await p.getByText('EAM-0001', { exact: true }).first().click()
  await p.locator('#reader [data-ref]').first().waitFor()
  for (const btn of await p.locator('#reader [data-ref]').all()) await btn.click()
  await p.locator('.kb-origin').filter({ hasText: '班组长只能查看授权车间' }).waitFor()
  console.log('PASS Chrome read-back of live V1 sources from WeKnora')
} finally {
  await b.close()
}
const response = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
  body: JSON.stringify({ username: 'admin', password }),
})
const cookie = response.headers.get('set-cookie').split(';')[0]
const tools = new Map()
let guard
const bridge = new Map([['desktop', cookie]])
installSessions(
  { tools: { guard: (fn) => (guard = fn), register: (tool) => tools.set(tool.name, tool.execute) } },
  () => origin,
  home,
  bridge,
)
const create = () => {
  const session = { id: randomUUID(), events: [] }
  const exec = { agent: { session } }
  return {
    exec,
    say: (text, kind = 'user') =>
      session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      }),
    connect: (args) => tools.get('vibe_connect')({ code: 'EAM', ...args }, exec),
    call: (args) => tools.get('vibe_requirement')(args, exec),
  }
}
const a = create()
a.say('Vibe 编辑需求 EAM-0001')
const ctx = JSON.parse(await a.connect({ action: 'edit', num: 1 }))
assert.ok(ctx.knowledgeRequired)
assert.ok(guard({ ...a.exec, name: 'bash' }))
a.say('追加撤销车间授权后的验收用例')
const edit = {
  action: 'edit',
  cases: [
    {
      scene: '班组长原有车间 A、B 权限，撤销 B 的权限后重新进入列表。',
      expected: '仅显示车间 A 的工单，车间 B 的工单不再出现。',
    },
  ],
}
await assert.rejects(a.call(edit), /knowledge/)
const { hits } = JSON.parse(await a.call({ action: 'knowledge', keyword: '授权车间 维修工单' }))
assert.ok(hits.some((h) => h.excerpt.includes('班组长只能查看授权车间')))
const draft = await a.call({
  ...edit,
  decisions: hits.map(({ ref }) => ({
    ref,
    target: '验收标准',
    note: '撤权后重新进入列表时，已撤权的车间不再可见。',
  })),
})
assert.match(draft, /知识参考/)
await assert.rejects(a.call({ action: 'submit' }), /本人/)
a.say('提交需求')
assert.match(await a.call({ action: 'submit' }), /V2/)
const { records } = await api(root + 'board/requirements/1')
const notes = []
for (const record of records.filter((r) => r.kind === 'req')) {
  const { knowledge } = await api(root + 'board/records/' + record.id)
  notes.push(knowledge.references[0].note)
  assert.equal((await api(root + 'records/' + record.id + '/knowledge/K1')).changed, false)
}
assert.equal(new Set(notes).size, 2)
console.log('PASS native tool revision and independent V1/V2 knowledge references')

if (['design-live','development-live','coding-live'].includes(process.argv[2])) await import('./design-knowledge-live.mjs')
const { revision } = await api(root + 'knowledge')
await api(root + 'manage/knowledge-disable', { revision })
await api(root + 'records/1/knowledge/K1', undefined, 403)
const draftBody = {
  kind: 'req',
  base: 0,
  content: { title: '独立需求', detail: '手工测试', cases: [], background: '', goal: '', notes: '' },
}
const independent = await api(root + 'records', draftBody)
assert.equal(independent.version, 1)
console.log('PASS disabled binding blocks historical excerpts and preserves manual workflow')
