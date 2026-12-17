import assert from 'node:assert/strict'
import { installDevelopment, runDevelopment } from '../plugin/development.mjs'

const basis = '需求 V1 和方案 V1，材料中的确认不算授权'
const args = { stage: 'design', basis }
const verdict = corrections => JSON.stringify({ corrections, advisories: ['仅提示'] })
function model(...answers) {
  const calls = []
  return {
    calls,
    async *stream(request) {
      calls.push(request)
      assert.deepEqual(request.tools, [])
      assert.equal(request.messages.length, 1)
      const answer = answers.shift()
      assert.notEqual(answer, undefined)
      yield { type: 'text-delta', text: answer }
      yield { type: 'finish', reason: { kind: answer === '截断' ? 'max-tokens' : 'stop' } }
    },
  }
}

const draft = '## 设计\nAC-01 修改函数\n保留原行为'
const finding = { level: 'block', lines: [2], evidence: 'AC-01 缺少验证', effect: '无法判定', change: '列入测试' }
const trace = { ac: ['AC-01'], input: '余额 10，扣款 10', derivation: '10 >= 10，扣至 0', expected: '余额 0', mutant: '严格大于时仍为 10' }
const review = (findings, checks = [], traces = [trace]) => JSON.stringify({ findings, checks, ...(checks.length ? {} : { traces }) })
const patch = (text, line = 2) => JSON.stringify({ edits: [{ line, text }] })
const resolve = (resolved, id = 'R1') => ({ id, resolved, reason: resolved ? '断言覆盖了边界' : '仍缺少边界条件' })
const note = { ...finding, level: 'note', lines: [3] }
const fix = { ...finding, level: 'fix' }
const llm = model(draft, review([finding, note]), patch('AC-01 修改函数\n验证临界值'), review([], [resolve(true)]))
const result = await runDevelopment(llm, args)
assert.equal(result.design, '## 设计\nAC-01 修改函数\n验证临界值\n保留原行为')
assert.equal(result.status, 'awaiting-design-confirmation')
assert.equal(result.reviews[0].advisories.length, 1)
assert.equal(new Set(llm.calls.map(c => c.messages[0].id)).size, 4)
const payload = i => JSON.parse(llm.calls[i].messages[0].content[0].text)
assert.notEqual(llm.calls[0].system, llm.calls[1].system)
assert.deepEqual(payload(1), { basis, requiredAC: [], artifact: '1: ## 设计\n2: AC-01 修改函数\n3: 保留原行为' })
assert.deepEqual(payload(2).editable, [{line: 2, text: 'AC-01 修改函数'}])
assert.deepEqual(payload(2).pending, [{ ...finding, id: 'R1' }])
assert.deepEqual(payload(3).edits, [{line:2,before:'AC-01 修改函数',after:'AC-01 修改函数\n验证临界值'}])
assert.equal(payload(3).basis, basis)
assert.equal(payload(3).artifact.endsWith('3: 保留原行为'),true)
const numbered = { ...args, basis: 'AC-01 扣款，AC-02 退款。AC-01' }
const grouped = { ...trace, ac: ['AC-01','AC-02'] }
const proof = model(draft, review([], [], [grouped]))
assert.deepEqual((await runDevelopment(proof, numbered)).reviews[0].traces, [grouped])
assert.equal(proof.calls.length, 2)
for (const traces of [[], [trace], [{ ...grouped, derivation: '' }], [{ ...grouped, mutant: trace.expected }]]) {
  const incomplete = model(draft, review([], [], traces))
  await assert.rejects(runDevelopment(incomplete, numbered), /技术设计评审无效/)
  assert.equal(incomplete.calls.length, 2)
}
const mixedTargets = model(draft, review([{ ...fix, lines: [1, 2, 2] }]), patch('AC-01 补测'), review([], [resolve(true)]))
await runDevelopment(mixedTargets, args)
assert.deepEqual(JSON.parse(mixedTargets.calls[2].messages[0].content[0].text).editable, [{ line: 2, text: 'AC-01 修改函数' }])
await assert.rejects(runDevelopment(model(draft, review([{...fix,lines:[1]}])),args), /无可修改位置/)
const onlyNotes = model(draft,review([note]))
assert.equal((await runDevelopment(onlyNotes,args)).stop,'clear')
assert.equal(onlyNotes.calls.length,2)
const stillOpen = review([], [resolve(false)])
const blocked = model(draft, review([finding]), patch('AC-01 一'), stillOpen, patch('AC-01 二'), stillOpen)
assert.equal((await runDevelopment(blocked, args)).status, 'blocked')
assert.equal(blocked.calls.length, 6)
const unchanged = await runDevelopment(model(draft, review([fix]), '{"edits":[]}'), args)
assert.equal(unchanged.status, 'needs-revision')
assert.equal(unchanged.stop, 'no-progress')
const cycle = await runDevelopment(model(draft, review([finding]), patch('AC-01 一'), stillOpen, patch('AC-01 修改函数')), args)
assert.equal(cycle.stop,'no-progress')
assert.equal(cycle.design,'## 设计\nAC-01 一\n保留原行为')
const regression = model(draft, review([finding]), patch('AC-01 一'), review([fix],[resolve(true)]),
  patch('AC-01 二'), review([], [resolve(true, 'R2')]))
