import { installSessions, makeDraft } from '../plugin/session.mjs'
import { installSkills } from '../plugin/skill-provider.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { client, password, home, origin } from '../scripts/local-client.mjs'
import { db } from '../server/core.ts'

import {enableDictionary,checkDictionary,checkToolSource} from './mcp-fixture.mjs'
const admin = client()
const key = crypto.randomUUID()
let calls = 0
let rule = '仅限授权车间'
let offline = false
const mock = createServer(async (req, res) => {
  calls++
  assert.equal(req.headers['x-api-key'], key)
  if (offline) return res.writeHead(503).end()
  const kb = req.url.split('/')[4]
  if (kb === 'denied') return res.writeHead(403).end(key)
  if (kb === 'redirect') return res.writeHead(302, { Location: '/other' }).end()
  let data = { id: kb, name: '制度' + kb, tenant_id: 11 }
  if (req.url.startsWith('/api/v1/knowledge/'))
    data = {
      id: 'doc',
      knowledge_base_id: 'A',
      tenant_id: 11,
      title: '工单规则',
      enable_status: 'enabled',
    }
  if (req.url.startsWith('/api/v1/chunks/'))
    data = {
      id: 'part',
      knowledge_base_id: 'A',
      tenant_id: 11,
      knowledge_id: 'doc',
      content: rule,
      is_enabled: true,
    }
  if (req.method === 'POST') {
    assert.ok(req.url.endsWith('/hybrid-search'))
    let body = ''
    for await (const part of req) body += part
    const params = JSON.parse(body)
    if (params.match_count === 5) {
      data =
        params.query_text === '没有命中'
          ? []
          : [
              {
                id: 'part',
                knowledge_id: 'doc',
                knowledge_base_id: kb,
                knowledge_title: '工单规则',
                content: rule,
              },
            ]
      return res.end(JSON.stringify({ success: true, data }))
    }
    assert.deepEqual(params, { query_text: '知识库连接验证', match_count: 1 })
    data = kb === 'empty' ? null : [{ knowledge_base_id: kb === 'wrong' ? 'other' : kb, content: '内部正文' }]
  }
  res.end(JSON.stringify({ success: true, data }))
})
mock.listen(0, '127.0.0.1')
await once(mock, 'listening')

