import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import * as workspace from '../plugin/dev-workspace.mjs'
import { snapshot, packet } from '../plugin/skills/vibe-development/scripts/execution.mjs'
const simulate = process.argv.includes('--simulate-tap')
if (simulate) {
  assert.match(process.env.PGDATABASE, /^vibe_skills_[0-9a-f]{20}$/)
  // Contract test only. No test code runs and no alternate execution path ships with the plugin.
  mock.module('../plugin/dev-workspace.mjs', {
    namedExports: {
      ...workspace,
      async test(t) {
        assert.deepEqual(t.plan.scope.files, ['src/orders.js', 'src/orders.test.mjs'])
        const command = 'node --test --test-isolation=none src/orders.test.mjs'
        const observed = 'SIMULATED TAP for synthetic fixture only\n# pass 2\n# fail 0'
        const { fingerprint, changed } = snapshot(t.cwd, t.plan)
        const results = t.plan.steps.map((step) => ({ step: step.id, command, observed, exit: 0, fingerprint }))
        return { command, observed, results, changed, artifact: packet(t.cwd, t.plan, results) }
      },
    },
  })
}
const { installSessions } = await import('../plugin/session.mjs')
import { installSkills } from '../plugin/skill-provider.mjs'
import { fixture } from './design-session-fixture.mjs'
import { client, home, origin, password } from '../scripts/local-client.mjs'

assert.match(process.env.PGDATABASE, /^vibe_skills_[0-9a-f]{20}$/)
const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'MES', name: '合成制造系统', description: '' })
const root = 'systems/' + sid
const { parent, sha, git } = await fixture(admin, root, home, { editable: true })
const useRepositories = (await admin(root + '/settings')).repos.map(r => r.bindingId)
const paths = {
  design: 'references/verify.md',
  devDesign: 'references/design-review.md',
  dev: 'references/code-review.md',
  test: 'prompts/report.md',
}
import {enableDictionary,checkDictionary,checkToolSource} from './mcp-fixture.mjs'
const enabled = {}
const configs = {}
for (const stage of ['devDesign', 'dev']) {
  const path = root + '/policies/' + stage
  const { config } = await admin(path)
  configs[stage] = config
  const disabled = await admin(path, { revision: 0, config: {allowModel: false} })
  await admin(path, { revision: disabled.revision, config: configs[stage] })
}
for (const item of (await admin(root + '/skills')).items.slice(1)) {
  const { stage } = item
  const path = root + '/skills'
  const { id } = await admin(path + '/drafts', { version: item.version })
  const files = (await admin(path + '/drafts/' + id)).files
  await admin(path + '/drafts/' + id + '/edit', {
    revision: 1,
    changes: { [paths[stage]]: files[paths[stage]] + '\nMEStest-' + stage },
  })
  const { version } = await admin(path + '/drafts/' + id + '/publish', { revision: 2 })
  await admin(path + '/select', { changes: [{ stage, version, revision: 0 }] })
  await admin(path + '/stages', { stage, version, enabled: true, revision: 0 })
  enabled[stage] = String(version)
}
const composite = process.env.VIBE_COMPOSITIONS === '1'
const response = await fetch(origin + '/vibe/api/login', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', 'x-vibe': '1' },
  body: JSON.stringify({ username: 'admin', password }),
})
const cookie = response.headers.get('set-cookie').split(';')[0]
if(composite){
  const {ZipFile}=await import('yazl')
  const {buffer}=await import('node:stream/consumers')
  const zip=new ZipFile(), body=buffer(zip.outputStream)
  zip.addBuffer(Buffer.from('---\nname: trace-ac\ndescription: Map acceptance criteria\n---\nCheck AC-01 and AC-02.'),'SKILL.md')
  zip.end()
  const upload=await fetch(origin+'/vibe/api/'+root+'/methods/new/upload?revision=0&defaultRevision=0',{
    method:'POST',headers:{origin,cookie,'content-type':'application/octet-stream','x-vibe':'1'},body:await body
  })
  assert.equal(upload.status,200)
  for(const stage of Object.keys(paths))await admin(root+'/compositions/'+stage,{
    revision:0,defaultRevision:0,items:[{key:'trace-ac',required:true}]
  })
}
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