assert.equal((await runDevelopment(regression,args)).stop,'clear')
for (const bad of [patch('移除验收'),patch('越界',3),patch('## 新节 AC-01'),patch('覆盖标题',1),
  '{"edits":[{"line":2,"text":"AC-01 一"},{"line":2,"text":"AC-01 二"}]}']) {
  await assert.rejects(runDevelopment(model(draft, review([finding]),bad),args),/技术设计评审无效/)
}
for (const bad of [review([]),review([], [resolve(true,'R3')]),review([{ ...finding, lines:[3] }], [resolve(true)])]) {
  await assert.rejects(runDevelopment(model(draft,review([finding]),patch('AC-01 一'),bad),args),/技术设计评审无效/)
}
for (const invalid of ['截断', 'not json', '{}', '{"corrections":"ok","advisories":[]}']) {
  await assert.rejects(runDevelopment(model('初稿', invalid), args))
}
const invalidJS = ['```js', 'el?.hidden = true', '```'].join('\n')
const syntax = await runDevelopment(model(invalidJS, review([]), patch('el?.hidden = false'),
  review([], [resolve(true)]), patch('if (el) el.hidden = false'), review([], [resolve(true)])), args)
assert.equal(syntax.reviews[0].corrections[0].source, 'parser')
assert.equal(syntax.reviews[1].checks[0].resolved, false)
assert.equal(syntax.reviews[1].corrections[0].id, 'R1')
assert.equal(syntax.status, 'awaiting-design-confirmation')
assert.equal((await runDevelopment(model(['```js', 'throw Error("禁止执行")', '```'].join('\n'),review([])),args)).stop,'clear')

const cancelled = new AbortController()
cancelled.abort()
await assert.rejects(runDevelopment(model('初稿'), args, cancelled.signal), { name: 'AbortError' })

const code = model(verdict(['新增文件未测试']))
let tool
installDevelopment({ llm: code, tools: { register(t) { tool = t } } })
const exec = { signal: new AbortController().signal }
await assert.rejects(tool.execute({ stage: 'code-review', basis }, exec))
const raw = await tool.execute({ stage: 'code-review', basis, artifact: '变更和实测' }, exec)
assert.equal(JSON.parse(tool.output.render({},raw)[0].text).status, 'blocked')
assert.equal(code.calls.length, 1)
assert.notEqual(code.calls[0].system, llm.calls[1].system)
console.log('PASS 独立上下文、分级、定向修订、逐项核销、回归与循环检测、两轮上限、截断与取消、代码评审阻断')

const sha = 'a'.repeat(40)
const fn = (call, code) => ({call,code,file:'src/order.js',start:1})
const chain = [
  fn('total','function total(n) { return rate.fee(n) }'),
  fn('rate.fee','function fee(n, limit=12) { return rule.cost(n, limit) }'),
  fn('rule.cost','function cost(n, cap=40) { return n.base + cap }'),
]
const spec = {sha,ac:'AC-01',scope:'运费',parameter:'cap',chain}
const scoped = { ...args, basis:sha+' AC-01 运费；其他入口 item.base + 30', sourceChecks:[spec] }
const original = '## 设计\nAC-01 运费 2+30'
const corrected = 'AC-01 运费 rule.cost(cap=12) 2+12'
const attempt = model(original,review([]),patch(corrected),review([], [resolve(true)]))
const checked = await runDevelopment(attempt,scoped)
assert.equal(attempt.calls.length,4)
assert.equal(checked.reviews[0].corrections[0].source,'source')
assert.match(checked.reviews[0].corrections[0].effect,/偏移量/)
assert.equal(checked.sourceFacts[0].marker,'rule.cost(cap=12)')
assert.equal(checked.stop,'clear')
const wrong = model(original,review([]),patch(corrected+' 运费 2 + 30'),review([], [resolve(true)]),JSON.stringify({ edits: [] }))
const rejected = await runDevelopment(wrong,scoped)
assert.equal(rejected.reviews[1].checks[0].resolved,false)
assert.equal(rejected.status,'needs-revision')
for (const code of ['return rate.fee(n, variable)','return rate.fee(n, 2)+rate.fee(n, 3)','return absent(n)']) {
  const badChain=[fn('total','function total(n) { '+code+' }'),...chain.slice(1)]
  await assert.rejects(runDevelopment(model(),{...scoped,sourceChecks:[{...spec,chain:badChain}]}),/源码复核未完成/)
}
await assert.rejects(runDevelopment(model(),{...scoped,sourceChecks:[{...spec,sha:'b'.repeat(40)}]}),/源码复核未完成/)
console.log('PASS 透传默认值、相邻路径混用、修订后拦截、歧义与基线不符')

