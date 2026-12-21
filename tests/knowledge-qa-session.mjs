import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installKnowledgeSessions } from '../plugin/knowledge-session.mjs'

const home = await mkdtemp(join(tmpdir(), 'vibe-knowledge-qa-'))
let revision = 1, enabled = true, qaPolicyRevision, allowModel = true
const requests = []
const server = createServer(async (req, res) => {
  const send = (value, status = 200) => res.writeHead(status, {'content-type':'application/json'}).end(JSON.stringify(value))
  if (req.url === '/vibe/api/me') return send({user:{id:1}, systems:[{id:1,enabled,roles:['test'],name:'MES',knowledgeRevision:revision,qaPolicyRevision}]})
  if (req.url === '/vibe/api/systems/1/policies/qa') return send({stage:'qa',revision:qaPolicyRevision,
    config:{opening:'先核对工单号',guidance:'按工单列出依据',allowModel}})
  if (req.url === '/vibe/api/systems/1/knowledge/ask') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push(JSON.parse(Buffer.concat(chunks)))
    return send({hits:[{title:'工单流程',content:'工单下达前须确认物料'}]})
  }
  send({error:'未知接口'},404)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const sessions = new Map([['desktop','cookie']])
let tool, guard
const bind = installKnowledgeSessions({tools:{register(t){tool=t},guard(g){guard=g}}},()=>origin,home,sessions)
try {
  let response
  const req = {method:'POST',headers:{'x-vibe-user':'1','x-vibe':'1'},async *[Symbol.asyncIterator](){yield '{"sid":1}'}}
  const res = {setHeader(){}, writeHead(){return this},end(body){response=JSON.parse(body)}}
  await bind(req,res,'cookie')
  assert.ok(response.id)
  const session = {id:response.id,header:{cwd:response.root}}
  const execute = query=>tool.execute({query},{agent:{session}})
  assert.ok(guard({name:'shell',agent:{session}}))
  assert.equal(guard({name:'vibe_knowledge',agent:{session}}),undefined)
  assert.match(await execute('工单下达'),/工单流程/)
  assert.match(await execute('物料检查'),/工单流程/)
  assert.deepEqual(requests,[{query:'工单下达',revision:1},{query:'物料检查',revision:1}])
  await assert.rejects(tool.execute({query:'工单下达'},{agent:{session:{id:'other'}}}),/重新|打开/)
  revision=2
  await assert.rejects(execute('工单下达'),/配置已变化/)
  revision=1
  enabled=false
  await assert.rejects(execute('工单下达'),/访问权限/)
  enabled=true
  qaPolicyRevision=3
  await bind(req,res,'cookie')
  assert.match(response.prompt,/先核对工单号/)
  const newer = {id:response.id,header:{cwd:response.root}}
  const query = () => tool.execute({query:'齐套'}, {agent:{session:newer}})
  assert.match(await query(),/按工单列出依据/)
  assert.equal(requests.at(-1).policyRevision,3)
  qaPolicyRevision++
  await assert.rejects(query(),/问答配置已变化/)
  allowModel=false
  await bind(req,res,'cookie')
  assert.match(response.error,/暂停知识问答/)
  sessions.clear()
  await assert.rejects(execute('工单下达'),/登录已切换/)
  console.log('PASS enterprise knowledge QA session, follow-up retrieval, source, isolation, revision and logout')
} finally {
  await new Promise(resolve=>server.close(resolve))
  await rm(home,{recursive:true,force:true})
}
