import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { client, password } from '../scripts/local-client.mjs'
import { db } from '../server/core.ts'

const admin = client(), member = client()
try {
  await admin('login', { username:'admin', password })
  const { id:sid } = await admin('systems', {code:'EAM',name:'设备',description:''})
  const root = 'systems/' + sid + '/'
  const manage = root + 'manage/knowledge'
  const pass = crypto.randomUUID()
  const { id:uid } = await admin('users', {username:'kb-user',name:'成员',password:pass})
  await admin(root+'manage/member',{uid,roles:['req']})
  await member('login',{username:'kb-user',password:pass})
  assert.equal((await admin(manage)).revision,0)
  await member(manage,{name:'未授权修改',revision:0},403)
  const saved = await admin(manage,{name:'设备制度',revision:0})
  assert.equal(saved.name,'设备制度')
  assert.equal(saved.revision,1)
  const info = (await member('me')).systems.find(s=>s.id===sid)
  assert.equal(info.knowledgeName,'设备制度')
  assert.equal(info.knowledgeRevision,1)
  await admin(manage,{name:'旧版本',revision:0},409)
  const content = {title:'人工需求',background:'背景',goal:'目标',detail:'详情',cases:[{scene:'场景',expected:'预期'}],notes:''}
  const first = await member(root+'records',{kind:'req',base:0,content})
  assert.ok(first.id)
  const citations = [{title:'检修规则',document:'doc',location:'详细需求',usage:'限定授权设备'}]
  const second = await member(root+'records',{kind:'req',base:0,content,knowledge:{revision:1,citations}})
  const record = await member(root+'board/records/'+second.id)
  assert.deepEqual(record.knowledge.citations,citations)
  assert.equal(record.knowledge.name,'设备制度')
  await admin(root+'policies/req',{revision:0,config:{allowModel:false}})
  assert.equal((await member('me')).systems.find(s=>s.id===sid).knowledgeAllowed.req,false)
  await member(root+'records',{kind:'req',base:0,content,knowledge:{revision:1,citations}},403)
  await admin(root+'policies/req',{revision:1,config:null})
  const migration = await db.connect()
  try {
    await migration.query('BEGIN')
    await migration.query(await readFile(new URL('../server/migrations/020-knowledge-connection.sql',import.meta.url),'utf8'))
    await migration.query("INSERT INTO knowledge_connections(sid,source,origin,email,password) VALUES($1,'legacy','https://fixture.invalid','reader','fixture-secret')",[sid])
    await migration.query("UPDATE knowledge_bindings SET source='legacy',origin='https://fixture.invalid',tenant='tenant',kb='kb' WHERE sid=$1",[sid])
    await migration.query("INSERT INTO knowledge_bindings(sid,revision,state,source,origin,tenant,kb,name,actor,verified) SELECT sid,2,'active','file',origin,tenant,kb,'仅限人工',actor,now() FROM knowledge_bindings WHERE sid=$1 AND revision=1",[sid])
    await migration.query(await readFile(new URL('../server/migrations/032-dsh-knowledge.sql',import.meta.url),'utf8'))
    assert.equal((await migration.query("SELECT to_regclass('knowledge_connections') AS table_name")).rows[0].table_name,null)
    assert.equal((await migration.query('SELECT state FROM knowledge_bindings WHERE sid=$1 AND revision=2',[sid])).rows[0].state,'disabled')
    const legacy = (await migration.query('SELECT source,origin,tenant,kb,name FROM knowledge_bindings WHERE sid=$1 AND revision=1',[sid])).rows[0]
    assert.deepEqual(legacy,{source:'',origin:'',tenant:'',kb:'',name:'设备制度'})
    assert.deepEqual((await migration.query('SELECT review FROM record_knowledge WHERE record=$1',[second.id])).rows[0].review.citations,citations)
  } finally {
    await migration.query('ROLLBACK')
    migration.release()
  }
  await admin(manage,{name:'更新制度',revision:1})
  await member(root+'records',{kind:'req',base:0,content,knowledge:{revision:1,citations}},409)
  assert.deepEqual((await member(root+'board/records/'+second.id)).knowledge.citations,citations)
  await admin(manage,{name:'',revision:2})
  assert.ok(!(await member('me')).systems.find(s=>s.id===sid).knowledgeName)
  await admin(root+'knowledge/search',{query:'规则'},404)
  console.log('PASS name configuration, authorization, revision, optional citations and history')
} finally { await db.end() }
