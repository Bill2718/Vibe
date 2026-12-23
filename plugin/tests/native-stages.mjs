import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {installSessions} from '../session.mjs'
import {installSkills} from '../skill-provider.mjs'
import {fixture} from '../../tests/design-session-fixture.mjs'
import {client,home,origin,password} from '../../scripts/local-client.mjs'

assert.match(process.env.PGDATABASE,/^vibe_skills_[0-9a-f]{20}$/)
assert.match(origin,/^http:\/\/127\.0\.0\.1:/)
const admin=client()
await admin('login',{username:'admin',password})
const {id:sid}=await admin('systems',{code:'MES',name:'隔离制造系统',description:''})
const root='systems/'+sid
const {parent,sha,git}=await fixture(admin,root,home,{editable:true})
let secondary
if (process.env.VIBE_NATIVE_MULTI === '1') {
  const source = 'https://fixture.invalid/frontend.git'
  const {bindingId} = await admin(root+'/manage/bind',{operation:'add',source,name:'frontend',branch:'main'})
  const primary = git('rev-parse','--show-toplevel')
  secondary = join(primary,'..',bindingId)
  execFileSync('git',['clone','-q','--no-local',primary,secondary])
  execFileSync('git',['remote','set-url','origin',source],{cwd:secondary})
}
const useRepositories=(await admin(root+'/settings')).repos.map(r=>r.bindingId)
const cookie=(await fetch(origin+'/vibe/api/login',{method:'POST',headers:{origin,'content-type':'application/json','x-vibe':'1'},body:JSON.stringify({username:'admin',password})})).headers.get('set-cookie').split(';')[0]
const legacy=process.env.VIBE_NATIVE_LEGACY==='1'
const managed=process.env.VIBE_NATIVE_MANAGED==='1'
const enabled={}
if(managed){
  for(const stage of ['design','devDesign','dev','test']){
    const item=(await admin(root+'/skills')).items.find(item=>item.stage===stage)
    await admin(root+'/skills/stages',{stage,version:item.version,enabled:true,revision:0})
    enabled[stage]=String(item.version)
  }
}
let global
const providers=new Map(), tools=new Map()
let guard, created
const ctx={
  on(event,fn){if(event==='agent/created')created=fn},
  tools:{guard(fn){guard=fn},register:t=>tools.set(t.name,t.execute)},
  skills:{registerProvider(factory){global=factory()},async get(name,options){
    const provider=providers.get(options.scope)??global
    return provider.get((await provider.list()).find(x=>x.name===name),options)
  }},
}
installSkills(ctx)
let transferred
const handler=installSessions(ctx,origin,home,new Map([['desktop',cookie]]),{
  open: async entry=>{transferred=entry}
})
async function startFromChat(action,text,options={}){
  transferred=undefined
  const session={id:randomUUID(),events:[{type:'user/message',data:{
    source:{kind:'user',rpcId:randomUUID()},content:[{type:'text',text}]
  }}]}
  await tools.get('vibe_connect')({action,num:1,code:'MES',...options},{agent:{session}})
  assert.ok(transferred)
  return transferred
}
const bridge=createServer((req,res)=>handler(req,res,cookie))
bridge.listen(0,'127.0.0.1')
await once(bridge,'listening')
async function post(path,body){
  const r=await fetch('http://127.0.0.1:'+bridge.address().port+'/vibe/api/'+path,{method:'POST',headers:{'x-vibe':'1','x-vibe-user':'1'},body:JSON.stringify({sid,num:1,...body})})
  const data=await r.json()
  assert.equal(r.status,200,data.error)
  return data
}
async function open(stage,params,fromChat){
  const kind=stage==='test'?'testing':stage==='design'?'design':'development'
  const entry=fromChat ?? await post(kind+'-session',{...params,...(kind==='testing'?{}:{useRepositories})})
  const agent={session:{id:entry.id,header:{cwd:entry.root},events:[]},ctx:{
    inject(deps,mount){
      const dispose=()=>providers.delete(agent)
      mount({skills:{registerProvider(factory){providers.set(agent,factory());return dispose}}})
      return {dispose}
    }
  }}
  const say=(text,kind='user')=>agent.session.events.push({type:'user/message',data:{source:{kind,rpcId:randomUUID()},content:[{type:'text',text}]}})
  const tool=kind==='development'?'vibe_dev':kind==='testing'?'vibe_test':'vibe_design'
  const act=(action,args={})=>tools.get(tool)({action,...args},{agent,signal:new AbortController().signal})
  say(entry.prompt)
  created({agent})
  const skill=async name=>(await ctx.skills.get(name,{scope:agent})).content
  return {say,act,skill,id:entry.id,blocked:name=>guard({agent,name})}
}
const latest=async kind=>{
  const row=(await admin(root+'/board/requirements/1')).records.find(r=>r.kind===kind)
  assert.ok(row,kind)
  const {skillSource}=await admin(root+'/board/records/'+row.id)
  if(managed){
    assert.equal(skillSource.stage,kind)
    assert.equal(String(skillSource.version),enabled[kind])
    assert.match(skillSource.runId,/^[0-9a-f-]{36}$/)
    assert.ok(skillSource.loaded && skillSource.revision>0)
  }else assert.equal(skillSource,undefined)
  return row
}
const para=text=>({type:'paragraph',content:[{type:'text',text,styles:{}}]})
try{
  const direct=process.env.VIBE_NATIVE_GIT==='1'
  const a=await open('design',{parent:parent.id,record:null})
  assert.equal(a.blocked('pwsh'),undefined)
  assert.equal(a.blocked('bash'),undefined)
  assert.ok(a.blocked('vibe_dev'))
  a.say('生成方案并立即提交')
  const doc={type:'blocknote',version:1,blocks:[para('工单默认显示待办，支持切换全部，修改 src/orders.js。')]}
  await a.act('draft',{doc})
  handler.revoke(cookie)
  assert.match(JSON.parse(await a.act('context')).design,/工单默认显示待办/)
  if (direct) a.say('确认提交当前方案')
  assert.match(await a.act('submit'),/已提交/)
  let scheme=await latest('design')
  assert.equal((await admin(root+'/board/records/'+scheme.id)).content.doc.blocks[0].content[0].text,doc.blocks[0].content[0].text)
  console.log('PASS design full document and same-turn submission')
  const edit = await open('design',{parent:parent.id,record:scheme.id})
  const original=JSON.parse(await edit.act('context'))
  assert.equal(original.repositories.length,useRepositories.length)
  assert.deepEqual(original.repositories,original.git.repositories)
  assert.ok(original.git.repositories.every(repo=>repo.path))
  edit.say('先不提交')
  const change=(from,to)=>[{op:'replaceText',path:[1],from,to}]
  assert.equal(JSON.parse(await edit.act('edit',{revision:original.revision, edits:change('工单','工单')})).status,'unchanged')
  edit.say('不要改标题，补充技术设计后直接提交方案')
  assert.match(await edit.act('edit',{revision:0,edits:change('工单','生产工单')}),/生产工单/)
  assert.equal(JSON.parse(await edit.act('edit',{revision:0,edits:change('工单','旧稿')})).status,'needs_revision')
  assert.equal(JSON.parse(await edit.act('edit',{revision:1,edits:change('没有此内容','旧稿')})).status,'needs_revision')
  edit.say('请提交方案')
  assert.equal(JSON.parse(await edit.act('submit')).status,'incomplete')
  assert.equal((await latest('design')).id,scheme.id)
  edit.say('恢复上一稿')
  assert.match(await edit.act('restore'),/生产工单/)
  const recovered=JSON.parse(await edit.act('context'))
  edit.say('不要改标题，补充技术设计后直接提交方案')
  assert.match(await edit.act('edit',{revision:recovered.revision,edits:[
    ...change('生产工单','车间工单'),
    {op:'replaceBlock',path:[1],blocks:[para('车间工单'),{type:'paragraph',content:[{type:'text',text:'11'}]},
      {type:'heading',props:{level:2},content:[{type:'text',text:'技术设计'}]}]},
  ]}),/车间工单/)
  assert.match(await edit.act('edit',{changes:[{from:'11\n技术设计',to:'111\n技术设计'}]}),/111/)
  assert.match(await edit.act('submit'),/V2/)
  scheme=await latest('design')
  assert.equal(scheme.version,2)
  const stored=(await admin(root+'/board/records/'+scheme.id)).content.doc
  assert.deepEqual(stored.blocks.slice(1).map(b=>b.content[0].text),['111','技术设计'])
  assert.match((await admin(root+'/board/records/'+scheme.id)).content.doc.blocks[0].content[0].text,/车间工单/)
  console.log('PASS design V1 to V2 unchanged, stale location, partial failure, restore, no accidental submit')
  const b=await open('devDesign' ,{parent:scheme.id,record:null})
  const firstRead=await b.skill('vibe-detailed-design')
  const designContext=JSON.parse(await b.act('context'))
  assert.equal(firstRead,designContext.技能)
  assert.equal(await b.skill('vibe-detailed-design'),firstRead)
  assert.equal(designContext.repositories.length,useRepositories.length)
  assert.equal(designContext.workspace,undefined)
  assert.equal(designContext.编码目标,undefined)
  b.say('生成详细设计并提交')
  await assert.rejects(b.act('plan'),/另开编码/)
  await b.act('design',{design:'## 实现\n默认 pending，过滤 open 和 active，all 恢复全部。'})
  handler.revoke(cookie)
  assert.match(JSON.parse(await b.act('context')).开发设计,/默认 pending/)
  if (direct) b.say('确认提交当前开发设计')
  assert.match(await b.act('save'),/已提交开发设计/)
  const detail=await latest('devDesign')
  console.log('PASS independent development design without reviews or source evidence')
  git('restore','src/orders.js')
  const c=await open('dev',{parent:scheme.id,record:detail.id,coding:true})
  assert.equal(c.blocked('pwsh'),undefined)
  assert.equal(c.blocked('bash'),undefined)
  assert.ok(c.blocked('vibe_requirement'))
  c.say('实施并完成自测')
  await assert.rejects(c.act('design'),/另开详细设计/)
  const managedSecondary = legacy && managed && secondary
  if (managedSecondary) secondary = undefined // Exercise the permitted primary after checking rejection below.
  const files=secondary ? ['src/export-button.mjs','src/export-button.test.mjs'] : ['src/orders.js','src/orders.test.mjs']
  const context=JSON.parse(await c.act('context'))
  assert.equal(context.workspace,undefined)
  assert.match(context.代码查询,/最小改动/)
  const selected=context.repositories.find(r=>r.path===(secondary || git('rev-parse','--show-toplevel')))
  assert.ok(selected?.path,JSON.stringify(context.repositories))
  const workspace=selected.path
  assert.equal(c.blocked('pwsh'),undefined)
  assert.equal(c.blocked('bash'),undefined)
  if (secondary) {
    assert.equal(selected.name,'frontend')
    writeFileSync(join(workspace,files[0]),"export function bindExport(button, exportOrders) { button.onclick = () => exportOrders() }")
    writeFileSync(join(workspace,files[1]),"import {bindExport} from './export-button.mjs';import assert from 'node:assert/strict';let calls=0;const button={};bindExport(button,()=>calls++);button.onclick();assert.equal(calls,1)")
  } else {
    writeFileSync(join(workspace,files[0]),"export const orchidFilter492=(rows,mode='pending')=>rows.filter(row=>mode==='pending'?['open','active'].includes(row.status):row.status===mode)\n")
    writeFileSync(join(workspace,files[1]),"import {test} from 'node:test';import assert from 'node:assert/strict';import {orchidFilter492} from './orders.js';test('pending',()=>assert.equal(orchidFilter492([{status:'open'}]).length,1))")
  }
  const observed=execFileSync(process.execPath,['--test',files[1]],{cwd:workspace,encoding:'utf8'})
  if (!direct) assert.equal(JSON.parse(await c.act('test',{self:observed})).self,observed)
  const localGit=(...args)=>execFileSync('git',args,{cwd:workspace,encoding:'utf8'}).trim()
  const before=localGit('status','--porcelain')
  handler.revoke(cookie)
  const reopened=JSON.parse(await c.act('context'))
  if (!direct) assert.equal(reopened.自测草稿.self, observed)
  assert.equal(localGit('status','--porcelain'),before)
  localGit('add',...files)
  localGit('-c','user.name=QA','-c','user.email=qa@example.invalid','commit','-qm',secondary?'Reuse existing export action':'Implement pending')
  const reg=direct?await open('dev',{parent:scheme.id,record:detail.id,coding:true}):c
  await assert.rejects(reg.act('submit'),direct ? /本人消息/ : /提交清单/)
  reg.say(direct ? '确认提交当前开发登记' : '请登记本次开发')
  if (managedSecondary) {
    const other = context.repositories.find(r=>r.path===managedSecondary)
    await assert.rejects(reg.act('submit',{changes:'验证登记范围',repositories:[
      {name:other.name,bindingId:other.bindingId,commits:[{sha:other.sha}]}
    ]}),/首个绑定仓库/)
    assert.equal((await admin(root+'/board/requirements/1')).records.some(r=>r.kind==='dev'),false)
    console.log('PASS managed secondary rejected without a record')
  }
  const current = {sha:localGit('rev-parse','HEAD'),branch:'main',message:'功能变更'}
  const group = {name:selected.name,bindingId:selected.bindingId,commits:[current]}
  const repositories = [group]
  if (legacy && (managedSecondary || secondary)) {
    const other = context.repositories.find(r=>r.bindingId!==selected.bindingId)
    const submit = (path,...args)=>execFileSync('git',args,{cwd:path,encoding:'utf8'}).trim()
    for (const path of [other.path,workspace])
      submit(path,'-c','user.name=QA','-c','user.email=qa@example.invalid','commit','--allow-empty','-qm','Checklist')
    group.commits.unshift({sha:localGit('rev-parse','HEAD'),branch:'main',message:'补充自测'})
    const extra={name:other.name,bindingId:other.bindingId,commits:[{sha:submit(other.path,'rev-parse','HEAD'),branch:'main',message:'联调'}]}
    if (managed) repositories.unshift(extra)
    else repositories.push(extra)
    await assert.rejects(reg.act('submit',{changes:'x'.repeat(40000),repositories}),/40000/)
    assert.equal((await admin(root+'/board/requirements/1')).records.some(r=>r.kind==='dev'),false)
  }
  const receipt=await reg.act('submit',{changes:'开发变更',repositories})
  assert.match(receipt,/已登记/)
  assert.equal(await reg.act('submit',{changes:'开发变更',repositories}),receipt)
  assert(!receipt.includes('未推送'))
  if(direct) console.log('PASS reopen after native Git commit, no plan or test tool')
  const dev=await latest('dev')
  const registered=(await admin(root+'/board/records/'+dev.id)).content
  assert.equal(registered.git.sha,localGit('rev-parse','HEAD'))
  if(direct) assert.equal(registered.self,'')
  if (repositories.length===1) assert.equal(git('rev-parse','HEAD'),secondary ? sha : localGit('rev-parse','HEAD'))
  if (legacy) {
    assert.equal(registered.repositories,undefined)
    assert.equal(registered.git.repoId,selected.bindingId)
    if (repositories.length===2) {
      assert.match(receipt,/2 个仓库，3 笔提交/)
      for (const repo of repositories) for (const c of repo.commits) assert.ok(registered.changes.includes(c.sha))
      assert.equal((await admin(root+'/board/requirements/1')).records.filter(r=>r.kind==='dev').length,1)
      console.log('PASS two repositories, three commits, one record, overflow rejected')
    } else assert.match(receipt,/1 个仓库，1 笔提交/)
    if (managed) assert.equal(registered.developmentSession.sha,sha)
  } else {
    assert.equal(registered.repositories.length,1)
    assert.equal(registered.repositories[0].bindingId,selected.bindingId)
  }
  console.log('PASS independent coding, real node selftest, explicit Git submission and dev registration')
  if (secondary) {
    execFileSync('git',['-c','user.name=Vibe','-c','user.email=qa@example.invalid',
      'commit','--allow-empty','-qm','Change secondary baseline'],{cwd:secondary})
    await open('dev',{parent:scheme.id,record:detail.id,coding:true})
    console.log('PASS changed secondary commit allows coding')
  }
  const d=await open('test',{record:dev.id})
  assert.equal(d.blocked('pwsh'),undefined)
  assert.equal(d.blocked('bash'),undefined)
  assert.ok(d.blocked('vibe_dev'))
  const testing=JSON.parse(await d.act('context'))
  assert.deepEqual(testing.repositories.map(r=>r.bindingId).sort(),[...useRepositories].sort())
  const local=testing.repositories.find(r=>r.bindingId===selected.bindingId)
  assert.equal(local.path,workspace)
  assert.equal(local.sha,localGit('rev-parse','HEAD'))
  if (repositories.length===2) assert.deepEqual(testing.registeredRepositories,repositories)
  else {
    assert.equal(testing.registeredRepositories.length,1)
    assert.equal(testing.registeredRepositories[0].bindingId,selected.bindingId)
    assert.equal(testing.registeredRepositories[0].commits[0].sha,registered.git.sha)
  }
  if (secondary) assert.notEqual(local.sha,registered.git.sha)
  assert.equal(testing.workspace,undefined)
  d.say('结论为未完成，提交测试报告')
  const cases=[['默认待办','打开列表','仅待办','','未执行','未交付测试']]
  await d.act('report',{cases,environment:'隔离',issues:'待交付'})
  handler.revoke(cookie)
  const filled=await post('testing-session/report',{id:d.id,record:dev.id})
  assert.deepEqual(filled.report.draft.cases,cases)
  handler.revoke(cookie)
  const restored=JSON.parse(await d.act('context'))
  assert.deepEqual(restored.current.cases,cases)
  assert.equal(restored.skillSource.runId,testing.skillSource.runId)
  console.log('PASS restored draft with the same business baseline and run')
  if (direct) d.say('结论为未完成，确认提交当前测试报告')
  assert.match(await d.act('submit',{result:'未完成'}),/已提交/)
  const test=await latest('test')
  assert.equal((await admin(root+'/board/records/'+test.id)).content.result,'未完成')
  const retest=await open('test',{record:dev.id,retest:test.id})
  const review=JSON.parse(await retest.act('context'))
  assert.deepEqual(review.repositories,testing.repositories)
  assert.deepEqual(review.history.repositories,testing.registeredRepositories)
  assert.equal(review.history.devId,dev.id)
  console.log('PASS test and retest keep local paths separate from registered commits')
  const byChat = async (stage,action,text,options) => {
    const entry=await startFromChat(action,text,options)
    const chat=await open(stage,{},entry)
    return JSON.parse(await chat.act('context'))
  }
  const noCode=await byChat('design','design','Vibe MES-0001 仅按需求编写方案，说明开发影响',{withoutGit:true})
  assert.deepEqual(noCode.repositories,[])
  const chatDesign=await byChat('design','design','Vibe MES-0001 完善方案，分析开发影响')
  assert.deepEqual(chatDesign.repositories,review.repositories)
  const chatDetail=await byChat('devDesign','develop','Vibe MES-0001 开发设计，列出编码任务',{developmentStage:'design'})
  assert.deepEqual(chatDetail.repositories,review.repositories)
  const chatCoding=await byChat('dev','develop','Vibe MES-0001 依据开发设计开始编码',{developmentStage:'coding'})
  assert.deepEqual(chatCoding.repositories,review.repositories)
  assert.match(chatCoding.说明,/登记/)
  const chatReview=await byChat('test','test','Vibe 复测 MES-0001',{retest:true})
  assert.deepEqual(chatReview.repositories,review.repositories)
  assert.equal(chatReview.history.id,test.id)
  const notes=await byChat('test','test','Vibe MES-0001 测试，仅整理记录',{withoutGit:true})
  assert.deepEqual(notes.repositories,[])
  console.log('PASS ordinary chat transfer, independent design/coding, no-code choice and retest')
  console.log('PASS test native formal submission with truthful undelivered status')
  if(managed) {
    await admin(root+'/stage-runs/'+review.skillSource.runId+'/stop',{})
    const ids=async()=> (await admin(root+'/stage-runs')).map(r=>r.id)
    const runs=await ids()
    handler.revoke(cookie)
    await assert.rejects(retest.act('context'),/失效/)
    assert.deepEqual(await ids(),runs)
    console.log('PASS stopped managed run cannot be silently replaced')
  }
  console.log('PASS native tool guard and '+(managed?'managed proof provenance':'ordinary provenance'))
}finally{bridge.close()}
