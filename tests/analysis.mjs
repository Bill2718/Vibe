import assert from 'node:assert/strict'
import { suggestions } from '../server/analysis.ts'
const targets = [
  { id: 'detail', kind: 'detail', value: '原文' },
  { id: 'case-1', kind: 'case', value: ['刷新', '保留'] },
]
const data = {
  suggestions: [
    { target: 'detail', value: '新内容', expected: '' },
    { target: 'case-1', value: '刷新', expected: '清空' },
    { target: 'case-2', value: '切换', expected: '保留' },
    { target: 'invalid', value: '系统字段', expected: '' },
  ],
}
const run = (mode, message) => suggestions(data, { targets, mode, messages: [message] })
assert.deepEqual(run('review', '检查遗漏'), [])
assert.deepEqual(run('revise', '只修改详细需求，保留验收表'), [{ target: 'detail', after: '新内容' }])
assert.deepEqual(
  run('create', '成稿').map((x) => x.target),
  ['detail', 'case-1', 'case+'],
)
assert.deepEqual(run('revise', '只改验收标准'), [{ target: 'case-1', after: ['刷新', '清空'] }])
console.log('PASS review, allowed targets, new acceptance rows, localized revision')

const { deepseek } = await import('../plugin/deepseek.mjs')
const conversation = [
  { role: 'system', content: '只写业务需求' },
  { role: 'user', content: '新增倍速' },
]
const selection = {provider:'deepseek-official',model:'host-selected'}
const signal = new AbortController().signal
const stream = (kind) => ({
  async *stream(request) {
    assert.equal(request.provider, 'deepseek-official')
    assert.equal(request.model, 'host-selected')
    assert.ok(!('maxTokens' in request) && !('temperature' in request) && !('reasoningEffort' in request))
    assert.deepEqual(request.tools, [])
    assert.equal(request.signal, signal)
    yield { type: 'reasoning-delta', text: 'ignored' }
    yield { type: 'text-delta', text: '{"value":' }
    yield { type: 'text-delta', text: '"新增倍速"}' }
    yield { type: 'finish', reason: { kind } }
  },
})
const generated = await deepseek(stream('stop'), conversation, {}, signal, [], selection)
assert.deepEqual(generated.parsed, { value: '新增倍速' })
await assert.rejects(deepseek(stream('error'), conversation, {}, signal, [], selection), /Incomplete/)
console.log('PASS DeepSeek provider routing, streaming and incomplete output rejection')

const tools = [{ name: 'search_git' }]
const calls = await deepseek(
  {
    async *stream(request) {
      assert.equal(request.tools, tools)
      yield {
        type: 'block-end',
        block: { type: 'tool-call', name: 'search_git', arguments: '{"terms":["区域"]}' },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
  },
  conversation,
  {},
  signal,
  tools,
  selection,
)
assert.deepEqual(calls.parsed.calls, [{ name: 'search_git', args: { terms: ['区域'] } }])

const { project } = await import('../server/analysis.ts')
const row = { id: 'E1', kind: 'implementation', path: 'ui.js', content: 'value = pressedShift ? 97 : 51' }
const fact = (summary) => ({ id: 'E1', summary })
const accurate = fact('按住 Shift 时为 97，平时为 51。')
assert.deepEqual(project({ facts: [accurate, fact('默认速度为 5。'), fact('速度为 9.7。')] }, [row]), [
  accurate,
])
assert.deepEqual(project({ facts: [accurate] }, [{ ...row, kind: 'test' }]), [])

// The design editor writes paragraphs, never a requirement table's expected cell.
const { designOutput } = await import('../server/design.ts')
const paragraphs = ['business', 'technical', 'ui', 'tasks', 'verify'].map((target) => ({
  target,
  value: '段落正文',
}))
for (const expected of [undefined, '', null, []]) {
  const suggestions = paragraphs.map((item, i) => (i === 4 ? { ...item, expected } : item))
  assert.deepEqual(designOutput.parse({ suggestions }).suggestions, paragraphs)
}
for (const item of [{ target: 'verify' }, { target: 'verify', value: 3 }, { value: '无目标' }])
  assert.equal(designOutput.safeParse({ suggestions: [item] }).success, false)
console.log('PASS five design paragraphs ignore unused expected cells and reject malformed edits')
const { mergeDesignEdits } = await import('../server/design.ts')
const scope = paragraphs.map((t) => t.target)
const corrected = { target: 'verify', value: '界面验证禁用，另测下层拒绝。' }
assert.deepEqual(mergeDesignEdits(paragraphs, [corrected], scope), [...paragraphs.slice(0, 4), corrected])
assert.deepEqual(mergeDesignEdits(paragraphs, [corrected], ['verify']), [corrected])
console.log('PASS focused correction retains unaffected design sections')