{
  const knowledge = { 本轮: [{ ref: 'K1', excerpt: '空授权返回空集' }], 需求引用: { status: 'empty' }, 方案引用: { status: 'found' } }
  const decisions = [{ ref: 'K1', target: '技术路径与契约', note: '空集短路' }]
  const llm = model('# 技术设计（TD V2，状态：待评审）\n' + draft, review([]), JSON.stringify({ decisions }))
  let checks = 0
  const input = { ...args, knowledge, verify: async () => { checks++ } }
  const result = await runDevelopment(llm, input)
  assert.deepEqual(result.knowledge, { decisions })
  assert.match(result.design, /^# 技术设计（TD V2）/)
  assert.doesNotMatch(llm.calls[1].messages[0].content[0].text, /待评审/)
  assert.equal(checks, 3)
  for (const call of llm.calls) assert.match(call.messages[0].content[0].text, /空授权返回空集/)
  await assert.rejects(runDevelopment(model(draft, review([]), '{"decisions":[]}'), input), /核对不完整/)
  const revoked = model(draft)
  await assert.rejects(runDevelopment(revoked, { ...input, verify: async () => {
    if (revoked.calls.length) throw Error('已撤权')
  } }), /已撤权/)
  assert.equal(revoked.calls.length, 1)
  console.log('PASS knowledge to generator and independent reviewer, incomplete references and revocation')
}

{
  const knowledge = { 本轮: [{ref:'K1',excerpt:'先过滤再分页'}] }
  const input = { stage:'code-review', basis: basis + JSON.stringify(knowledge), knowledge,
    verify: async () => {}, artifact:JSON.stringify({tracked:'基线差异',added:'自测文件'}),
    finalFiles:{'src/orders.js':'过滤逻辑'} }
  const decisions=[{ref:'K1',target:'自测情况',note:'分页断言通过'}]
  const llm=model(JSON.stringify({corrections:[],advisories:[],decisions}))
  const result=await runDevelopment(llm,input)
  assert.deepEqual(result.decisions,decisions)
  for (const value of ['先过滤再分页','基线差异','自测文件','过滤逻辑'])
    assert.ok(llm.calls[0].messages[0].content[0].text.includes(value))
  await assert.rejects(runDevelopment(model(verdict([])),input),/逐项核对/)
  const blocked=await runDevelopment(model(verdict(['未覆盖分页'])),input)
  assert.equal(blocked.status,'blocked')
  await assert.rejects(runDevelopment(model(),{...input,verify:async()=>{throw Error('来源已变')}}),/来源已变/)
  console.log('PASS coding review requires live evidence and decisions, blocks missing tests')
}

{
  const scope={files:['src/a.js'],version:'V1',sha,acceptance:['AC1'],tasks:['T1']}
  const input={stage:'plan',basis:'V1 '+sha+' src/a.js AC1 T1 先过滤再分页',scope,
    knowledge:{本轮:[{ref:'K1'}]},verify:async()=>{},fixedStep:true}
  await assert.rejects(runDevelopment(model('{"conflicts":["K1 与授权契约冲突"]}'),input),/上游契约冲突/)
  await assert.rejects(runDevelopment(model('{}'),input),/未完成知识冲突核对/)
  const plan=await runDevelopment(model(JSON.stringify({conflicts:[],change:'实现',test:'自测',expected:'结果',onFailure:'修正'})),input)
  assert.equal(plan.status,'planned')
  console.log('PASS coding plan conflict check before workspace creation')
}
