import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSessions } from '../plugin/session.mjs'

const home = await mkdtemp(join(tmpdir(), 'vibe-req-graph-'))
let version = null
let submitted
const queries = []
const server = createServer(async (req, res) => {
  const send = (body, status = 200) =>
    res
      .writeHead(status, {
        'content-type': 'application/json',
      })
      .end(JSON.stringify(body))
  const path = req.url.replace('/vibe/api/', '')
  if (path === 'me')
    return send({
      user: { id: 1, name: '业务员' },
      systems: [{ id: 1, code: 'PO', name: '采购', roles: ['req'], enabled: true, graphVersion: version }],
    })
  if (path.includes('/board/requirement-context?')) return send({ systemTotal: 0, items: [] })
  if (path.endsWith('/board/records/9')) return send({ content: { title: '撤回申请' } })
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  if (path.startsWith('systems/1/graph/')) {
    const ticket = randomUUID()
    queries.push({ path, body, ticket })
    return send({ version, ticket, hits: [{ id: 'withdraw', title: '撤回' }], warnings: [] })
  }
  if (path === 'systems/1/records') {
    submitted = body
    return send({ num: 1, version: 1, id: 9 })
  }
  send({ error: 'unexpected path' }, 404)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const fns = new Map()
  installSessions(
    {
      tools: {
        guard() {},
        register(tool) {
          fns.set(tool.name, tool.execute)
        },
      },
    },
    'http://127.0.0.1:' + server.address().port,
    home,
    new Map([['device', 'session=x']]),
  )
  const session = { id: randomUUID(), events: [] }
  const exec = { agent: { session } }
  const say = (text) =>
    session.events.push({
      type: 'user/message',
      data: { source: { kind: 'user', rpcId: randomUUID() }, content: [{ type: 'text', text }] },
    })
  const call = (action, args) => fns.get('vibe_requirement')({ action, ...args }, exec)
  const draft = {
    title: '撤回申请',
    background: '申请已发起',
    goal: '可以撤回',
    detail: '允许申请人撤回',
    cases: [{ scene: '申请人撤回', expected: '恢复草稿' }],
  }
  say('Vibe PO 新建需求')
  assert.equal(
    JSON.parse(await fns.get('vibe_connect')({ action: 'new', code: 'PO' }, exec)).graphVersion,
    null,
  )
  await assert.rejects(call('draft', draft), /尚未发布/)
  version = 1
  await assert.rejects(call('get_workflow', { query: 'withdraw' }), /本轮图谱返回/)
  assert.equal(JSON.parse(await call('search_business', { query: '撤回' })).ticket, undefined)
  await call('get_workflow', { query: 'withdraw' })
  version = 2
  await assert.rejects(call('draft', draft), /当前图谱版本/)
  say('采购申请提交后可以撤回')
  await call('search_business', { query: '申请 撤回' })
  await call('get_workflow', { query: 'withdraw' })
  await call('draft', draft)
  say('提交需求')
  assert.match(await call('submit'), /PO-0001.*V1/)
  assert.deepEqual(submitted.graph, { version: 2, tickets: queries.slice(-2).map(({ ticket }) => ticket) })
  assert.equal(queries.at(-1).body.base, 0)
  console.log('PASS graph readiness, version change, bounded expansion, and ticketed submission')
} finally {
  await new Promise((resolve) => server.close(resolve))
  await rm(home, { force: true, recursive: true })
}
