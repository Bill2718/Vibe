import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installKnowledgeSessions } from '../plugin/knowledge-session.mjs'

const home = await mkdtemp(join(tmpdir(), 'vibe-knowledge-qa-'))
let revision = 1, enabled = true, qaPolicyRevision, allowModel = true

const server = createServer(async (req, res) => {
  const send = (value, status = 200) => res.writeHead(status, {'content-type':'application/json'}).end(JSON.stringify(value))
  if (req.url === '/vibe/api/me') return send({user:{id:1}, systems:[{id:1,enabled,roles:['test'],name:'MES',knowledgeName:"工单知识",knowledgeRevision:revision,qaPolicyRevision}]})
  if (req.url === '/vibe/api/systems/1/policies/qa') return send({stage:'qa',revision:qaPolicyRevision,
    config:{opening:'先核对工单号',guidance:'按工单列出依据',allowModel}})
  send({error:'未知接口'},404)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const sessions = new Map([['desktop','cookie']])
let guard
const events = {}
const bind = installKnowledgeSessions({on(k,fn){events[k]=fn},tools:{guard(g){guard=g}}},()=>origin,home,sessions)
try {
  let response
  const req = {method:'POST',headers:{'x-vibe-user':'1','x-vibe':'1'},async *[Symbol.asyncIterator](){yield '{"sid":1}'}}
  const res = {setHeader(){}, writeHead(){return this},end(body){response=JSON.parse(body)}}
  await bind(req,res,'cookie')
  assert.ok(response.id)
  const session = {id:response.id,header:{cwd:response.root}}
  const list = {agent:{session},name:'weknora_list_knowledge_bases',arguments:{name:'工单知识'}}
  const search = {agent:{session},name:'weknora_search',arguments:{query:'齐套',knowledge_base_ids:['A']}}
  const read = {agent:{session},name:'weknora_read_document',arguments:{knowledge_id:'doc'}}
  const pre = (exec=list)=>events['tools/pre-execute'](exec,()=>({kind:'allow'}))
  const done = (exec,value)=>events['tools/result'](exec,{isError:false,value})
  assert.match(response.prompt,/工单知识/)
  for(const name of ['shell','vibe_knowledge','weknora_ask']) assert.ok(guard({...list,name}))
  assert.ok(guard({...list,arguments:{}}))
  assert.ok(guard(search))
  assert.equal(guard(list),undefined)
  assert.equal((await pre()).kind,'allow')
  const kb = {id:'A',name:'工单知识'}
  done(list,{knowledge_bases:[kb,{...kb,id:'B'}]})
  assert.ok(guard(search))
  done(list,{knowledge_bases:[kb]})
  assert.equal(guard(search),undefined)
  for(const ids of [[],['B'],['A','B']]) assert.ok(guard({...search,arguments:{knowledge_base_ids:ids}}))
  assert.ok(guard({...search,arguments:{...search.arguments,knowledge_ids:['other']}}))
  assert.ok(guard(read))
  done(search,{knowledge_base_ids:['A'],results:[{knowledge_id:'doc'}]})
  assert.equal(guard(read),undefined)
  assert.ok(guard({...read,arguments:{knowledge_id:'other'}}))
  revision=2
  assert.match((await pre()).reason,/配置已变化/)
  revision=1
  enabled=false
  assert.match((await pre()).reason,/访问权限/)
  enabled=true
  qaPolicyRevision=3
  await bind(req,res,'cookie')
  assert.match(response.prompt,/先核对工单号/)
  assert.match(response.prompt,/按工单列出依据/)
  const newer = {id:response.id,header:{cwd:response.root}}
  assert.ok(guard({...search,agent:{session:newer}}))
  qaPolicyRevision++
  assert.match((await pre({...list,agent:{session:newer}})).reason,/问答配置已变化/)
  allowModel=false
  await bind(req,res,'cookie')
  assert.match(response.error,/暂停知识问答/)
  sessions.clear()
  assert.match((await pre()).reason,/登录已切换/)
  console.log('PASS enterprise knowledge QA session, follow-up retrieval, source, isolation, revision and logout')
} finally {
  await new Promise(resolve=>server.close(resolve))
  await rm(home,{recursive:true,force:true})
}
