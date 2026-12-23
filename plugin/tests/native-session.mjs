import {delegationNotice} from '../session-policy.mjs'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {installSessions} from '../session.mjs'
import {installSkills} from '../skill-provider.mjs'

const home=mkdtempSync(join(tmpdir(),'vibe-autonomy-'))
const system={id:1,code:'MES',name:'生产',enabled:true,roles:['req','design','dev','test'],repos:[]}
const records=['req','design','devDesign','dev','test'].map((kind,i)=>({
  id:i+1,kind,version:1,num:1,uid:1,parent:i||null,
})).reverse()
const content={title:'工单',doc:{type:'blocknote',version:1,blocks:[
  {type:'paragraph',content:[{type:'text',text:'工单查询',styles:{}}]},
]}}
const writes=[]
let uid=1, pendingFile, pendingBytes, receipt
const file = entry => join(home,'sessions',entry.id+'.json')
const server=createServer(async (req,res)=>{
  const path=req.url.split('?')[0].replace(/^\/vibe\/api\/(systems\/1\/)?/,'')
  let data
  if(path==='me') data={user:{id:uid},systems:[system],analysisEnabled:true}
  else if(path==='skills') data={items:['req','design','devDesign','dev','test'].map((stage,i)=>({
    stage,name:['vibe-requirement','vibe-design','vibe-detailed-design','vibe-development','vibe-testing'][i],
    custom:false,version:null,defaultVersion:null,
  }))}
  else if(path==='methods') data={executionEnabled:false,items:[]}
  else if(path.startsWith('compositions/')) data={items:[]}
  else if(path==='board/requirements/1') data={records}
  else if(path==='board/requirement-context') data={items:[],systemTotal:1}
  else if(path.startsWith('board/records/')) data={content}
  else if(['design-session','development-session'].includes(path)) data={scope:'test',repositories:[]}
  else if(path.startsWith('receipts/')) {
    assert.equal(path,'receipts/'+writes.at(-1).requestId)
    data={record:receipt}
  }
  else if(path==='records' && req.method==='POST'){
    let raw=''
    for await(const chunk of req) raw+=chunk
    const body=JSON.parse(raw)
    if(pendingFile) pendingBytes=readFileSync(pendingFile)
    writes.push(body)
    data={id:10,num:body.num??2,version:body.base+1}
  } else throw Error('Unexpected mock request '+path)
  res.setHeader('content-type','application/json')
  res.end(JSON.stringify(data))
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const tools=new Map()
let guard,entry
const hooks=new Map()
const ctx={tools:{register(t){tools.set(t.name,t.execute)},guard(fn){guard=fn}},on(key,fn){hooks.set(key,fn)}}
const handler=installSessions(ctx,'http://127.0.0.1:'+server.address().port,home,new Map([['desktop','cookie']]),{
  open:async task=>{entry=task},
})
const event=(text,rpcId='u')=>({type:'user/message',data:{source:{kind:'user',rpcId},content:[{type:'text',text}]}})
function bind(task,name){
  const agent={session:{id:task.id,header:{cwd:task.root},events:[event(task.prompt)]}}
  for(const tool of ['pwsh','todo_write','skill','read','bash','edit','other_mcp'])
    assert.equal(guard({agent,name:tool}),undefined)
  assert.ok(guard({agent,name:name==='vibe_test'?'vibe_dev':'vibe_test'}))
  assert.ok(guard({agent,name:'weknora_search'}))
  return (action,args={})=>tools.get(name)({action,...args},{agent})
}
async function workbench(kind,params){
  let data
  await handler({method:'POST',url:'/vibe/api/'+kind+'-session',headers:{'x-vibe':'1','x-vibe-user':'1'},
    async *[Symbol.asyncIterator](){yield JSON.stringify({sid:1,num:1,...params})}},
    {setHeader(){},writeHead(){return this},end(body){data=JSON.parse(body)}},'cookie')
  assert.ok(data.id,data.error)
  return data
}
// A fresh plugin instance, including new task maps and agent objects.
function restart(entry,name,login=new Map([['desktop','new-cookie']]),origin='http://127.0.0.1:'+server.address().port){
  const actions=new Map(), listeners=new Map()
  let check
  const agent={session:{id:entry.id,header:{cwd:entry.root},events:[event(entry.prompt)]},
    ctx:{tools:{restrict(){assert.fail('business tools hidden during restore')}}}}
  const host=installSessions({
    tools:{register(t){actions.set(t.name,t.execute)},guard(fn){check=fn}},
    on(key,fn){listeners.set(key,fn)}
  },origin,home,login)
  const open=()=>listeners.get('agent/created')({agent})
  const act=(action='context',opts={})=>actions.get(name)({action,...opts},{agent})
  return {act,open,agent,host,dispose:()=>listeners.get('session/disposed')(agent.session),guard:tool=>check({agent,name:tool})}
}
try {
  let provider
  const attempt={type:'tool/call',data:{name:'subagent',arguments:'private-task'}}
  const events=[event('核对'),attempt]
  assert.match(delegationNotice({seq:2,eventAt:i=>events[i]},'u'),/避免.*重复派工/)
  assert.doesNotMatch(delegationNotice({events},'u'),/private-task/)
  assert.equal(delegationNotice({events:[...events,event('另一个任务','u2')]},'u2'),'')
  assert.equal(delegationNotice({events},'u2'),'')
  const filters=[]
  const ordinary={session:{id:crypto.randomUUID()},ctx:{tools:{restrict(filter){
    filters.push(filter)
    return ()=>filters.pop()
  }}}}
  hooks.get('agent/created')({agent:ordinary})
  hooks.get('agent/inbox/claimed')({agent:ordinary})
  assert.deepEqual(filters,[{deny:['vibe_requirement','vibe_design','vibe_dev','vibe_test']}])
  installSkills({...ctx,skills:{registerProvider:factory=>{provider=factory()}}},true)
  const skills=await provider.list()
  assert.equal(skills.length,5)
  assert.match(skills.find(s=>s.name==='vibe-design').description,/vibe_connect.*action=design/)
  assert.ok(skills.every(s=>s.invocation.modelInvocable))
  const coding=await workbench('development',{parent:2,record:3,coding:true})
  assert.match(coding.prompt,/直接开展编码与自测/)
  const code=bind(coding,'vibe_dev')
  assert.match(JSON.parse(await code('context')).开发设计,/工单查询/)
  await assert.rejects(code('submit'),/本人消息/)
  await assert.rejects(code('design'),/另开详细设计/)
  const edit=bind(await workbench('requirement',{record:1}),'vibe_requirement')
  assert.match(await edit('edit',{title:'更新工单'}),/更新工单/)
  await assert.rejects(edit('submit'),/本人消息/)
  assert.equal(writes.length,0)

  const report=await workbench('testing',{record:4,retest:5})
  const test=bind(report,'vibe_test')
  const cases=[['工单','查询','显示','显示','通过','界面记录']]
  await test('plan',{cases:[cases[0].slice(0,3)]})
  await test('report',{environment:'模拟环境',issues:'无',cases})
  // New Node process with only the profile, original session id and fresh login.
  const cold=await promisify(execFile)(process.execPath,['--input-type=module','-e',`
    import {installSessions} from '${new URL('../session.mjs',import.meta.url)}'
    const [home,id,origin]=process.argv.slice(1)
    let execute
    const tools={guard(){},register(t){if(t.name==='vibe_test') execute=t.execute}}
    installSessions({tools},origin,home,new Map([['desktop','new-cookie']]))
    const result=await execute({action:'context'},{agent:{session:{id,events:[]}}})
    process.stdout.write(JSON.stringify(JSON.parse(result).current.cases))
  `,home,report.id,'http://127.0.0.1:'+server.address().port])
  assert.deepEqual(JSON.parse(cold.stdout),cases)
  const originalFile=readFileSync(file(report))
  assert.doesNotMatch(originalFile.toString(),/模拟环境|cookie|界面记录/)
  const loggedOut=new Map()
  const restored=restart(report,'vibe_test',loggedOut)
  restored.open()
  assert.equal(restored.guard('vibe_test'),undefined)
  assert.match(restored.guard('vibe_connect'),/原会话/)
  await assert.rejects(restored.act(),/登录原账号/)
  loggedOut.set('desktop','second')
  uid=2
  await assert.rejects(restored.act(),/其他账号/)
  uid=1
  await assert.rejects(restart(report,'vibe_test',loggedOut,'https://example.invalid').act(),/服务地址/)
  const roles=system.roles
  system.roles=['req']
  await assert.rejects(restored.act(),/测试角色/)
  system.roles=roles
  records[0].version++
  await assert.rejects(restored.act(),/原草稿已保留/)
  records[0].version--
  assert.deepEqual(readFileSync(file(report)),originalFile)
  const now=Date.now
  try {
    Date.now=()=>now()+31*86400000
    assert.deepEqual(JSON.parse(await test('context')).current.cases,cases)
    restored.open()
    const data=JSON.parse(await restored.act())
    assert.deepEqual(data.current.cases,cases)
    assert.equal(data.history.id,5)
    assert.equal(data.plan.cases.length,1)
    await assert.rejects(restored.act('submit',{result:'通过'}),/本人消息/)
    const both=await Promise.allSettled([restored.act(),restored.act()])
    assert.equal(both.filter(r=>r.status==='fulfilled').length,1)
    assert.match(both.find(r=>r.status==='rejected').reason.message,/尚未完成/)
  } finally { Date.now=now }
  restored.dispose()
  restored.open()
  assert.deepEqual(JSON.parse(await restored.act()).current.cases,cases)
  const invalid=restart(report,'vibe_test')
  invalid.agent.session.header.cwd=home
  await assert.rejects(invalid.act(),/工作区/)
  writeFileSync(file(report),'{}')
  await assert.rejects(restart(report,'vibe_test').act(),/损坏/)
  writeFileSync(file(report),originalFile)
  const same=restart(report,'vibe_test')
  same.open()
  assert.equal(JSON.parse(await same.act()).current.environment,'模拟环境')
  console.log('PASS 31 days, cold agent, login, account, origin, role, workspace, busy, conflict, corrupt file and report recovery')

  for (const [action,name,options] of [
    ['edit','vibe_requirement',{}],['design','vibe_design',{version:1,withoutGit:true}],
    ['develop','vibe_dev',{developmentStage:'design'}],
    ['develop','vibe_dev',{developmentStage:'coding'}],['test','vibe_test',{retest:true}],
  ]) {
    const agent={session:{id:crypto.randomUUID(),events:[event('按刚才说的处理好，发上去吧')]}}
    const connect=(args={})=>tools.get('vibe_connect')({action,code:'MES',num:1,...options,...args},{agent})
    assert.match(guard({agent,name}),new RegExp('vibe_connect.*'+action))
    assert.equal(guard({agent,name:'vibe_connect'}),undefined)
    assert.equal(guard({agent,name:'skill'}),undefined)
    await assert.rejects(connect({num:0}),/有效需求编号/)
    await connect()
    assert.equal(guard({agent,name:'bash'}),undefined)
    assert.match(guard({agent,name:'vibe_dev'}),/转交已完成/)
    assert.match(entry.prompt,/本会话已接手/)
    await assert.rejects(connect(),/已转交/)
    const directory=JSON.parse(await connect({action:'connect'}))
    assert.ok(directory.systems.length)
    assert.equal(directory.入口.方案,'design')
    assert.doesNotMatch(entry.prompt,/直接开展编码与自测/)
    const act=bind(entry,name)
    const context=JSON.parse(await act('context'))
    assert.equal(context.skillSource.source,'bundled')
    if(action==='test') {
      assert.equal(context.history.id,5)
      await act('report',{environment:'模拟环境',issues:'无',cases:[['工单','查询','显示','显示','通过','界面记录']]})
      pendingFile=file(entry)
      assert.match(await act('submit',{result:'通过'}),/已提交/)
      assert.match(await restart(entry,name).act('submit'),/已提交/)
      writeFileSync(pendingFile,pendingBytes)
      const lost=restart(entry,name)
      await assert.rejects(lost.act(),/提交结果待核实/)
      receipt={num:1,id:10,version:2}
      assert.match(await lost.act('submit'),/已有回执/)
      pendingFile=null
    }
    if(action==='design') {
      await act('edit',{doc:{...content.doc,blocks:[{type:'paragraph',content:[{type:'text',text:'完善方案',styles:{}}]}]}})
      assert.match(JSON.parse(await restart(entry,name).act()).design,/完善方案/)
      assert.match(await act('submit'),/已提交/)
    }
    if(options.developmentStage==='design') {
      await act('design',{design:'更新查询入口'})
      assert.match(JSON.parse(await restart(entry,name).act()).开发设计,/更新查询入口/)
      assert.match(await act('save'),/已提交/)
    }
    if(options.developmentStage==='coding') {
      assert.equal(context.上次登记.id,4)
      await act('test',{self:'验证通过'})
      assert.equal(JSON.parse(await restart(entry,name).act()).自测草稿.self,'验证通过')
      assert.match(await act('submit',{changes:'工单查询',repositories:[{name:'demo',commits:[{sha:'a'.repeat(40)}]}]}),/已登记/)
    }
    if(action==='edit'){
      await act('edit',{title:'改好工单'})
      assert.equal(JSON.parse(await restart(entry,name).act()).title,'改好工单')
      assert.match(await act('submit'),/已提交/)
      assert.equal(writes.length,1)
      assert.equal(writes[0].num,1)
    }
  }
  system.roles=[]
  await assert.rejects(code('context'),/授权已变化/)
  assert.deepEqual(writes.map(w=>[w.kind,w.parent]),[
    ['req',undefined],['design',1],['devDesign',2],['dev',3],['test',4],
  ])
  console.log('PASS five bound stages, workbench coding, first-turn edit, real handoff, native tools, role revocation and isolated receipt')
} finally {
  server.close()
  rmSync(home,{recursive:true,force:true})
}
