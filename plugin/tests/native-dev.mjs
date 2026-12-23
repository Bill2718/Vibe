import assert from 'node:assert/strict'
import { registerDev } from '../development-session.mjs'

let tool
let message = '生成详细设计并提交'
const messagesOf = () => [{source:{kind:'user',rpcId:'u'},content:[{type:'text',text:message}]}]
let committed
let reply={id:11,version:1,num:1}
const task = {development:true, split:true, sid:1, num:1, source:{evidence:[]}, info:{}, system:{}, trace:{sha:'baseline'}, parent:10, base:0, number:'V-1'}
registerDev({tools:{register(value){tool=value}}}, {
  tasks:new Map([['s',task]]),
  authorize:async()=>{},
  call:async()=>{},
  commit:async t=>{committed=t.draft;return reply},
  messagesOf,
})
const execute=args=>tool.execute(args,{agent:{session:{id:'s'}},signal:new AbortController().signal})
const draft=JSON.parse(await execute({action:'design',design:'## 实现方案\n变更字段类型。'}))
assert.equal(draft.status,'draft-ready')
message=''
await assert.rejects(execute({action:'save'}),/本人消息/)
message='这版行，就这样发上去吧'
await assert.rejects(execute({action:'design',doc:{type:'blocknote',version:1,blocks:[{type:'image',props:{url:'/vibe/api/systems/2/files/image'}}]}}))
await assert.rejects(execute({action:'save'}),/整稿/)
assert.equal(task.proposal,draft.design)
await execute({action:'design',design:'## 实现方案\n变更字段类型。'})
reply={id:11,version:2,num:1}
await assert.rejects(execute({action:'save'}),/未知/)
const pending=committed.requestId
assert.equal(task.pending,true)
reply={id:11,version:1,num:1}
assert.match(await execute({action:'save'}),/已提交/)
assert.equal(committed.requestId,pending)
assert.equal(committed.kind,'devDesign')
assert.equal(committed.content.doc.blocks.length,2)
console.log('PASS unrestricted development design draft and natural explicit submission')

const {assembleDraft,fullDraft,revisionSummary} = await import('../full-document.mjs')
const state={sid:1,base:4,design:true}
const block=text=>({type:'heading',content:[{type:'text',text,styles:{bold:true}}]})
const part=(index,item)=>({action:'edit',doc:{type:'blocknote',version:1,blocks:[item]},part:{index,total:2,blocks:2}})
const image={type:'image',props:{url:'/vibe/api/systems/1/files/image',name:'旧图'}}
const old=fullDraft(state,{action:'edit',doc:{type:'blocknote',version:1,blocks:[image]}})
assert.throws(()=>fullDraft({...state,sid:2},{action:'edit',doc:old.doc}),/本系统/)
assert.equal(assembleDraft(state,part(1,block('同名')),1).pending,true)
assert.throws(()=>assembleDraft(state,part(2,block('同名')),2),/顺序/)
assembleDraft(state,part(1,block('同名')),2)
const next=fullDraft(state,assembleDraft(state,part(2,block('同名')),2).args)
assert.equal(next.doc.blocks.length,2)
assert.equal(next.doc.blocks[1].content[0].styles.bold,true)
assert.match(revisionSummary(old,next),/移除附件 旧图/)
console.log('PASS complete documents, duplicate headings, multipart validation and attachment boundaries')

// Real Git commits, with injected business transport responses.
const {mkdtempSync,realpathSync,writeFileSync,rmSync}=await import('node:fs')
const {tmpdir}=await import('node:os')
const {join}=await import('node:path')
const {execFileSync}=await import('node:child_process')
const cwd=realpathSync(mkdtempSync(join(tmpdir(),'vibe-native-dev-')))
try{
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  git('init','-qb','main')
  writeFileSync(join(cwd,'data.js'),'export const n=1')
  git('add','.')
  const gitCommit=()=>git('-c','user.name=QA','-c','user.email=qa@example.invalid','commit','-qm','fixture')
  gitCommit()
  const baseline=git('rev-parse','HEAD')
  writeFileSync(join(cwd,'data.js'),'export const n=2')
  git('add','.')
  gitCommit()
  const sha1=git('rev-parse','HEAD')
  const coding={development:true,coding:true,split:true,ready:true,sid:1,num:1,number:'V-1',record:11,base:1,devBase:0,system:{},source:{evidence:[]},scope:{directories:['.'],bindingId:'r'},copy:{path:cwd,sha:baseline,branch:'main'},trace:{sha:baseline},cwd,workspaceStart:{sha:baseline,branch:'main'}}
  let devTool
  const requestIds=[]
  let sent
  registerDev({tools:{register(v){devTool=v}}},{
    tasks:new Map([['s',coding]]),authorize:async()=>{},call:async()=>{},
    commit:async t=>{sent=structuredClone(t.draft);requestIds.push(sent.requestId);return reply},
    messagesOf,
  })
  const act=(action,args={})=>devTool.execute({action,...args},{agent:{session:{id:'s'}},signal:new AbortController().signal})
  message='请登记本次开发'
  const registration = sha => ({changes:'调整数据',repositories:[{name:'data',commits:[{sha}]}]})
  reply={submissionState:'rejected',status:400,error:'明确拒绝'}
  await assert.rejects(act('submit',registration(sha1)),/明确拒绝/)
  assert.equal(coding.pending,false)
  assert.equal(coding.local,null)
  assert.equal(sent.content.repositories[0].commits[0].sha,sha1)
  writeFileSync(join(cwd,'data.js'),'export const n=3')
  git('add','.')
  gitCommit()
  const sha2=git('rev-parse','HEAD')
  reply={submissionState:'unknown',error:'提交回执未知'}
  await assert.rejects(act('submit',registration(sha2)),/未知/)
  assert.equal(coding.pending,true)
  assert.equal(sent.content.repositories[0].commits[0].sha,sha2)
  assert.notEqual(requestIds[0],requestIds[1])
  await assert.rejects(act('plan'),/重试/)
  await assert.rejects(act('submit',registration(sha1)),/清单/)
  reply={id:12,num:1,version:1}
  assert.match(await act('submit'),/已登记/)
  assert.equal(requestIds[1],requestIds[2])
  assert.equal(sent.content.repositories[0].commits[0].sha,sha2)
  assert.equal(git('rev-parse','HEAD'),sha2)
  console.log('PASS definite rejection unlocks, unknown registration freezes exact commit, receipt retry')
}finally{
  rmSync(cwd,{recursive:true,force:true})
}
