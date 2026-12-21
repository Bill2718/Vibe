// Only mounted in the test DSH profile. It provides an LLM route, never a Skill.
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
export const inject = ['llm', 'skills']
export function apply(ctx) {
  const log = (event, data) => appendFileSync(process.env.VIBE_BUTTON_LOG,
    JSON.stringify({event, pid:process.pid, ...data})+'\n')
  const provider = 'vibe-button-test'
  const model = {id:'context-check',name:'Vibe Context Check',provider}
  ctx.llm.registerAdapter([provider], {
    providerInfo: id => ({id, name:'Vibe Local Test'}),
    providerRetryPolicy() {},
    imageRequestPricing() {},
    async listModels() { return [model] },
    async resolveModel() { return model },
    async prepareCall() { return {model, stream:options => this.stream(options)} },
    async *stream({messages,purpose}) {
      const txt = JSON.stringify(messages)
      const tags = [...txt.matchAll(/VB3-(?:MES|WMS)-[a-f0-9]{8}/g)].map(x=>x[0])
      const trial=txt.includes('需求分析试用')
      const code = txt.match(/Vibe · (MES|WMS) · (?:新建需求|需求分析试用)/)?.[1]
      const tool = messages.findLast(m => m.role === 'tool' || m.source?.kind === 'tool')
      if (!purpose && code && !tool && !txt.includes('vibe-run-') && !txt.includes('tool-call')) {
        const catalog = await ctx.skills.snapshot({})
        const entries = catalog.skills.filter(x=>x.name.startsWith('vibe-')).map(x=>[x.name,x.provider])
        const verified = []
        for (const [name, origin] of entries) {
          const loaded = await ctx.skills.get(name)
          if (loaded?.provider === origin && loaded.content.trim() && loaded.invocation.userInvocable)
            verified.push(name)
        }
        log('before-context',{code, tags, entries, verified, complete:catalog.complete})
        const block = {type:'tool-call',id:randomUUID(),name:'vibe_requirement',arguments:'{"action":"context"}'}
        yield {type:'block-start',blockType:'tool-call',index:0}
        yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
        yield {type:'block-end',block,index:0}
        yield {type:'finish',reason:{kind:'tool-calls'}}
        return
      }
      let text = 'Vibe 验证'
      if (!purpose && trial) {
        const value = tool?.content?.find(x=>x.type==='text')?.text
        let data
        try {data=JSON.parse(value)} catch {}
        const sha256=createHash('sha256').update(data?.skill||'').digest('hex')
        const marker=txt.includes('VB10-MES')
        const ok=!!code && data?.trial===true && data.code===code && data.skillSource?.sha256===sha256 &&
          marker===(code==='MES') && !data.requirements && !data.viewer && !data.description &&
          data.skill.includes('references/interview.md') && !data.skill.includes('examples/')
        log('trial-context',{code,ok,marker,role:tool?.role,...data?.skillSource,actual:sha256})
        text=ok ? code+' 试用已核对 '+sha256.slice(0,12) : '试用校验失败'
      } else if (!purpose) {
        const source = messages.find(m=>JSON.stringify(m).includes('VB3-'))
        const content = source?.content?.find(x=>x.type==='text')?.text
        let data
        try { data = JSON.parse(content) } catch {}
        const ok = code && tags.length===1 && tags[0].startsWith('VB3-'+code+'-') &&
          data?.code===code && data.skillSource?.provider==='vibe-workbench' && data.skill.includes(tags[0])
        log('after-context',{code,tags,ok:!!ok,kind:source?.source?.kind,role:source?.role,
          ...data?.skillSource, steps:messages.map(m=>m.source?.kind)})
        text = ok ? code+' 已校验 '+tags[0] : '未通过，请检查本地测试记录'
      }
      yield {type:'block-start',blockType:'text',index:0}
      yield {type:'text-delta',text,index:0}
      yield {type:'block-end',block:{type:'text',text},index:0}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