const handler = installSessions(ctx, origin, home, new Map([['desktop', cookie]]))
const bridge = createServer((req, res) => handler(req, res, cookie))
bridge.listen(0, '127.0.0.1')
await once(bridge, 'listening')
async function post(path, body) {
  const r = await fetch('http://127.0.0.1:' + bridge.address().port + '/vibe/api/' + path, {
    method: 'POST',
    headers: { 'x-vibe': '1', 'x-vibe-user': '1' },
    body: JSON.stringify({ sid, num: 1, ...body }),
  })
  const data = await r.json()
  assert.equal(r.status, 200, data.error)
  return data
}
async function open(stage, params) {
  const kind = stage === 'test' ? 'testing' : stage === 'design' ? 'design' : 'development'
  const { id, root, prompt } = await post(kind + '-session', kind === 'testing' ? params : {...params, useRepositories})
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

  agent.options = { provider: 'deepseek-official', model: 'host-selected', reasoningEffort: 'high' }
  const tool = kind === 'development' ? 'vibe_dev' : kind === 'testing' ? 'vibe_test' : 'vibe_design'
  const act = (action, args = {}) =>
    tools.get(tool)({ action, ...args }, { agent, signal: new AbortController().signal })
  say(prompt)
  await assert.rejects(act('unknown'), /context|另开/)
  const data = JSON.parse(await act('context'))
  assert.equal(data.skillSource.version, enabled[stage])
  assert.ok((data.skill ?? data.技能).includes('MEStest-' + stage))
  assert.equal(providers.size, 0)
  if(composite){
    assert.equal(data.composition.items[0].key,'trace-ac')
    const slot={position:1,attempt:1}
    const progress=JSON.parse(await act('method_progress'))
    assert.equal(progress.ready,false)
    const read=JSON.parse(await act('method_read',slot))
    assert.match(read.method.files['SKILL.md'],/AC-01/)
    const done=JSON.parse(await act('method_result',{...slot,summary:'核对验收范围',evidence:['范围对应 AC-01 与 AC-02，测试结果另行验证']}))
    assert.equal(done.ready,true)
  }
  await checkDictionary(data,act)
  return { act, say, id, data }
}
const files = ['src/orders.js', 'src/orders.test.mjs']
const answers = [
  '## 详细设计\nAC-01 AC-02 D-01 默认待办，允许全部\n修改 src/orders.js 和新增 src/orders.test.mjs \n按工单验证',
  {
    findings: [],
    checks: [],
    traces: [
      {
        ac: ['AC-01', 'AC-02'],
        input: '两条工单 open 和 closed',
        derivation: '只保留 open，切换全部恢复两条',
        expected: '一条和两条',
        mutant: '默认包含 closed 时为两条',
      },
    ],
  },
  { change: '限定默认状态', test: 'node --test src/orders.test.mjs', expected: '两项通过', onFailure: '检查实现' },
  { corrections: [], advisories: [] },
]
const models = []
ctx.llm = {
  async *stream(request) {
    assert.equal(request.provider, 'deepseek-official')
    assert.equal(request.model, 'host-selected')
    assert.ok(!('reasoningEffort' in request))
    assert.ok(!('maxTokens' in request) && !('temperature' in request))
    models.push(request.system)
    const value = answers.shift()
    assert.ok(value)
    yield { type: 'text-delta', text: typeof value === 'string' ? value : JSON.stringify(value) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  },
}
const latest = async (kind) => {
  const record = (await admin(root + '/board/requirements/1')).records.find((r) => r.kind === kind)
  assert.ok(record, kind)
  const { skillSource } = await admin(root + '/board/records/' + record.id)
  assert.equal(skillSource.stage, kind)
  if(composite){
    assert.equal(skillSource.methods[0].status,'completed')
    assert.equal(skillSource.methods[0].key,'trace-ac')
  }
  checkToolSource(skillSource)
  assert.equal(String(skillSource.version), enabled[kind])
  assert(!skillSource.sessionId)
  assert.equal(skillSource.policy.revision, configs[kind] ? 2 : 0)
  if (configs[kind]) assert.deepEqual(skillSource.policy.config, configs[kind])
  return record
}
try {
  await enableDictionary(admin,root)
  const a = await open('design', { parent: parent.id, record: null })
  await a.act('draft', {
    business: '工单',
    technical: 'src/orders.js',
    ui: '菜单',
    tasks: 'D-01',
    verify: 'AC-01 AC-02',
  })
  a.say('提交方案')
  assert.match(await a.act('submit'), /已提交/)
  const scheme = await latest('design')
  await admin(
    root + '/records',
    {
      kind: 'design',
      parent: parent.id,
      num: 1,
      base: 1,
      requestId: randomUUID(),
      designSession: { scope: (await admin(root + '/design-session?useRepositories=1')).scope, sha, references: [] },
      content: { business: '业务', technical: '技术', ui: '界面', tasks: '任务', verify: '验证' },
    },
    409,
  )
  console.log('PASS design context, Git scope, confirmed submission, provenance')
  await admin(root + '/stage-runs', { sessionId: randomUUID(), num: 1, parent: scheme.id,
    base: 0, stage: 'devDesign' }, 409)
  const b = await open('devDesign', { parent: scheme.id, record: null })
  await assert.rejects(b.act('plan'), /另开编码/)
  const output = await b.act('design')
  assert.match(output, /src\/orders/)
  assert(!models[0].includes('MEStest-devDesign'))
  assert(models[1].includes('MEStest-devDesign'))
  b.say('提交开发设计')
  assert.match(await b.act('save'), /已提交开发设计/)
  const detail = await latest('devDesign')
  console.log('PASS independent detail generation and review, no coding, confirmed save')
  const c = await open('dev', { parent: scheme.id, record: detail.id, coding: true })
  await assert.rejects(c.act('design'), /另开详细设计/)
  await assert.rejects(c.act('plan', { files }), /确认/)
  c.say('确认开发设计，开始编码和自测')
  await c.act('plan', { files })
  await c.act('edit', { path: files[0], from: "mode = 'all'", to: "mode = 'pending'" })
  await c.act('edit', {
    path: files[0],
    from: 'row.status === mode',
    to: "mode === 'pending' ? ['open','active'].includes(row.status) : row.status === mode",
  })
  await c.act('edit', {
    path: files[1],
    from: '',
    to: "import {test} from 'node:test';import assert from 'node:assert/strict';import {orchidFilter492} from './orders.js';const rows=[{status:'open'},{status:'closed'}];test('AC-01',()=>assert.deepEqual(orchidFilter492(rows),[rows[0]]));test('AC-02',()=>assert.deepEqual(orchidFilter492(rows,'all'),rows))",
  })
  const tested = JSON.parse(await c.act('test'))
  assert.equal(tested.changes.split('\n')[0], 'Git 核验的变更文件　' + files.join('、'))
  assert(!models[2].includes('MEStest-dev'))
  assert(models[3].includes('MEStest-dev'))
  c.say('提交代码并登记开发')
  assert.match(await c.act('submit'), /已登记/)
  const dev = await latest('dev')
  assert.equal(git('rev-parse', 'HEAD'), sha)
  console.log(
    'PASS coding boundary, confirmed plan, isolated edit, review, local commit, trace',
    simulate ? '(SIMULATED test result)' : '(real node tests)',
  )
  const d = await open('test', { record: dev.id })
  const readReport = async () => (await post('testing-session/report', { record: dev.id, id: d.id })).report
  const cases = [['TC-01 默认', '打开', '待办']]
  await d.act('plan', { cases })
  const first = await readReport()
  await d.act('report', { cases: [[...cases[0], '', '未执行', '待验收']], environment: '隔离', issues: '待验证' })
  const next = await readReport()
  assert(next.stageProof.revision > first.stageProof.revision)
  const submit = {
    num: 1,
    base: 0,
    kind: 'test',
    requestId: randomUUID(),
    parent: dev.id,
    content: {
      result: '未完成',
      environment: '隔离',
      issues: '待验证',
      cases: [{ scene: 'TC-01 默认', expected: '待办', actual: '' }],
    },
  }
  const record = async (stageProof, status) => {
    const res = await fetch(origin + '/vibe/api/' + root + '/records', {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json', 'x-vibe': '1' },
      body: JSON.stringify({ ...submit, stageProof }),
    })
    const data = await res.json()
    assert.equal(res.status, status, data.error)
    return data
  }
  await record(first.stageProof, 409)
  const saved = await record(next.stageProof, 200)
  assert.deepEqual(await record(next.stageProof, 200), saved)
  await latest('test')
  const retry = await open('test', { record: dev.id, retest: saved.id })
  assert.equal((await post('testing-session/report', { record: dev.id, id: retry.id })).retest, saved.id)
  assert.match(retry.data.skill, /prompts\/retest.md/)
  assert.match(retry.data.history, /TC-01/)
  await admin(root + '/stage-runs/' + retry.data.skillSource.runId + '/stop', {})
  await assert.rejects(retry.act('plan', { cases }), /失效/)
  console.log('PASS test plan, report supersession, adoption proof, idempotency, retest, stop')
} finally {
  bridge.close()
}