assert.match(process.env.PGDATABASE, /^vibe_skills_[0-9a-f]{20}$/)
let bridge
let lost = false
const submissions = []
const proxy = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const r = await fetch(origin + req.url, {
    method: req.method,
    headers: {
      origin,
      cookie: req.headers.cookie,
      'content-type': 'application/json',
      'x-vibe': '1',
      'x-vibe-user': '1',
    },
    body: body || undefined,
  })
  const data = await r.text()
  if (req.url.endsWith('/submit') && r.ok) {
    submissions.push(body)
    if (!lost) {
      lost = true
      return res.writeHead(502).end('{"error":"回执传输故障"}')
    }
  }
  res.writeHead(r.status, { 'content-type': 'application/json' }).end(data)
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
try {
  await admin('login', { username: 'admin', password })
  const { id: sid } = await admin('systems', { code: 'MES', name: '制造', description: '合成数据' })
  const root = 'systems/' + sid + '/'
  const version = (await admin(root + 'skills')).items.find((i) => i.stage === 'req').version
  await admin(root + 'skills/runtime', { enabled: true, version, revision: 0 })
  const response = await fetch(origin + '/vibe/api/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
    body: JSON.stringify({ username: 'admin', password }),
  })
  const cookie = response.headers.get('set-cookie').split(';')[0]
  let global
  const providers = new Map()
  const tools = new Map()
  const ctx = {
    tools: { guard() {}, register: (t) => tools.set(t.name, t.execute) },
    skills: {
      registerProvider: (factory) => {
        global = factory()
      },
      async get(name, options) {
        const scoped = providers.get(options.scope)
        const provider = scoped ?? global
        const entry = (await provider.list()).find((x) => x.name === name)
        const result = await provider.get(entry, options)
        return result
      },
    },
  }
  installSkills(ctx)

  const handler = installSessions(
    ctx,
    'http://127.0.0.1:' + proxy.address().port,
    home,
    new Map([['desktop', cookie]]),
  )
  bridge = createServer((req, res) => handler(req, res, cookie))
  bridge.listen(0, '127.0.0.1')
  await once(bridge, 'listening')
  async function open(extra = {}) {
    const response = await fetch('http://127.0.0.1:' + bridge.address().port + '/vibe/api/requirement-managed', {
      method: 'POST',
      headers: { 'x-vibe': '1', 'x-vibe-user': '1' },
      body: JSON.stringify({ sid, ...extra }),
    })
    const { id, root, prompt, error } = await response.json()
    assert.equal(response.status, 200, error)
    const agent = {
      session: { id, header: { cwd: root }, events: [] },
      ctx: {
        inject(deps, mount) {
          assert.deepEqual(deps, ['skills'])
          const dispose = () => providers.delete(agent)
          mount({
            skills: {
              registerProvider(factory) {
                assert.ok(!providers.has(agent))
                providers.set(agent, factory())
                return dispose
              },
            },
          })
          return { dispose }
        },
      },
    }

    const say = (text, kind = 'user') =>
      agent.session.events.push({
        type: 'user/message',
        data: { source: { kind, rpcId: randomUUID() }, content: [{ type: 'text', text }] },
      })
    const act = (action, args = {}) => tools.get('vibe_requirement')({ action, ...args }, { agent })
    say(prompt)
    const data = JSON.parse(await act('context'))
    assert.equal(data.skillSource.version, String(version))
    assert.equal(providers.size, 0)
    return { say, act, data }
  }
  const spec = {
    title: '开工前齐套',
    background: '停线',
    goal: '减少缺料',
    detail: '按工单查询缺料',
    cases: [{ scene: '需十发八', expected: '缺二' }],
  }
  await enableDictionary(admin,root.slice(0,-1))
  const a = await open()
  await checkDictionary(a.data,a.act)
  a.say('请做草稿')
  assert.match(await a.act('draft', spec), /按工单查询缺料/)
  a.say('提交需求', 'plugin')
  await assert.rejects(a.act('submit'), /本人/)
  a.say('不对')
  a.say('提交需求')
  await assert.rejects(a.act('submit'), /确认已失效/)
  a.say('重新预览')
  await a.act('preview')
  a.say('提交需求')
  assert.match(await a.act('submit'), /MES-0001 .*V1/)
  assert.equal(submissions.length, 2)
  assert.equal(submissions[0], submissions[1])
  assert.match(await a.act('submit'), /MES-0001 .*V1/)
  assert.equal(submissions.length, 2)
  const row = (await admin(root + 'board/requirements/1')).records[0]
  const detail = await admin(root + 'board/records/' + row.id)
  assert.equal(detail.skillSource.runId, a.data.skillSource.runId)
  assert.equal(detail.skillSource.sessionId, undefined)
  checkToolSource(detail.skillSource)
  console.log('PASS user-only confirmation, stale turn, lost receipt, exact replay, provenance')
  const b = await open({ num: 1, record: row.id })
  b.say('修改标题')
  assert.match(await b.act('edit', { title: '修改后标题' }), /按工单查询缺料/)
  b.say('提交需求')
  assert.match(await b.act('submit'), /修改后标题 V2/)
  const form = makeDraft(null, { ...spec, action: 'draft', title: '表单标题' })
  const f = await open({ form })
  assert.equal(f.data.title, '表单标题')
  f.say('预览')
  assert.match(await f.act('preview'), /表单标题/)
  f.say('改错了')
  await assert.rejects(f.act('edit', { changes: [{ from: '没有这句话', to: '更正' }] }), /未唯一/)
  f.say('提交需求')
  await assert.rejects(f.act('submit'), /确认已失效/)
  console.log('PASS edit baseline, unsaved form, failed edit invalidation')
  await writeFile(
    process.env.VIBE_WEKNORA_FILE,
    JSON.stringify([
      {
        source: 'A',
        kb: 'A',
        key,
        shared: true,
        model: true,
        origin: 'http://127.0.0.1:' + mock.address().port,
        tenant: '11',
        systems: [sid],
      },
    ]),
    { mode: 0o600 },
  )
  const { preview } = await admin(root + 'manage/knowledge-verify', { source: 'A', revision: 0 })
  await admin(root + 'manage/knowledge-bind', { source: 'A', revision: 0, preview })
  const k = await open()
  assert.equal(k.data.knowledgeRequired, true)
  k.say('齐套规则')
  const query = () => k.act('knowledge', { keyword: '齐套规则' })
  const decisions = [{ ref: 'K1', target: '详细需求', note: '适用于授权车间' }]
  await assert.rejects(k.act('draft', spec), /knowledge/)
  assert.match(await query(), /授权车间/)
  await k.act('draft', { ...spec, decisions })
  k.say('补查')
  offline = true
  await assert.rejects(query())
  offline = false
  k.say('提交需求')
  await assert.rejects(k.act('submit'), /确认已失效/)
  k.say('再查并重新预览')
  await query()
  assert.match(await k.act('preview', { decisions }), /适用于授权车间/)
  k.say('提交需求')
  assert.match(await k.act('submit'), /MES-0002 .*V1/)
  const runs = (await db.query('SELECT operation,search_id,result FROM requirement_runs WHERE result IS NOT NULL'))
    .rows
  assert.equal(runs.length, 3)
  const saved = runs.find((r) => r.search_id)
  assert.notEqual(saved.operation, saved.search_id)
  const trace = await admin(root + 'board/records/' + saved.result)
  assert.equal(trace.skillSource.knowledgeRevision, 1)
  assert.deepEqual(trace.knowledge.references, decisions)
  const policy = await admin(root + 'policies/req')
  await admin(root + 'policies/req', { revision: 0, config: { ...policy.config, allowModel: false } })
  await admin(root + 'requirement-runs', {
    skill:'vibe-requirement',action:'new',sessionId:crypto.randomUUID(),record:null,base:0,
  },403)
  console.log('PASS knowledge recheck, failed re-search, unchanged draft preview, separate search and submit IDs')
} finally {
  bridge?.close()
  proxy.close()
  mock.close()
  await db.end()
}
