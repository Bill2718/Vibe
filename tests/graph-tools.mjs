import assert from 'node:assert/strict'
import { trackBuild } from '../plugin/graph-progress.mjs'
import { observeTools } from '../plugin/graph-tools.mjs'
import { toolDisplay } from '../plugin/graph-commands.mjs'

let at = Date.now()
const tracker = trackBuild({system:{id:1},job:{id:7}}, () => at)
const handlers = new Map()
const ctx = { on(name, fn) { handlers.set(name,fn); return () => handlers.delete(name) } }
const root = {id:'r'}
const child = {id:'c',runId:'a',parentSessionId:'r'}
const observer = observeTools(ctx,root,tracker.begin,tracker.event)
const event = (id,type,data) => handlers.get('session/event')({id}, {type,data})
const call = (id,name,args) => event(id,'tool/call',{callId:'shared',name,arguments:JSON.stringify(args)})
const end = (id,isError) => event(id,'tool/result',{message:{toolCallId:'shared',isError}})
const {commands} = tracker.data
const command = String.raw`& "C:\Program Files\nodejs\node.exe" "C:\private\prepare-structure.mjs" . --token secret`
call('r','pwsh',{command})
observer.guard({agent:{session:root},callId:'shared',name:'pwsh',arguments:{command}})
assert.equal(commands.length,1)
assert.equal(commands[0].command,'& node <UA>/prepare-structure.mjs . <参数> <参数>')
handlers.get('subagent/start')({...child,parentSessionId:'other',id:'foreign'})
call('foreign','foreign-tool',{})
handlers.get('subagent/start')(child)
call('c','custom.company_lookup',{query:'secret'})
assert.match(commands[0].text,/custom.company_lookup.*未提供命令/)
assert.equal(commands[0].owner,1)
at += 2500
end('c',true)
assert.equal(commands[0].outcome,'error')
assert.equal(commands[0].end - commands[0].time,2500)
assert.equal(commands.at(-1).end,undefined)
const job={jobId:'foo',owner:'r',toolCall:{callId:'shared'},label:'secret'}
event('r','job/registered',job)
end('r',false)
at += 5000
event('r','job/settled',{...job,status:'completed'})
assert.equal(tracker.data.tasks[0].outcome,'ok')
assert.equal(tracker.data.tasks[0].tool,'pwsh')
handlers.get('subagent/end')({...child,runId:'old',stopReason:'completed'})
assert.equal(tracker.data.tasks[1].end,undefined)
handlers.get('subagent/end')({...child,stopReason:'aborted'})
assert.equal(tracker.data.tasks[1].outcome,'stopped')
assert.equal(tracker.data.tasks[1].end - tracker.data.tasks[1].time,7500)
assert.doesNotMatch(JSON.stringify(tracker.data),/private|secret|foreign-tool|其他工具/)
assert.match(toolDisplay('terminal_send',{text:'python "C:/private/merge-batch-graphs.py" .'}),/python <UA>\/merge-batch-graphs.py/)
assert.equal(toolDisplay('enterprise.exec',{argv:['git','status']}),'enterprise.exec · git status')
assert.match(toolDisplay('list_agents',{}),/list_agents/)
call('r','job_output',{})
observer.dispose(false)
assert.equal(commands[0].outcome,'unknown')
assert.equal(handlers.size,0)
console.log('PASS PowerShell, unknown tools, nested task isolation, job lifecycle, timing and redaction')
