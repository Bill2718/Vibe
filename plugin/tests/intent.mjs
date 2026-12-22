import assert from 'node:assert/strict'
import { requireIntent } from '../submission-intent.mjs'

const task = {number: 'BMS-0013'}
for (const [kind, text, sameTurn = false] of [
  ['req', '请提交 BMS-0013 的需求'],
  ['req', '好的，直接提交'],
  ['design', '提交这份方案'],
  ['design', '把标题改为“项目列表”，然后提交', true],
  ['devDesign', '把开发设计第二节完善，改完直接提交', true],
  ['devDesign', '提交 BMS-0013 开发设计，然后开始编码和自测'],
  ['dev', '请登记本次开发'],
  ['dev', '按开发设计实现工单导出，复用现有方法，做最小改动。请直接完成编码和自测，仅在本机提交本次变更并在 Vibe 登记本次开发，不推送。简洁执行，无需额外文档。'],
  ['dev', '请在 Vibe 登记本次开发'],
  ['dev', '把当前提交登记到 Vibe'],
  ['test', '测试结论未通过，请提交测试报告'],
]) assert.doesNotThrow(() => requireIntent(text, kind, sameTurn, task), text)

for (const text of ['仅在本机提交本次变更，不推送','在本机提交代码并不要在 Vibe 登记本次开发',
  '如果通过，仅在本机提交本次变更并在 Vibe 登记本次开发','仅在本机提交本次变更并在 Vibe 登记本次开发吗？',
  '“仅在本机提交本次变更并在 Vibe 登记本次开发”']) {
  assert.throws(() => requireIntent(text,'dev'),text)
}
for (const text of [
  '不能提交', '不要提交', '没必要提交', '不想提交，我先看看',
  '我还没决定，提交需求', '我不同意，提交需求',
  '提交需求吗', '我考虑过，提交需求', '提交需求，只是讨论',
  '假定我们已经完成，提交需求', '模拟一下，提交需求',
  '领导说，提交需求', '用户说，提交需求', '我刚才说过，提交需求',
  '> 提交需求', '“提交需求”', '“提交需求', '请把“不要提交”改成提交需求',
  '提交需求，暂时不做',
  '提交 BMS-0014 的需求', '提交需求，提交方案',
  '提交测试报告', '修改之后提交', '将此标题更新后提交',
]) assert.throws(() => requireIntent(text, 'req', false, task), text)
assert.throws(() => requireIntent('提交 BMS-0014 的详细设计', 'devDesign', false, task))
assert.throws(() => requireIntent('提交代码并推送Git', 'dev', false, task))
assert.doesNotThrow(() => requireIntent('不要改标题，补充技术设计后直接提交方案','design',true))
assert.doesNotThrow(() => requireIntent('不要修改标题，修改后直接提交方案','design',true))
assert.throws(() => requireIntent('改完先不要提交','design',true))
assert.doesNotThrow(() => requireIntent('同意按开发设计 V1 实施，限定当前隔离工单仓库。请用 DSH 原生工具直接改 src/orders.mjs，使用 node 断言自测默认、全部、空数组、单状态兼容及顺序。成功后 git commit 到当前本地分支，保留测试结果。请登记本次开发。','dev'))
assert.doesNotThrow(() => requireIntent('三次完成后，直接提交开发设计。简短回复。','devDesign',true))
assert.doesNotThrow(() => requireIntent('提交需求，下一阶段怎么做','req',true,task))
console.log('PASS explicit submission intents and ambiguous, conditional, quoted, or denied requests')
for (const statement of ['如果明天有空，就改一下内容，提交方案','提交方案？这只是个问题','我没说，提交方案','提交方案，先不要执行','这只是例子，提交方案','假设现在，提交方案']) {
  assert.throws(()=>requireIntent(statement,'design',true),statement)
}

const targets = { req:'需求', design:'方案', devDesign:'开发设计', dev:'开发登记', test:'测试报告' }
for (const [kind, label] of Object.entries(targets)) {
  const command = '确认提交当前' + label
  for (const text of [command, '我确认提交本次' + label + '。', '请确认提交这次' + label, '确认提交 BMS-0013 当前' + label]) {
    assert.doesNotThrow(() => requireIntent(text, kind, false, task), text)
  }
  for (const other of Object.keys(targets)) {
    if (other !== kind) assert.throws(() => requireIntent(command, other, false, task), /未确认/, other + ' ' + command)
  }
  for (const text of [
    '确认', '请确认一下提交当前' + label, '请勿' + command, '不' + command,
    '如果通过，' + command, '是否' + command, command + '？', '“' + command + '”',
    '> ' + command, '用户说，' + command, command + '，取消提交', command + '，提交需求',
    'BMS-0014 ' + command, '待确认后提交当前' + label,
  ]) assert.throws(() => requireIntent(text, kind, false, task), /未确认/, text)
  if (kind !== 'dev') assert.throws(() => requireIntent('修改标题，' + command, kind, false, task), /上一稿/)
}
assert.doesNotThrow(() => requireIntent('确认登记本次开发', 'dev'))
assert.throws(() => requireIntent('确认提交代码', 'dev'), /未确认/)
assert.throws(() => requireIntent('确认提交', 'dev'), /未确认/)
console.log('PASS explicit confirmations, stage isolation and rejection guards across all five stages')
