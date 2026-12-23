import assert from 'node:assert/strict'
import { registerTesting, validateTestingDraft } from '../testing-session.mjs'

let tool, writes=0, turn=1, user='生成测试报告', commitMode='success', rechecks=0, savedContent
const t={testing:true,sid:1,num:2,record:3,base:0,sha:'a'.repeat(40),system:{name:'test'},verified:true,checkout:'/tmp/project'}
const ctx={tools:{register(value){tool=value}}}
registerTesting(ctx,{tasks:new Map([['session',t]]),authorize:async()=>{},
  call:async(t,path)=>path.includes('/records/')?{content:savedContent}:{records:[]},messagesOf:()=>[{source:{kind:'user',rpcId:String(turn)},content:[{type:'text',text:user}]}],
  recheckDelivery:async()=>{rechecks++},commit:async task=>{
    writes++
    if (writes===2) assert.equal(task.draft.requestId, request.requestId)
    assert.equal(task.draft.parent,3)
    assert.equal(task.draft.content.result,'通过')
    assert.equal(task.draft.content.doc.type,'blocknote')
    assert.ok(task.draft.requestId)
    if(commitMode==='unknown')return {error:'网络异常',submissionState:'unknown'}
    savedContent=task.draft.content
    return {id:4,num:2,version:1}
  }
})
const run=(args)=>tool.execute(args,{agent:{session:{id:'session'}}})
await run({action:'report',environment:'本地测试环境',issues:'无。本次仅保存报告草稿，未正式提交。',cases:[['TC-01','访问','正常','正常','通过','日志']]})
assert.equal(writes,0)
let originalReport=t.report
const planOnly={action:'report',cases:[['TC-01','访问','正常']],environment:'本地测试环境',issues:'无。'}
const rich={...planOnly,doc:t.report.doc}
assert.deepEqual(validateTestingDraft(t,rich).cases,t.report.draft.cases)
assert.deepEqual(validateTestingDraft(t,{...rich,cases:undefined}).cases,t.report.draft.cases)
assert.deepEqual(validateTestingDraft({...t,verified:false,checkout:undefined},rich).cases,t.report.draft.cases)
assert.throws(()=>validateTestingDraft(t,{...rich,cases:[['其他用例','访问','正常']]}))
assert.equal(JSON.parse(await run(planOnly)).status,'needs_observations')
assert.equal(t.report,originalReport)
await run(rich)
originalReport=t.report
assert.equal(t.report.draft.issues,'无。')
await run({action:'plan',cases:[['TC-02','访问','正常']]})
assert.equal(t.report,originalReport)
assert.equal(t.plan.draft.cases.length,1)
assert.equal(t.testingDraft,t.plan)
await assert.rejects(run({action:'plan'}))
assert.equal(t.report,originalReport)
assert.equal(t.invalidReport,false)
await assert.rejects(run({action:'report'}))
assert.equal(t.report,originalReport)
assert.equal(t.invalidReport,true)
turn++
user='请提交测试报告，结论为通过'
await assert.rejects(run({action:'submit',result:'通过'}))
await run({action:'plan',cases:[['TC-03','访问','正常']]})
assert.equal(t.invalidReport,true)
await assert.rejects(run({action:'submit',result:'通过'}))
turn++
user='修订测试报告并提交测试报告，结论为通过'
await assert.rejects(run({action:'submit',result:'通过'}))
await run({action:'report',environment:'本地测试环境',issues:'无',cases:[['TC-01','访问','正常','正常','通过','日志']]})
assert.equal(t.invalidReport,false)

assert.equal(t.testingDraft,t.report)
assert.equal(writes,0)
user=''
await assert.rejects(run({action:'submit',result:'通过'}),/本人消息/)
user='就按这版发上去'
await assert.rejects(run({action:'submit',result:'待定'}),/有效报告结论/)
commitMode='unknown'
await assert.rejects(run({action:'submit',result:'通过'}),/网络异常/)
assert.equal(t.pending,true)
const request=t.reportRequest
await assert.rejects(run({action:'submit',result:'未通过'}),/不能变更/)
await assert.rejects(run({action:'report'}))
commitMode='success'
assert.match(await run({action:'submit',result:'通过'}),/已提交系统测试报告 V1/ )
assert.equal(t.reportSavedDetail,undefined)
assert.equal(t.reportRequest,undefined)
assert.equal(t.record,3)
assert.equal(t.base,1)
assert.equal(writes,2)
assert.equal(rechecks,0)
assert.equal(request.content.result,'通过')
await run({action:'submit',result:'通过'})
assert.equal(writes,2)

console.log('PASS separate plan and report, failed revisions, same-turn submission, DSH verdict, unknown receipt and idempotent recovery')
