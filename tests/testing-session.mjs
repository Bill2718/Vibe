import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeTesting } from '../plugin/testing-execution.mjs'
import { registerTesting, validateTestingDraft } from '../plugin/testing-session.mjs'

const task = { record: 5, sha: 'a'.repeat(40), round: { id: 'round', hits: [{ ref: 'K1' }] } }
const args = {
  action: 'report',
  cases: [['TC-01 仅本人', '撤回', '不允许', '成功拒绝', '通过', '页面提示无权']],
  environment: '隔离环境',
  issues: '无',
  refs: [['K1']],
}
assert.throws(() => validateTestingDraft(task, args), /核对交付/)
assert.throws(
  () => validateTestingDraft({ ...task, verified: true }, { ...args, refs: [['K2']] }),
  /知识引用/,
)
const draft = validateTestingDraft({ ...task, verified: true }, args)
assert.equal(draft.devId, 5)
assert.equal(draft.round, 'round')
assert.deepEqual(draft.cases, args.cases)

// Aggregate execution counts cannot be reused as individual business observations.
{
  const state = { testing: true, verified: true, sha: task.sha, record: 5,
    execution: { exit: 0, counts: { pass: 3 } } }
  let tool
  registerTesting({ tools: { register: spec => { tool = spec } } }, {
    tasks: new Map([['test', state]]), authorize: async () => {},
    messagesOf: session => session.events, utterance: message => message
  })
  const session = {id:'test', events:['确认运行测试']}
  const report = { ...args, refs: undefined }
  const save = async () => JSON.parse(await tool.execute(report, {agent:{session}}))
  assert.equal((await save()).saved, false)
  assert.equal(state.report, undefined)
  session.events.push('实际观测为成功拒绝，页面提示无权')
  assert.match((await save()).draft.issues, /仅文件级/)
}

if (process.platform === 'darwin' && !process.argv.includes('--session-only')) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'vibe-test-session-')))
  try {
    // A parent project's module conventions must not affect this delivery.
    await writeFile(join(parent, 'package.json'), '{"type":"commonjs"}')
    const cwd = await mkdtemp(join(parent, 'delivery-'))
    const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git(['init', '-q'])
    await writeFile(
      join(cwd, 'orders.test.js'),
      `import { test } from 'node:test'
import assert from 'node:assert/strict'
test('check valid case', () => assert.equal(1,1))
test('capture failure', () => assert.equal(1,2))
`,
    )
    git(['add', '.'])
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'])
    const sha = git(['rev-parse', 'HEAD'])
    const listed = await executeTesting(cwd, sha)
    assert.deepEqual(listed.files, ['orders.test.js'])
    await assert.rejects(executeTesting(cwd, sha, ['../escape.test.mjs']), /请选择/)
    const run = await executeTesting(cwd, sha, listed.files)
    assert.equal(run.exit, 1)
    assert.equal(run.counts.pass, 1)
    assert.equal(run.counts.fail, 1)
    await writeFile(join(cwd, 'package.json'), '{"type":"commonjs"}')
    git(['add', 'package.json'])
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'project module type'])
    const next = git(['rev-parse', 'HEAD'])
    const declared = await executeTesting(cwd, next, listed.files)
    assert.equal(declared.counts.pass, 0)
    assert.equal(declared.exit, 1)
    await writeFile(join(cwd, 'draft'), 'local')
    await assert.rejects(executeTesting(cwd, next), /测试副本/)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
  console.log('PASS native test execution')
} else console.log('Native test execution excluded')
console.log('PASS verified testing evidence and native report validation')

const { createServer } = await import('node:http')
const { installSessions } = await import('../plugin/session.mjs')
const home = await mkdtemp(join(tmpdir(), 'vibe-test-http-'))
const cookies = new Map([['browser', 'vibe=owner']])
const tools = new Map()
let guard
let testRole = true
let deliveryStatus = 'pending'
let host
const records = [
  { id: 5, kind: 'dev', parent: 4, version: 1, content: { git: { sha: task.sha } } },
  { id: 4, kind: 'devDesign', parent: 3, version: 1 },
  { id: 3, kind: 'design', parent: 1, version: 1 },
  { id: 1, kind: 'req', version: 1 },
]
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/vibe/api/testing-session')) return host(req, res, req.headers.cookie)
  const send = (value) => res.setHeader('content-type', 'application/json').end(JSON.stringify(value))
  if (req.url === '/vibe/api/me')
    return send({
      user: { id: 2 },
      systems: [
        {
          id: 1,
          enabled: true,
          roles: testRole ? ['test'] : ['req'],
          name: '采购',
        },
      ],
    })
  if (req.url.endsWith('/delivery/5')) return send({ status: deliveryStatus, canVerify: true, sha: task.sha })
  if (req.url.endsWith('/requirements/1')) return send({ records })
  const row = records.find((item) => req.url.endsWith('/records/' + item.id))
  if (row)
    return send({
      content: {
        detail: '仅本人可撤回',
        business: '校验本人',
        changes: '增加规则',
        self: '1 通过',
        ...row.content,
      },
    })
  res.writeHead(404).end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
try {
  host = installSessions(
    {
      tools: {
        register(spec) {
          tools.set(spec.name, spec)
        },
        guard(fn) {
          guard = fn
        },
      },
    },
    origin,
    home,
    cookies,
  )
  const post = (endpoint, body, cookie = 'vibe=owner') =>
    fetch(origin + '/vibe/api/testing-session' + endpoint, {
      method: 'POST',
      headers: { cookie, 'x-vibe': '1', 'x-vibe-user': '2' },
      body: JSON.stringify(body),
    })
  const start = await post('', { sid: 1, num: 1, record: 5 })
  assert.equal(start.status, 200)
  const session = await start.json()
  const exec = { agent: { session: { id: session.id, events: [] } } }
  assert.ok(guard({ ...exec, name: 'bash' }))
  assert.equal(guard({ ...exec, name: 'vibe_test' }), undefined)
  const testing = tools.get('vibe_test')
  const context = JSON.parse(await testing.execute({ action: 'context' }, exec))
  assert.equal(context.sha, task.sha)
  assert.equal(context.basis.length, 4)
  assert.equal(context.delivery.status, 'pending')
  for (const action of ['verify_delivery', 'list_tests', 'run_tests']) {
    const result = JSON.parse(await testing.execute({action}, exec))
    assert.equal(result.blocked, true)
    assert.equal(result.status, 'pending')
  }
  deliveryStatus = 'verified'
  const notLocal = JSON.parse(await testing.execute({action:'run_tests'}, exec))
  assert.equal(notLocal.status, 'unverified')
  assert.equal(notLocal.blocked, true)
  testRole = false
  await assert.rejects(testing.execute({ action: 'list_tests' }, exec), /测试角色/)
  testRole = true
  const cases = [['本人撤回', '打开待办', '可以撤回']]
  await testing.execute({ action: 'plan', cases }, exec)
  const payload = { sid: 1, record: 5, id: session.id }
  const read = await post('/report', payload)
  assert.deepEqual((await read.json()).report.draft, { devId: 5, sha: task.sha, cases })
  assert.equal((await post('/report', payload, 'vibe=other')).status, 400)
  testRole = false
  assert.equal((await post('/report', payload)).status, 400)
  testRole = true
  cookies.clear()
  assert.equal((await post('/report', payload)).status, 400)
  console.log(
    'PASS native testing session lineage, tool isolation, draft transfer, role revocation and logout',
  )
} finally {
  await new Promise((resolve) => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
