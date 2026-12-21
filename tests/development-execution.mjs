import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {runDevelopment as runDevelopmentImpl} from '../plugin/development.mjs'
import {delivery,packet,snapshot,validateSteps,validateScope} from '../plugin/skills/vibe-development/scripts/execution.mjs'

const cwd=mkdtempSync(join(tmpdir(),'vibe-execution-'))
const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
const write=(name,text)=>writeFileSync(join(cwd,name),text)
const step={id:'DEV-01',depends:[],tasks:['T-01'],acceptance:['AC-01'],files:['lib.js','new.test.js'],
  change:'修正边界',test:'node --test',expected:'返回约定值',onFailure:'核对单位'}
const runDevelopment = (llm,args,...rest) => runDevelopmentImpl(llm,{selection:{provider:"deepseek-official",model:"host-selected"},...args},...rest)
const calls=[]
const llm={ async *stream(request){
  calls.push(request)
  assert.deepEqual(request.tools,[])
  const result=calls.length===1?{steps:[step]}:{corrections:[],advisories:[]}
  yield {type:'text-delta',text:JSON.stringify(result)}
  yield {type:'finish',reason:{kind:'stop'}}
}}
try{
  git('init','-q')
  write('lib.js','const value=1\n')
  git('add','lib.js')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base')
  const sha=git('rev-parse','HEAD')
  const {files,acceptance,tasks}=step
  const scope={version:'TD-1',sha,files,acceptance,tasks}
  const basis='TD-1 T-01 AC-01 lib.js new.test.js '+sha
  await assert.rejects(runDevelopment(llm,{stage:'plan',basis}),/确认版本/)
  await assert.rejects(runDevelopment(llm,{stage:'plan',basis:basis+' AC-02',scope}),/未列入范围/)
  assert.equal(calls.length,0)
  const plan=await runDevelopment(llm,{stage:'plan',basis,scope})
  assert.equal(plan.status,'planned')
  assert.equal(calls.length,1)
  for(const bad of [{depends:['DEV-01']},{files:['../lib.js']},{files:['lib.js']},{acceptance:[]},{test:''}])
    assert.throws(()=>validateSteps([{...step,...bad}],scope),/开发检查失败/)
  assert.throws(()=>validateScope({...scope,files:['../escape']}),/路径无效/)
  assert.throws(()=>snapshot(cwd,{...plan,scope:{...scope,sha:'0'.repeat(40)}}),/基线已变化/)
  assert.deepEqual(snapshot(cwd,plan).changed,[])
  write('lib.js','const value=2\n')
  git('add','lib.js')
  write('lib.js','const value=3\n')
  write('new.test.js','// new test\n')
  write('other','other')
  assert.throws(()=>snapshot(cwd,plan),/计划外文件/)
  rmSync(join(cwd,'other'))
  const state=snapshot(cwd,plan)
  const record={step:'DEV-01',command:'node --test',observed:'1 passed',exit:0,fingerprint:state.fingerprint}
  for(const rows of [[],[{...record,exit:1}],[{...record,observed:''}],[{...record,fingerprint:'stale'}]])
    assert.throws(()=>packet(cwd,plan,rows),/测试缺失/)
  const results=[record]
  const artifact=packet(cwd,plan,results)
  const {staged,tracked,added}=JSON.parse(artifact)
  assert.match(staged,/value=2/)
  assert.match(tracked,/value=3/)
  assert.match(added,/new test/)
  const review=await runDevelopment(llm,{stage:'code-review',basis,artifact})
  assert.notEqual(calls[0].messages[0].id,calls[1].messages[0].id)
  assert.equal(delivery(cwd,{plan,results,review}).status,'ready-for-handoff')
  assert.throws(()=>delivery(cwd,{plan,results,review:{...review,status:'blocked'}}),/未通过/)
  assert.throws(()=>delivery(cwd,{plan,results,review,red:'changed'}),/已变化/)
  write('new.test.js','// changed\n')
  assert.throws(()=>delivery(cwd,{plan,results,review}),/已过期/)
  assert.equal(git('rev-parse','HEAD'),sha)
}finally{
  rmSync(cwd,{recursive:true,force:true})
}
console.log('PASS 计划覆盖、依赖顺序、文件范围、分层差异、过期证据与交接')
