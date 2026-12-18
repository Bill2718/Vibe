import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, home, origin, password } from '../scripts/local-client.mjs'
import { loadTesting, validateTestingDraft } from '../plugin/testing-session.mjs'
import { executeTesting } from '../plugin/testing-execution.mjs'
import { prepareDelivery } from '../plugin/delivery.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { db } from '../server/core.ts'

const sample = join(home, 'sample')
const fixtures = join(home, 'remote')
const remote = join(fixtures, 'orders')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const sha = (directory) => git('-C', directory, 'rev-parse', 'HEAD')
mkdirSync(fixtures)
git('clone', '-q', '--bare', sample, remote)

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', {
  code: 'FIRST',
  name: '维修工单',
  description: '工单列表与班组车间权限',
})
const root = 'systems/' + sid + '/'
const bound = await admin(root + 'manage/bind', {
  source: 'https://fixture.invalid/orders',
  branch: 'main',
})
const account = async (role) => {
  const api = client()
  const username = 'fixture-' + role
  const password = randomUUID()
  const { id: uid } = await admin('users', { username, password, name: username })
  await admin(root + 'manage/member', { uid, roles: [role] })
  await api('login', { username, password })
  const response = await fetch(origin + '/vibe/api/login', {
    method: 'POST',
    headers: { origin, 'x-vibe': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(response.status, 200)
  return Object.assign(api, {
    username,
    password,
    uid,
    session: response.headers.get('set-cookie').split(';')[0],
  })
}
const buyer = await account('req'),
  designer = await account('design'),
  coder = await account('dev'),
  qa = await account('test')
assert.ok((await buyer('me')).systems[0].repo)
const mock = createServer(async (request, response) => {
  const path = request.url
  let data
  if (path.endsWith('/auth/login')) {
    let body = ''
    for await (const part of request) body += part
    const login = JSON.parse(body)
    assert.deepEqual(login, {email:'fixture@example.invalid',password:'fixture-password'})
    data = { token: 'fixture-token', refresh_token: 'fixture-refresh', user: { tenant_id: 11 } }
  } else if (request.headers.authorization !== 'Bearer fixture-token') {
    return response.writeHead(401).end()
  } else if (path.endsWith('/knowledge-bases')) {
    data = [{ id: 'orders', name: '工单知识库', tenant_id: 11 }]
  } else if (path.startsWith('/api/v1/knowledge/')) {
    data = { id: 'doc', knowledge_base_id: 'orders', tenant_id: 11, title: '工单规则', enable_status: 'enabled' }
  } else if (path.startsWith('/api/v1/chunks/')) {
    data = { id: 'part', knowledge_base_id: 'orders', tenant_id: 11, knowledge_id: 'doc', content: '仅限授权车间', is_enabled: true }
  } else if (path.endsWith('/hybrid-search')) {
    data = [{ id: 'part', knowledge_id: 'doc', knowledge_base_id: 'orders', knowledge_title: '工单规则', content: '仅限授权车间' }]
  } else if (path === '/api/v1/knowledge-bases/orders') {
    data = { id: 'orders', name: '工单知识库', tenant_id: 11 }
  } else {
    return response.writeHead(404).end()
  }
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ success: true, data, ...(!Array.isArray(data) ? data : {}) }))
})
// The optional input must point to an isolated test library with the work-order fixture.
const live = process.env.VIBE_TEST_CONNECTION_FILE
  ? JSON.parse(readFileSync(process.env.VIBE_TEST_CONNECTION_FILE, 'utf8')) : null
