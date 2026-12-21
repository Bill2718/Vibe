import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSessions } from '../plugin/session.mjs'
import { installSkills } from '../plugin/skill-provider.mjs'

const home = mkdtempSync(join(tmpdir(), 'vibe-req-'))
const runs = new Map()
const systems = ['MES', 'WMS', 'OLD'].map((code, i) => ({
  id: i+1, code, enabled: true, roles: ['req'], requirementSkillProtocol: i < 2 ? 1 : undefined,
}))
let fault, version = '1.0'
const server = createServer(async (req, res) => {
  const send = value => res.end(JSON.stringify(value))
  const path = req.url.slice('/vibe/api/'.length)
  if (path === 'me') return send({user:{id:1}, systems})
  const [,sid,action,id,op] = path.split('/')
  if (action === 'board') return send({items:[],systemTotal:0})
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  if (id) {
    const run = runs.get(id)
    assert.equal(run.sid, Number(sid))
    if (op==='stop') { run.stopped=true; return send({ok:true}) }
    assert.equal(run.sessionId, body.sessionId)
    if (op==='loaded') {
      assert.equal(body.sha256,run.sha256)
      assert.match(body.source,/^vibe-run-/)
      return send({ok:fault!=='ack',runId:id})
    }
    if (fault === 'deny') return res.writeHead(403).end('{"error":"已撤回"}')
    return send({...run, content:fault === 'digest' ? 'wrong' : run.content})
  }
  const content = systems[sid-1].code + version
  const meta = {
    ...body, sid:Number(sid), uid:1, runId:randomUUID(), version,
    sha256:createHash('sha256').update(content).digest('hex'),
  }
  runs.set(meta.runId, {...meta, content})
  send(fault === 'session' ? {...meta,sessionId:'wrong'} : meta)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let global, guard
const providers = new Map()
const tools = new Map()
const ctx = {
  tools: { guard(fn) {guard=fn}, register: t => tools.set(t.name, t.execute) },
  skills: {
    registerProvider: factory => { global = factory() },
    async get(name, options) {
      const scoped = providers.get(options.scope)
      const provider = scoped ?? global
      const entry = (await provider.list()).find(x=>x.name === name)
      const result = await provider.get(entry, scoped && fault === 'child' ? {scope:{}} : options)
      if (fault === (scoped ? 'shadow' : 'origin')) return {...result,provider:'unrelated'}
      return result
    },
  },
}
installSkills(ctx)
const sessions = new Map([['local','test=1']])
const handler = installSessions(ctx, origin, home, sessions)
const bridge = createServer((req,res) => handler(req,res,'test=1'))
bridge.listen(0,'127.0.0.1')
await once(bridge,'listening')
const post = async (data, status=200, trial=false) => {
  const result = await fetch('http://127.0.0.1:'+bridge.address().port+'/vibe/api/'+(trial?'requirement-trial':'requirement-session')+(data.id?'/cancel':''), {
    method:'POST',headers:{'x-vibe':'1','x-vibe-user':'1'},body:JSON.stringify(data),
  })
  const body = await result.json()
  assert.equal(result.status,status,body.error)
  return body
}
async function open(sid,trial) {
  const {id,root,prompt} = await post({sid,trial},200,!!trial)
  assert.ok(prompt.includes(systems[sid-1].code))
  const agent = {
    session:{id,header:{cwd:root},events:[]},
    ctx:{inject(deps, mount) {
      assert.deepEqual(deps,['skills'])
      const dispose = () => providers.delete(agent)
      mount({skills:{registerProvider(factory) {
        assert.ok(!providers.has(agent))
        providers.set(agent,factory())
        return dispose
      }}})
      return {dispose}
    }},
  }
  const act = (action='context', who=agent) => tools.get('vibe_requirement')({action},{agent:who})
  return {id, agent, act, read: async () => JSON.parse(await act()).skill}
}
try {
  const [a,b] = await Promise.all([open(1),open(2)])
  assert.equal(a.agent.session.header.cwd, b.agent.session.header.cwd)
  await assert.rejects(a.act('lookup'), /先调用 context/)
  version = '2.0'
  const c = await open(1)
  for (let i=0;i<20;i++) {
    assert.deepEqual(await Promise.all([a.read(),b.read(),c.read()]), ['MES1.0','WMS1.0','MES2.0'])
    assert.equal(providers.size,0)
  }
  await assert.rejects(a.act('lookup',{...a.agent}), /先调用 context/)
  await assert.rejects(a.act('submit'), /不支持正式提交/)
  for (const [key,pattern] of Object.entries({
    origin:/入口缺失/, shadow:/实际来源/, child:/会话不匹配/, digest:/内容校验/, deny:/已撤回/,
  })) {
    fault = key
    await assert.rejects(a.read(),pattern)
    assert.equal(providers.size,0)
    await assert.rejects(a.act('lookup'), /先调用 context/)
  }
  fault = 'session'
  assert.match((await post({sid:1},400)).error,/绑定不匹配/)
  fault = null
  systems[0].requirementSkillProtocol = 2
  assert.match((await post({sid:1},400)).error,/协议不兼容/)
  await assert.rejects(a.read(),/接入方式已变化/)
  systems[0].requirementSkillProtocol = 1
  systems[0].roles = []
  await assert.rejects(a.read(), /无需求权限/)
  systems[0].roles = ['req']
  await post({sid:2,id:a.id},400)
  assert.equal(await a.read(),'MES1.0')
  await post({sid:1,id:a.id})
  await post({sid:1,id:a.id})
  await assert.rejects(a.read(),/重新进入/)
  assert.equal(await b.read(),'WMS1.0')
  assert.match(await (await open(3)).read(),/你是 Vibe 需求分析师/)
  version='draft-8-r2'
  const trial={draft:8,revision:2,sha256:createHash('sha256').update('OLD'+version).digest('hex')}
  await post({sid:3,trial},400)
  await post({sid:3,trial},400,true)
  systems[2].roles.push('admin')
  await post({sid:3,trial,record:1},400,true)
  const test=await open(3,trial)
  const msg=JSON.parse(await test.act())
  assert.equal(msg.trial,true)
  assert.equal(msg.requirements,undefined)
  assert.equal(msg.viewer,undefined)
  assert.equal(msg.skillSource.sha256,trial.sha256)
  for(const action of ['lookup','knowledge','edit','draft','submit'])
    await assert.rejects(test.act(action),/试用只允许/)
  assert.match(guard({agent:test.agent,name:'vibe_connect'}),/仅允许/)
  fault='ack'
  await assert.rejects(test.read(),/未确认/)
  assert.equal(providers.size,0)
  fault=null
  await post({sid:3,id:test.id})
  assert.equal(runs.get(msg.skillSource.runId).stopped,true)
  assert.match(guard({agent:test.agent,name:'vibe_connect'}),/试用已结束/)
  console.log('PASS dedicated trial bridge, role, tool isolation, failed acknowledgement, stop and cleanup')
  sessions.clear()
  await assert.rejects(b.read(),/登录已切换/)
  console.log('PASS desktop bridge, same cwd, 60 pinned reads, source, version, scope, revocation, cancel, legacy')
} finally {
  bridge.close()
  server.close()
  rmSync(home,{recursive:true,force:true})
}
