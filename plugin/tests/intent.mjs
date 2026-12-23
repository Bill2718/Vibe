import assert from 'node:assert/strict'
import { submissionGuard, userMessages } from '../submission-intent.mjs'
const event = (text, rpcId='1', kind='user') => ({
  type:'user/message', data:{source:{kind,rpcId},content:[{type:'text',text}]},
})
const task={opening:'工作台启动\n生成并提交'}
const session={events:[]}
const verify=()=>submissionGuard(session, s=>userMessages(s,task))
for(const item of [event('提交','x','plugin'),event('工作台启动\r\n生成并提交'),event('提交',''),event('  ')]){
  session.events=[item]
  assert.throws(verify,/本人消息/)
}
session.events=[event(task.opening),event('提交','p','plugin')]
assert.throws(verify,/本人消息/)
task.originalTask='好的，就这样发上去'
verify()()
delete task.originalTask
session.events.push(event('请提交需求，提交后告诉我','2'))
const pending=verify()
session.events.push(event('先等等','3'))
assert.throws(pending,/已更新/)
const desktop={seq:session.events.length,eventAt:i=>session.events[i]}
assert.deepEqual(userMessages(desktop,task),userMessages(session,task))
assert.equal(userMessages(desktop,task)[0].content[0].text,'')
assert.equal(session.events[0].data.content[0].text,task.opening)
console.log('PASS real messages, launch isolation, transferred task, RPC freshness, desktop event reader')
