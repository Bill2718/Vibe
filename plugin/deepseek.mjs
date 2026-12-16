import { randomUUID } from 'node:crypto'

export async function deepseek(llm, conversation, schema, signal, tools = []) {
  const provider = 'deepseek-official'
  const model = 'deepseek-v4-flash'
  const stream = llm.stream({
    provider,
    model,
    signal,
    tools,
    temperature: 0,
    maxTokens: 4000,
    reasoningEffort: 'off',
    system:
      conversation[0].content +
      (tools.length ? '\n可先调用只读工具。完成调查后再输出 JSON。' : '') +
      '\n严格按以下 JSON Schema 直接返回一个 JSON 对象，无代码围栏或说明。\n' +
      JSON.stringify(schema),
    messages: conversation.slice(1).map(({ role, content }) => ({
      id: randomUUID(),
      role,
      content: [{ type: 'text', text: content }],
      source: role === 'user' ? { kind: 'user' } : { kind: 'model', provider, model },
    })),
  })
  let answer = ''
  const calls = []
  let finish
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') answer += chunk.text
    if (chunk.type === 'block-end' && chunk.block.type === 'tool-call')
      calls.push({ name: chunk.block.name, args: JSON.parse(chunk.block.arguments) })
    if (chunk.type === 'finish') finish = chunk.reason.kind
  }
  if (!signal.aborted && tools.length && finish === 'tool-calls' && calls.length)
    return { model, parsed: { calls } }
  if (finish !== 'stop' || signal.aborted) throw Error('Incomplete DeepSeek response')
  return { model, parsed: JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) }
}
