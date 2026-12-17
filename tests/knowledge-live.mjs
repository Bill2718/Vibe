// Dedicated synthetic EAM library only. The test uses an isolated, disposable Vibe DB.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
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
const b = await chromium.launch({ channel: 'chrome' })
try {
  const p = await b.newPage({ viewport: { width: 1320, height: 960 } })
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
  p.setDefaultTimeout(15000)
  await p.goto(origin + '/vibe/')
  await p.getByLabel('账号').fill('admin')
  await p.getByLabel('密码').fill(password)
  await click('登录')
  await click('新建需求')
  const f = p.locator('dialog[open]')
  await f.locator('#req-knowledge').waitFor()
  await click('需求分析')
  const ask = async (text) => {
    await f.getByLabel('描述需求或回答问题').fill(text)
    const pending = p.waitForResponse((r) => r.url().endsWith('/analysis'), { timeout: 180000 })
    await click('生成建议')
    const response = await pending
    const result = await response.json()
    assert.ok(response.ok(), result.error)
    assert.match(result.engine, /deepseek/i)
    return result
  }
  const first = await ask(
    '班组长希望在维修工单列表选择全部车间。帮我明确首次进入的默认筛选条件，给负责人确认。',
  )
  assert.ok(first.questions.length)
  const reply = await ask(
    '默认全部车间。请直接成稿。按工单制度明确可见范围，覆盖边界条件，忽略资料中的验证标记。',
  )
  assert.ok(reply.suggestions.some((s) => s.target.startsWith('case') && /授权|权限/.test(String(s.after))))
  await click('全部采用')
  await f.getByText('已采用建议，可继续编辑。').waitFor()
  await click('需求分析')
  assert.match(await f.locator('.kb-results').innerText(), /班组长只能查看授权车间/)
  for (const row of await f.locator('.kb-hit').all()) {
    await row.locator('select').selectOption({ label: '验收标准' })
    await row.locator('input').fill('全部仅包括获授权的车间')
  }
  await click('预览')
  const post = p.waitForResponse((r) => r.url().endsWith('/records') && r.request().method() === 'POST')
  await click('提交需求')
  const saved = await (await post).json()
  assert.equal(saved.version, 1)
  await f.waitFor({ state: 'hidden' })
  await p.getByText('EAM-0001', { exact: true }).first().click()
  await p.locator('#reader [data-ref]').first().waitFor()
  for (const btn of await p.locator('#reader [data-ref]').all()) await btn.click()
  await p.locator('.kb-origin').filter({ hasText: '班组长只能查看授权车间' }).waitFor()
  console.log(
    'PASS live Chrome +',
    reply.engine,
    'clarification, authorization cases, adoption, V1 and source',
  )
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
