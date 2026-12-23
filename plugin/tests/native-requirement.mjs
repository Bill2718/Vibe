import { installSessions, makeDraft } from '../session.mjs'
import { installSkills } from '../skill-provider.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { client, password, home, origin } from '../../scripts/local-client.mjs'
import { db } from '../../server/core.ts'

import {enableDictionary,checkDictionary,checkToolSource} from '../../tests/mcp-fixture.mjs'
const admin = client()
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
  let guard
  const ctx = {
    tools: { guard(fn) {guard=fn}, register: (t) => tools.set(t.name, t.execute) },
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
    for (const name of ['pwsh','bash','todo_write','skill','read']) assert.equal(guard({agent,name}),undefined)
    assert.ok(guard({agent,name:'vibe_dev'}))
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
  a.say('提交需求', 'plugin')
  await assert.rejects(a.act('submit'), /本人消息/)
  a.say('请做草稿')
  assert.match(await a.act('draft', spec), /按工单查询缺料/)
  handler.revoke(cookie)
  const recovered=JSON.parse(await a.act('context'))
  assert.equal(recovered.title,spec.title)
  assert.equal(recovered.skillSource.runId,a.data.skillSource.runId)
  a.say('为什么这么写？')
  a.say('就按这版交上去')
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
  console.log('PASS user-only confirmation, follow-up then explicit submit, lost receipt, exact replay, provenance')
  const b = await open({ num: 1, record: row.id })
  const stale = await open({num:1,record:row.id})
  stale.say('只修改标题')
  await stale.act('edit',{title:'保留未提交稿'})
  b.say('修改标题后直接提交')
  assert.match(await b.act('edit', { title: '修改后标题' }), /按工单查询缺料/)

  assert.match(await b.act('submit'), /修改后标题 V2/)
  stale.say('请帮我提交')
  await assert.rejects(stale.act('submit'),/已有 V2/)
  await assert.rejects(stale.act('submit'),/草稿已保留/)
  assert.equal(submissions.length,3)
  console.log('PASS same turn update and submit, V1 to V2 conflict stops with no repeat write')
  const form = makeDraft(null, { ...spec, action: 'draft', title: '表单标题' })
  const f = await open({ form })
  assert.equal(f.data.title, '表单标题')
  f.say('预览')
  assert.match(await f.act('preview'), /表单标题/)
  f.say('改错了')
  assert.equal(JSON.parse(await f.act('edit', { changes: [{ from: '没有这句话', to: '更正' }] })).status, 'needs_revision')
  f.say('提交需求')
  assert.equal(JSON.parse(await f.act('submit')).status,'incomplete')
  f.say('请恢复上一稿')
  assert.match(await f.act('restore'), /表单标题/)
  const restored = JSON.parse(await f.act('context'))
  assert.equal(restored.title, '表单标题')
  console.log('PASS edit baseline, unsaved form, failed edit recovery')
  await admin(root+'manage/knowledge',{name:'齐套规则知识库',revision:0})
  const k = await open()
  assert.match(JSON.stringify(k.data), /齐套规则知识库/)
  k.say('齐套规则')
  await k.act('draft',spec)
  k.say('确认提交当前需求')
  assert.match(await k.act('submit'), /MES-0002 .*V1/)
  const runs = (await db.query('SELECT operation,search_id,result FROM requirement_runs WHERE result IS NOT NULL')).rows
  assert.equal(runs.length,3)
  assert.ok(runs.every(r=>!r.search_id))
  const saved = (await admin(root+'board/requirements/2')).records[0]
  const trace = await admin(root+'board/records/'+saved.id)
  assert.equal(trace.skillSource.knowledgeRevision,1)
  const policy = await admin(root + 'policies/req')
  await admin(root + 'policies/req', { revision: policy.revision, config: { ...policy.config, allowModel: false } })
  const restricted = await open()
  restricted.say('人工确认内容')
  await restricted.act('draft',spec)
  restricted.say('提交需求')
  assert.match(await restricted.act('submit'), /MES-0003 .*V1/)
  console.log('PASS named knowledge binding, optional retrieval and stage authorization')
} finally {
  bridge?.close()
  proxy.close()
  await db.end()
}
