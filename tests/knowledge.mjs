import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { client, password } from '../scripts/local-client.mjs'
import { db } from '../server/core.ts'

const admin = client(),
  member = client()
const key = crypto.randomUUID()
let calls = 0
let rule = '仅限授权车间'
let offline = false
let duringSearch
let requestedLimit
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
    if (params.query_text === '限额验证') {
      requestedLimit = params.match_count
      await duringSearch?.()
      const data = Array.from({length:6},(_,i) => ({id:'part'+i,knowledge_id:'doc',knowledge_base_id:kb,
        content:'测试内容'.repeat(200)}))
      return res.end(JSON.stringify({success:true,data}))
    }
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
try {
  await admin('login', { username: 'admin', password })
  const { id } = await admin('systems', { code: 'EAM', name: '设备', description: '' })
  const root = 'systems/' + id + '/'
  const manage = root + 'manage/knowledge-'
  const verify = (source, revision = 0, status = 200) =>
    admin(manage + 'verify', { source, revision }, status)
  const bind = (source, revision, preview, status = 200) =>
    admin(manage + 'bind', { source, revision, preview }, status)
  const configure = async (replacement = 'A', model = false) => {
    const list = ['A', 'B', 'empty', 'wrong', 'denied', 'redirect', 'private'].map((source) => ({
      source,
      kb: source === 'A' ? replacement : source,
      key,
      shared: true,
      model,
      origin: 'http://127.0.0.1:' + mock.address().port,
      tenant: '11',
      systems: [source === 'private' ? 999 : id],
    }))
    await writeFile(process.env.VIBE_WEKNORA_FILE, JSON.stringify(list), { mode: 0o600 })
  }
  await configure()
  const before = await admin(root + 'knowledge')
  assert.equal(before.state, 'unbound')
  assert.equal(before.options.length, 6)
  assert.ok(!JSON.stringify(before).includes(key))
  await verify('private', 0, 403)
  assert.equal(calls, 0)
  for (const source of ['wrong', 'denied', 'redirect']) {
    const result = await verify(source, 0, 502)
    assert.ok(!JSON.stringify(result).includes(key))
  }
  assert.equal((await verify('empty')).hits, 0)
  const { preview } = await verify('A')
  await configure('B')
  await bind('A', 0, preview, 409)
  await configure()
  const race = await Promise.allSettled([bind('A', 0, preview), bind('A', 0, preview)])
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  await bind('A', 0, preview, 409)
  await bind('denied', 1, preview, 502)
  assert.equal((await admin(root + 'knowledge')).name, '制度A')
  const pass = crypto.randomUUID()
  const { id: uid } = await admin('users', { username: 'reader', name: '成员', password: pass })
  await member('login', { username: 'reader', password: pass })
  await member(root + 'knowledge', undefined, 403)
  await admin(root + 'manage/member', { uid, roles: ['req'] })
  assert.equal((await member(root + 'knowledge')).options, undefined)
  await member(manage + 'disable', { revision: 1 }, 403)
  const check = await member(root + 'knowledge/check', { revision: 1 })
  assert.equal(check.hits, 1)
  assert.ok(!JSON.stringify(check).includes('内部正文'))
  const requestId = crypto.randomUUID()
  const req = {
    kind: 'req',
    base: 0,
    requestId,
    content: { title: '工单', background: '', goal: '', detail: '筛选', cases: [], notes: '' },
  }
  const input = { requestId, revision: 1, base: 0, query: '工单授权' }
  const lookup = root + 'knowledge/search'
  const records = root + 'records'
  await admin(records, req, 409)
  await admin(lookup, { ...input, model: true }, 403)
  await admin(lookup, { ...input, kb: 'B' }, 400)
  const hits = await admin(lookup, input)
  assert.equal(hits.hits[0].excerpt, rule)
  const review = { ticket: hits.ticket, decisions: [{ ref: 'K1', target: '详细需求', note: '筛选范围' }] }
  const submit = { ...req, knowledge: review }
  await member(records, submit, 409)
  await admin(records, { ...submit, requestId: crypto.randomUUID() }, 409)
  await admin(records, { ...submit, knowledge: { ...review, decisions: [] } }, 400)
  rule = '规则已变更'
  await admin(records, submit, 409)
  rule = '仅限授权车间'
  const saved = await admin(records, submit)
  const query = {
    ...input,
    stage: 'design',
    num: saved.num,
    parent: saved.id,
    requestId: crypto.randomUUID(),
  }
  await member(lookup, query, 403)
  await admin(lookup, { ...query, num: 999 }, 400)
  const design = {
    kind: 'design',
    parent: saved.id,
    num: saved.num,
    base: 0,
    requestId: query.requestId,
    content: { business: '授权车间', technical: '取交集', ui: '筛选', tasks: '实现', verify: '空授权' },
  }
  await admin(records, design, 409)
  const search = await admin(lookup, query)
  assert.equal(search.prior.references[0].state, '已复核')
  const decisions = [{ ref: 'K1', target: '技术设计', note: '在分页前核对权限' }]
  await admin(records, { ...design, knowledge: { ticket: hits.ticket, decisions } }, 409)
  await admin(records, { ...design, knowledge: { ticket: search.ticket, decisions: review.decisions } }, 400)
  const payload = { ...design, knowledge: { ticket: search.ticket, decisions } }
  await admin(records, { ...payload, parent: saved.id + 1 }, 409)
  rule = '规则已变更'
  assert.equal((await admin(lookup, query)).prior.references[0].state, '内容有变化')
  await admin(records, payload, 409)
  rule = '仅限授权车间'
  const plan = await admin(records, payload)
  assert.deepEqual(await admin(records, payload), plan)
  const stored = await admin(root + 'board/records/' + plan.id)
  assert.deepEqual(stored.knowledge.references, decisions)
  assert.deepEqual(stored.knowledge.prior, search.prior)
  assert.equal((await admin(records + '/' + plan.id + '/knowledge/K1')).changed, false)
  await admin(lookup, query, 409)
  console.log('PASS design role, stage, exact parent, chapter, revision, changed sources and replay')
  const { bindingId } = await admin(root + 'manage/bind', {
    source: 'https://fixture.invalid/kb.git',
    branch: 'main',
  })
  const coding = {
    ...query,
    stage: 'dev',
    sha: 'a'.repeat(40),
    parent: plan.id,
    requestId: crypto.randomUUID(),
  }
  const direct = await admin(lookup, coding)
  assert.equal(direct.developmentPrior, undefined)
  assert.deepEqual(direct.prior.references[0].note, decisions[0].note)
  const devQuery = { ...query, stage: 'devDesign', parent: plan.id, requestId: crypto.randomUUID() }
  await member(lookup, devQuery, 403)
  await admin(lookup, { ...devQuery, parent: saved.id }, 400)
  const refs = await admin(lookup, devQuery)
  assert.equal(refs.requirementPrior.references[0].note, '筛选范围')
  assert.equal(refs.prior.references[0].note, decisions[0].note)
  const td = {
    kind: 'devDesign',
    num: saved.num,
    parent: plan.id,
    base: 0,
    requestId: devQuery.requestId,
    content: {
      doc: {
        type: 'blocknote',
        version: 1,
        blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '权限交集', styles: {} }] }],
      },
    },
  }
  await admin(records, td, 409)
  await admin(records, { ...td, knowledge: { ticket: search.ticket, decisions: [] } }, 409)
  await admin(records, { ...td, knowledge: { ticket: refs.ticket, decisions } }, 400)
  const submitted = {
    ...td,
    knowledge: {
      ticket: refs.ticket,
      decisions: [{ ref: 'K1', target: '核心业务逻辑', note: '先过滤再分页' }],
    },
  }
  rule = '规则变更'
  await admin(records, submitted, 409)
  rule = '仅限授权车间'
  const detail = await admin(records, submitted)
  assert.deepEqual(await admin(records, submitted), detail)
  const historyTD = await admin(root + 'board/records/' + detail.id)
  assert.deepEqual(historyTD.knowledge.requirementPrior, refs.requirementPrior)
  assert.deepEqual(historyTD.knowledge.prior, refs.prior)
  assert.deepEqual(historyTD.knowledge.references, submitted.knowledge.decisions)
  assert.ok(!JSON.stringify(historyTD).includes(rule))
  await admin(lookup, devQuery, 409)
  console.log('PASS devDesign role, lineage, mandatory review, chapter, changed sources, replay')
  await admin(lookup, coding, 400)
  const task = { ...coding, parent: detail.id, requestId: crypto.randomUUID() }
  await member(lookup, task, 403)
  await admin(lookup, { ...task, sha: undefined }, 400)
  const match = await admin(lookup, task)
  assert.equal(match.developmentPrior.references[0].note, '先过滤再分页')
  assert.deepEqual(match.prior, refs.prior)
  assert.deepEqual(match.requirementPrior, refs.requirementPrior)
  const entry = {
    kind: 'dev',
    parent: task.parent,
    num: task.num,
    base: 0,
    requestId: task.requestId,
    content: { bindingId, sha: task.sha, changes: '变更', self: '自测', notes: '' },
  }
  await admin(records, entry, 409)
  const devPayload = {
    ...entry,
    knowledge: {
      ticket: match.ticket,
      decisions: [{ ref: 'K1', target: '自测情况', note: '分页后总数验证' }],
    },
  }
  await admin(records, { ...devPayload, content: { ...entry.content, sha: 'b'.repeat(40) } }, 409)
  await admin(records, { ...devPayload, knowledge: { ...devPayload.knowledge, ticket: refs.ticket } }, 409)
  await admin(records, { ...devPayload, knowledge: { ...devPayload.knowledge, decisions } }, 400)
  rule = '权限变化'
  await admin(records, devPayload, 409)
  rule = '仅限授权车间'
  const delivered = await admin(records, devPayload)
  assert.deepEqual(await admin(records, devPayload), delivered)
  const persisted = await admin(root + 'board/records/' + delivered.id)
  assert.deepEqual(persisted.knowledge.developmentPrior, match.developmentPrior)
  assert.equal(persisted.content.git.sha, task.sha)
  assert.ok(!JSON.stringify(persisted).includes(rule))
  await admin(lookup, task, 409)
  console.log('PASS coding optional design, exact lineage, SHA, scope, chapter, stale evidence and replay')
  const qa = { ...task, stage: 'test', parent: delivered.id, requestId: crypto.randomUUID() }
  await member(lookup, qa, 403)
  await admin(lookup, { ...qa, model: true }, 403)
  await admin(lookup, { ...qa, parent: detail.id }, 400)
  await admin(lookup, { ...qa, sha: 'b'.repeat(40) }, 400)
  const result = await admin(lookup, qa)
  assert.equal(result.codingPrior.references[0].note, '分页后总数验证')
  for (const k of ['developmentPrior', 'prior', 'requirementPrior']) assert.deepEqual(result[k], match[k])
  const report = {
    kind: 'test',
    num: qa.num,
    base: 0,
    parent: qa.parent,
    requestId: qa.requestId,
    content: {
      result: '未完成',
      environment: '隔离',
      issues: '待验证',
      cases: [{ scene: 'TC-01 范围', expected: '仅 A', actual: '' }],
    },
  }
  await admin(records, report, 409)
  const decision = { ref: 'K1', target: '测试项', note: '授权范围', cases: ['TC-01'] }
  const submission = { ...report, knowledge: { ticket: result.ticket, decisions: [decision] } }
  await admin(records, { ...submission, knowledge: { ...submission.knowledge, ticket: match.ticket } }, 409)
  await admin(records, { ...submission, content: { ...report.content, cases: [] } }, 400)
  await admin(
    records,
    {
      ...submission,
      content: { ...report.content, cases: [...report.content.cases, ...report.content.cases] },
    },
    400,
  )
  rule = '已变化'
  await admin(records, submission, 409)
  rule = '仅限授权车间'
  const logged = await admin(records, submission)
  assert.deepEqual(await admin(records, submission), logged)
  const traceQA = (await admin(root + 'board/records/' + logged.id)).knowledge
  assert.deepEqual(traceQA.references, [decision])
  assert.deepEqual(traceQA.codingPrior, result.codingPrior)
  await admin(lookup, qa, 409)
  console.log(
    'PASS testing role, SHA, four-stage references, missing/duplicate TC, changed source and replay',
  )
  await configure('A', true)
  if (process.argv.includes('--api-only')) {
    console.log('API-only run, browser retest excluded')
    await configure()
  } else {
    const { verifyRetest } = await import('./testing-knowledge.mjs')
    await verifyRetest(delivered.id, task.sha, rule, () => configure())
  }
  const history = root + 'board/records/' + saved.id
  const source = records + '/' + saved.id + '/knowledge/K1'
  const trace = await member(history)
  assert.deepEqual(trace.knowledge.references, review.decisions)
  assert.ok(!JSON.stringify(trace).includes(rule))
  assert.equal((await member(source)).changed, false)
  rule = '规则已变更'
  assert.equal((await member(source)).changed, true)
  for (const mode of ['empty', 'failed']) {
    offline = mode === 'failed'
    const next = crypto.randomUUID()
    const response = await admin(lookup, { ...input, requestId: next, query: '没有命中' })
    assert.equal(response.status, mode)
    const attempt = { ...req, requestId: next, knowledge: { ticket: response.ticket, decisions: [] } }
    await admin(records, attempt, 400)
    attempt.knowledge.reason = '由业务负责人补充核对'
    const created = await admin(records, attempt)
    assert.equal((await admin(root + 'board/records/' + created.id)).knowledge.status, mode)
  }
  const count = calls
  assert.deepEqual(await admin(records, submit), saved)
  assert.equal(calls, count)
  offline = false
  await admin(manage + 'disable', { revision: 1 })
  await member(source, undefined, 403)
  await admin(lookup, input, 409)
  console.log('PASS requirement knowledge scope, revalidation, history, empty, offline and replay')
  await member(root + 'knowledge/check', { revision: 2 }, 409)
  await bind('A', 2, (await verify('A', 2)).preview)
  await bind('B', 3, (await verify('B', 3)).preview)
  assert.equal((await admin(root + 'knowledge')).name, '制度B')
  await configure('A',true)
  const path = root+'policies/req'
  const cfg = (await admin(path)).config
  const limited = { ...cfg,allowModel:false }
  const info = { ...input,requestId:crypto.randomUUID(),revision:4,query:'限额验证',model:true }
  duringSearch = () => admin(path,{revision:0,config:limited})
  await admin(lookup,info,409)
  duringSearch = undefined
  const limitedHits = await admin(lookup,{...info,model:false})
  assert.equal(requestedLimit,5)
  assert.equal(limitedHits.hits.length,5)
  assert(limitedHits.hits.every(h => h.excerpt.length===600))
  const ask = root+'knowledge/ask'
  const question = {revision:4,query:info.query}
  assert.equal((await admin(ask,question)).hits.length,5)
  const qaPath = root+'policies/qa'
  const qcfg = (await admin(qaPath)).config
  await admin(qaPath,{revision:0,config:{...qcfg,opening:'请描述问题'}})
  await admin(ask,question,409)
  assert.equal((await admin(ask,{...question,policyRevision:1})).hits.length,5)
  await admin(qaPath,{revision:1,config:{...qcfg,allowModel:false}})
  await admin(ask,{...question,policyRevision:2},403)
  await admin(path,{revision:1,config:cfg})
  await admin(path,{revision:2,config:limited})
  const beforeDenied = calls
  await admin(lookup,info,403)
  assert.equal(calls,beforeDenied)
  const manual = await member(lookup,{...info,model:false})
  const candidate = { ...req,requestId:info.requestId,knowledge:{ticket:manual.ticket,
    decisions:manual.hits.map(({ref})=>({ref,target:'详细需求',note:'核实'}))} }
  await admin(path,{revision:3,config:cfg})
  await member(records,candidate,409)
  const fresh = await member(lookup,{...info,model:false})
  candidate.knowledge.ticket=fresh.ticket
  const done = await member(records,candidate)
  await admin(path,{revision:4,config:limited})
  assert.deepEqual(await member(records,candidate),done)
  assert.equal((await member(root+'board/records/'+done.id)).knowledge.policyRevision,4)
  console.log('PASS fixed knowledge limits, in-flight revoke, manual-only, stale ticket, QA revision and replay')
  await writeFile(process.env.VIBE_WEKNORA_FILE, 'invalid')
  await admin(manage + 'unbind', { revision: 4 })
  assert.equal((await admin(root + 'knowledge')).state, 'unbound')
  const { rows } = await db.query("SELECT * FROM management_audit WHERE action LIKE 'knowledge.%'")
  assert.equal(rows.length, 5)
  assert.ok(!JSON.stringify(rows).includes(key))
  console.log('PASS knowledge configuration, isolation, race, failed replacement, recovery and audit')
} finally {
  mock.close()
  await db.end()
}
