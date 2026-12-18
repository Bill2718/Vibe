import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { client, password } from '../scripts/local-client.mjs'

const admin=client(), member=client()
let secret=crypto.randomUUID()
let rejectPassword=false, name='系统知识'
let logins=0, token='', expire=false
const mock=createServer(async (req,res)=>{
  let data
  res.setHeader('Content-Type','application/json')
  if (req.url==='/api/v1/auth/login') {
    let body=''
    for await (const part of req) body+=part
    const login=JSON.parse(body)
    if (rejectPassword||login.email!=='kb-reader'||login.password!==secret) return res.writeHead(401).end('{}')
    token='token-'+ ++logins
    return res.end(JSON.stringify({success:true,token}))
  }
  if(req.headers.authorization!=='Bearer '+token || expire) {
    expire=false
    return res.writeHead(401).end('{}')
  }
  if(req.url==='/api/v1/knowledge-bases') data=[{id:'A',name:'系统知识',tenant_id:11}]
  else if(req.url==='/api/v1/knowledge-bases/A') data={id:'A',name,tenant_id:11}
  else if(req.url==='/api/v1/knowledge-bases/A/hybrid-search') data=[{knowledge_base_id:'A',id:'part',knowledge_id:'doc',knowledge_title:'工单规则',content:'仅限授权车间'}]
  else return res.writeHead(404).end('{}')
  res.end(JSON.stringify({success:true,data}))
})
mock.listen(0,'127.0.0.1')
await once(mock,'listening')
try {
  await admin('login',{username:'admin',password})
  const {id:sid}=await admin('systems',{code:'CONNECTION',name:'知识库连接测试',description:''})
  const root='systems/'+sid+'/'
  const mpass=crypto.randomUUID()
  const {id:uid}=await admin('users',{username:'knowledge-reader',name:'成员',password:mpass})
  await member('login',{username:'knowledge-reader',password:mpass})
  await admin(root+'manage/member',{uid,roles:['req']})
  const cfg={origin:'http://127.0.0.1:'+mock.address().port,email:'kb-reader',password:secret,revision:0}
  await member(root+'manage/knowledge-connect',cfg,403)
  await admin(root+'manage/knowledge-connect',{...cfg,email:'   '},400)
  await admin(root+'manage/knowledge-connect',{...cfg,password:'wrong'},502)
  const listed=await admin(root+'manage/knowledge-connect',{...cfg,email:'  kb-reader  '})
  assert.equal(listed.email,cfg.email)
  assert.deepEqual(listed.options,[{kb:'A',name:'系统知识',tenant:'11'}])
  assert.ok(!JSON.stringify(listed).includes(secret))
  await admin(root+'manage/knowledge-save',{...cfg,kb:'B'},403)
  const saved=await admin(root+'manage/knowledge-save',{...cfg,kb:'A'})
  assert.equal(saved.revision,1)
  const info=await admin(root+'knowledge')
  assert.deepEqual(info.connection,{origin:cfg.origin,email:cfg.email,hasPassword:true})
  assert.ok(!JSON.stringify(info).includes(secret))
  assert.equal((await member(root+'knowledge')).connection,undefined)
  await member(root+'knowledge/ask',{revision:0,query:'工单规则'},409)
  const priorLogins=logins
  expire=true
  const result=await member(root+'knowledge/ask',{revision:1,query:'工单规则'})
  assert.equal(result.hits[0].excerpt,'仅限授权车间')
  assert.equal(logins,priorLogins+1)
  name='更新后的知识库'
  const verified=await member(root+'knowledge/check',{revision:1})
  const refreshed=await admin(root+'knowledge')
  assert.equal(refreshed.name,name)
  assert.equal(refreshed.verified,verified.verified)
  rejectPassword=true
  await admin(root+'manage/knowledge-connect',{...cfg,password:'',revision:1},502)
  await admin(root+'manage/knowledge-save',{...cfg,password:'',revision:1,kb:'A'},502)
  rejectPassword=false
  await admin(root+'manage/knowledge-connect',{...cfg,password:'',revision:1,email:'other@example.com'},400)
  await admin(root+'manage/knowledge-connect',{...cfg,password:'',revision:1,origin:'https://example.invalid'},400)
  await admin(root+'manage/knowledge-save',{...cfg,kb:'A'},409)
  await admin(root+'manage/knowledge-save',{...cfg,password:'bad',revision:1,kb:'A'},502)
  assert.equal((await member(root+'knowledge/ask',{revision:1,query:'工单规则'})).hits.length,1)
  await admin(root+'manage/knowledge-connect',{...cfg,password:'',revision:1})
  const same=await admin(root+'manage/knowledge-save',{...cfg,password:'',revision:1,kb:'A'})
  assert.equal(same.revision,1)
  await member(root+'knowledge/ask',{revision:1,query:'工单规则'})
  secret=crypto.randomUUID()
  const changed=await admin(root+'manage/knowledge-save',{...cfg,password:secret,revision:1,kb:'A'})
  assert.equal(changed.revision,2)
  await member(root+'knowledge/ask',{revision:1,query:'工单规则'},409)
  await admin(root+'manage/knowledge-unbind',{revision:2})
  await member(root+'knowledge/ask',{revision:3,query:'工单规则'},409)
  assert.equal((await admin(root+'knowledge')).connection,null)
  console.log('PASS credential-based connection, permission, list and save, token renewal, masked config, question retrieval and unbind')
} finally {
  mock.close()
}