if (!live) {
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
}
try {
  const credentials = live ? {revision: 0, origin: live.origin, email: live.email, password: live.password} : {revision: 0, origin: 'http://127.0.0.1:' + mock.address().port, email:'fixture@example.invalid', password:'fixture-password'}
  const kb = live?.kb ?? 'orders'
  const connection = await admin(root + 'manage/knowledge-connect', credentials)
  assert.ok(connection.options.some(entry => entry.kb === kb))
  const knowledge = await admin(root + 'manage/knowledge-save', {...credentials, kb})
  const revision = knowledge.revision
  assert.equal(revision, 1)
  const question = await buyer(root + 'knowledge/ask', {revision,query:'工单 车间'})
  assert.ok(question.hits.some(hit => hit.excerpt.includes('车间') && hit.title))
  console.log('PASS knowledge question with document evidence')
  const evidence = async (actor, stage, basis, target, additional = {}) => {
    const requestId = randomUUID()
    const result = await actor(root + 'knowledge/search', {revision,requestId,stage,query:'工单 车间',model:true, ...basis})
    assert.ok(result.hits.some(hit => hit.excerpt.includes('车间') && hit.title))
    if (!live) assert.equal(result.hits[0].title, '工单规则')
    console.log('PASS retrieval', stage, result.hits.length)
    assert.ok(result.ticket)
    return {requestId, knowledge:{ticket:result.ticket, decisions:result.hits.map(({ref}) => ({ref, target, note:'核对车间权限', ...additional}))}}
  }
  const submit = (api, kind, base, content, ancestors = {}) =>
    api(root + 'records', { kind, base, content, ...ancestors })
  const req = await submit(
    buyer,
    'req',
    0,
    {
      title: '工单默认显示未完成',
      background: '当前列表包含任何状态',
      goal: '默认只显示待办',
      detail: '全部仅限本人授权车间',
      cases: [{ scene: '切换全部', expected: '仅显示授权车间的工单' }],
      notes: '',
    },
    await evidence(buyer, 'req', {base:0}, '详细需求'),
  )
  const num = req.num
  const design = await submit(
    designer,
    'design',
    0,
    {
      business: '默认未完成，可切换全部',
      technical: '先校验授权，再筛选状态',
      ui: '默认未完成',
      tasks: '修改查询',
      verify: '跨车间隔离',
    },
    { num, parent: req.id, ...await evidence(designer,'design',{num,parent:req.id,base:0},'技术设计') },
  )
  const plan = await submit(
    coder,
    'devDesign',
    0,
    {
      doc: {
        type: 'blocknote',
        version: 1,
        blocks: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '默认过滤已完成工单；全部状态始终检查车间权限。', styles: {} }],
          },
        ],
      },
    },
    { num, parent: design.id, ...await evidence(coder,'devDesign',{num,parent:design.id,base:0},'核心业务逻辑') },
  )
  const buildHome = join(home, 'developer')
  const developerParent = join(buildHome, 'development', String(coder.uid), String(sid))
  const developer = join(developerParent, 'work')
  const testerHome = join(home, 'tester')
  mkdirSync(developerParent, { recursive: true })
  git('clone', '-q', remote, developer)
  const source = join(developer, 'orders.mjs')
  const v1 = readFileSync(source, 'utf8')
    .replace('orders, actor)', "orders, actor, status = 'open')")
    .replace('canView(order, actor))', 'canView(order, actor) && !order.closed)')
  const v2 = v1.replace('&& !order.closed', "&& (status === 'all' || !order.closed)")
  const tests = `import assert from 'node:assert/strict'
  import { listOrders } from './orders.mjs'
  const actor = {workshops: ['A']}
  const orders = [{id:1,workshop:'A',closed:false},{id:2,workshop:'A',closed:true},{id:3,workshop:'B',closed:false}]
  assert.deepEqual(listOrders(orders, actor).map(row=>row.id), [1])
  assert.deepEqual(listOrders(orders, actor, 'all').map(row=>row.id), [1,2])
  assert.deepEqual(listOrders(orders, {workshops:[]}, 'all'), [])
  `
  for (const [index, sourceText] of [v1, v2].entries()) {
    writeFileSync(source, sourceText)
    writeFileSync(join(developer, 'orders.test.mjs'), index ? tests : tests.split('\n').slice(0, 5).join('\n'))
    writeFileSync(join(developer, 'acceptance.test.mjs'), tests)
    execFileSync(process.execPath, [join(developer, 'orders.test.mjs')])
    git('-C', developer, 'add', '.')
    git(
      '-C',
      developer,
      '-c',
      'user.name=Developer',
      '-c',
      'user.email=dev@example.invalid',
      'commit',
      '-qm',
      index ? 'Fix all states' : 'Add default open filter',
    )
    const commit = sha(developer)
    const dev = await submit(
      coder,
      'dev',
      index,
      {
        bindingId: bound.bindingId,
        sha: commit,
        changes: '筛选列表',
        self: '实际运行 Node 断言通过',
        notes: '',
      },
      { num, parent: plan.id, ...await evidence(coder,'dev',{num,parent:plan.id,base:index,sha:commit},'自测情况') },
    )
    const endpoint = root + 'delivery/' + dev.id
    assert.equal((await qa(endpoint)).status, 'pending')
    const settings = (actor, action, workspace) => ({
      target: new URL(origin),
      session: actor.session,
      user: actor.uid,
      sid,
      recordId: dev.id,
      home: workspace,
      fixtures,
      action,
    })
    await assert.rejects(prepareDelivery(settings(qa, 'verify', testerHome)), /尚未交付/)
    const execute =
      process.env.VIBE_FIRST_DELIVERY_BROWSER === '1'
        ? (await import('./delivery-browser.mjs')).checkDeliveryBrowser
        : (_, options) => prepareDelivery(options)
    await execute(coder, settings(coder, 'push', buildHome))
    const verified = await execute(qa, settings(qa, 'verify', testerHome))
    assert.equal(verified.sha, commit)
    const tester = verified.path
    assert.equal(sha(tester), commit)
    assert.equal((await qa(endpoint)).status, 'verified')
    const discovered = await executeTesting(tester, commit)
    assert.ok(discovered.files.includes('acceptance.test.mjs'))
    const check = await executeTesting(tester, commit, ['acceptance.test.mjs'])
    assert.equal(check.counts.fail, index ? 0 : 1)
    assert.equal(check.counts.pass, index ? 1 : 0)
    const session = { sid, num, record: dev.id, verified: true }
    await loadTesting(session, (_session, path) => qa(path))
    assert.equal(session.sha, commit)
    assert.deepEqual(
      session.sources.map((row) => row.kind),
      ['req', 'design', 'devDesign', 'dev'],
    )
    const status = index ? '通过' : '未通过'
    const report = validateTestingDraft(session, {
      action: 'report',
      environment: '独立 Git 副本 ' + commit,
      issues: index ? '本轮未发现异常' : '全部状态漏掉已完成工单',
      cases: [
        [
          'TC-01 默认未完成、全部及车间隔离',
          '执行验收断言',
          '工单编号匹配授权和筛选条件',
          index ? '验收断言全部通过' : '全部状态返回 [1]，预期 [1,2]',
          status,
          JSON.stringify(check),
        ],
      ],
    })
    await submit(
      qa,
      'test',
      index,
      {
        result: status,
        environment: report.environment,
        issues: report.issues,
        cases: report.cases.map(([scene, , expected, actual]) => ({ scene, expected, actual })),
      },
      { num, parent: dev.id, ...await evidence(qa,'test',{num,parent:dev.id,base:index,sha:commit},'测试项',{cases:['TC-01']}) },
    )
  }
  const history = await admin(root + 'records')
  assert.equal(history.length, 7)
  for (const row of history.filter((r) => r.parent))
    assert.ok(history.some((p) => p.id === row.parent && p.num === row.num))
  const reports = history.filter((row) => row.kind === 'test')
  assert.deepEqual(
    reports.map((row) => row.content.result),
    ['通过', '未通过'],
  )
  assert.notEqual(reports[0].parent, reports[1].parent)
  for (const report of reports) {
    const delivery = history.find((row) => row.id === report.parent)
    assert.equal(delivery.kind, 'dev')
    assert.ok(report.content.environment.endsWith(delivery.content.git.sha))
    assert.equal(delivery.parent, plan.id)
  }
  console.log(
    'PASS unified WeKnora knowledge, distinct API roles, independent Git checkout and actual failure, repair and retest',
  )

  for (const record of history) {
    const stored = await admin(root + 'board/records/' + record.id)
    assert.equal(stored.knowledge.references[0].ref, 'K1')
    assert.equal(stored.knowledge.references[0].note, '核对车间权限')
  }
  console.log('PASS persisted knowledge references across all seven stage records')
} finally {
  if (!live) mock.close()
  await db.end()
}
