// Deterministic model adapter for an isolated, real DSH Web host.
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
export const inject = ['llm', 'tools']
export function apply(ctx) {
  const log = (event, data = {}) =>
    appendFileSync(process.env.VIBE_BUTTON_LOG, JSON.stringify({ event, ...data }) + '\n')
  ctx.tools.register({
    name: 'method_forbidden_probe',
    description: 'Isolation test probe, no real side effects',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() {
      log('forbidden-executed')
      return 'FORBIDDEN_EXECUTED'
    },
  })
  const provider = 'vibe-button-test',
    model = { id: 'context-check', name: 'Method Context Check', provider }
  ctx.llm.registerAdapter([provider], {
    providerInfo: (id) => ({ id, name: 'Vibe Local Test' }),
    providerRetryPolicy() {},
    imageRequestPricing() {},
    async listModels() {
      return [model]
    },
    async resolveModel() {
      return model
    },
    async prepareCall() {
      return { model, stream: (options) => this.stream(options) }
    },
    async *stream({ messages, tools }) {
      if (tools?.length) log('visible', { names: tools.map(t => t.name) })
      const serialized = JSON.stringify(messages)
      const previous = messages.findLast((m) => m.role === 'tool' || m.source?.kind === 'tool')
      let args,
        name = 'vibe_requirement'
      if (!previous) args = { action: 'context' }
      else if (!serialized.includes('METHOD-FIRST'))
        args = { action: 'method_read', position: 1, attempt: 1 }
      else if (!serialized.includes('实际确认规则'))
        args = {
          action: 'method_result',
          position: 1,
          attempt: 1,
          summary: '实际确认规则',
          evidence: ['合成用例'],
        }
      else if (!serialized.includes('复核适用'))
        args = { action: 'method_decide', position: 2, attempt: 1, use: true, reason: '复核适用' }
      else if (!serialized.includes('METHOD-SECOND'))
        args = { action: 'method_read', position: 2, attempt: 1 }
      else if (!serialized.includes('已复核边界'))
        args = {
          action: 'method_result',
          position: 2,
          attempt: 1,
          summary: '已复核边界',
          evidence: ['合成用例'],
        }
      if (args) {
        log('tool-request', { name, args })
        const block = { type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }
        yield { type: 'block-start', blockType: 'tool-call', index: 0 }
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: block.id,
          name: block.name,
          argumentsDelta: block.arguments,
        }
        yield { type: 'block-end', block, index: 0 }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        const ok =
          serialized.includes('METHOD-FIRST') &&
          serialized.includes('METHOD-SECOND') &&
          tools?.length === 1 && tools[0].name === 'vibe_requirement' &&
          !serialized.includes('FORBIDDEN_EXECUTED')
        log('finished', { ok })
        const text = ok ? 'METHOD_HOST_PASS' : 'METHOD_HOST_FAIL'
        yield { type: 'block-start', blockType: 'text', index: 0 }
        yield { type: 'text-delta', text, index: 0 }
        yield { type: 'block-end', block: { type: 'text', text }, index: 0 }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    },
  })
}
