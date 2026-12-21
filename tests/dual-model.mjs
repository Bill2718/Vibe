// Deterministic model adapter for an isolated, real DSH Web host.
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
export const inject = ['llm', 'tools']
export function apply(ctx) {
  const log = (event, data = {}) =>
    appendFileSync(process.env.VIBE_BUTTON_LOG, JSON.stringify({ event, ...data }) + '\n')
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
      const steps = messages.filter(m => m.role === 'tool' || m.source?.kind === 'tool')
      const calls = [
        ['vibe_requirement',{action:'context'}],
        ['weknora_list_knowledge_bases',{name:'工单知识'}],
        ['weknora_search',{knowledge_base_ids:['shared-mes'],query:'派工码'}],
        ['weknora_read_document',{knowledge_id:'dispatch-doc'}],
      ]
      const qa = serialized.includes('企业知识问答 · ')
      if (qa) calls.shift()
      const prompt = JSON.stringify(messages.findLast(m=>m.role==='user'))
      const draft = prompt.includes('起草派工需求')
      const submit = prompt.includes('提交需求') && !draft
      if (!qa && draft && steps.length === 4) calls.push(['vibe_requirement',{
        action:'draft',title:'放行复核',background:'派工流程',goal:'避免误放行',detail:'放行前整单复核派工码 GK-7285',
        cases:[{scene:'未完成复核',expected:'禁止放行'}],
        citations:[{title:'工单制度',document:'dispatch-doc',location:'放行',usage:'整单复核'}],
      }])
      if (!qa && submit && steps.length === 5) calls.push(null,['vibe_requirement',{action:'submit'}])
      const [name,args] = calls[steps.length] || []
      if (steps.length) log('step',{qa,step:steps.length,text:JSON.stringify(steps.at(-1)).slice(-380)})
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
        const ok = ['工单知识','shared-mes','dispatch-doc','GK-7285','整单复核'].every(s=>serialized.includes(s))
        log('finished',{ok,qa})
        const text = !ok ? 'DUAL_FAIL' : serialized.includes('已提交 MES-0001') ? 'SUBMIT_PASS' :
          serialized.includes('未提交，完整预览') ? 'DRAFT_PASS' : 'DUAL_PASS'
        yield { type: 'block-start', blockType: 'text', index: 0 }
        yield { type: 'text-delta', text, index: 0 }
        yield { type: 'block-end', block: { type: 'text', text }, index: 0 }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    },
  })
}
