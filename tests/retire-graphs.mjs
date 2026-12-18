import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { db } from '../server/core.ts'
import { client, password } from '../scripts/local-client.mjs'

assert.ok(!process.env.VIBE_DATABASE_URL && process.env.VIBE_HOME?.startsWith(process.cwd() + '/.local/knowledge.'))
const api = client()
await api('login', { username: 'admin', password })
const { id: sid } = await api('systems', { code: 'ARCHIVE', name: '升级回归', description: '' })
const root = 'systems/' + sid + '/'
const content = {title:'历史引用', doc:{type:'blocknote',version:1,blocks:[
  {type:'paragraph', content:[{type:'text',text:'历史业务说明',styles:{}}]}
]}}
const {id} = await api(root + 'records', {kind:'req', base:0, content})
const c = await db.connect()
try {
  await c.query('BEGIN')
  await c.query("INSERT INTO system_graphs (sid,owner_id,version,directory_binding) VALUES ($1,1,5,gen_random_uuid())",[sid])
  await c.query("INSERT INTO graph_references VALUES ($1,$2,5,ARRAY['f1'])",[id,sid])
  await c.query("INSERT INTO graph_jobs (sid,trigger,status,lease) VALUES ($1,'manual','running',gen_random_uuid())",[sid])
  await c.query(await readFile(new URL('../server/migrations/021-retire-local-graphs.sql',import.meta.url),'utf8'))
  assert.equal((await c.query("SELECT 1 FROM graph_jobs WHERE sid=$1 AND status='cancelled' AND lease IS NULL",[sid])).rowCount,1)
  assert.equal((await c.query("SELECT 1 FROM system_graphs WHERE sid=$1 AND NOT enabled AND directory_binding IS NULL",[sid])).rowCount,1)
  await c.query('COMMIT')
} finally {
  c.release()
  await db.end()
}
const system = (await api('me')).systems.find(s=>s.id===sid)
assert.ok(!Object.keys(system).some(key=>key.startsWith('graph')))
await api(root+'graph',undefined,404)
await api(root+'graph/search',{query:'采购'},404)
await api('graph-agent/claim',{sid},404)
await api(root+'records',{kind:'req',base:0,content,graph:{version:5}},400)
const old = await api(root+'board/records/'+id)
assert.equal(old.graphVersion,5)
console.log('PASS obsolete graph routes retired and historical requirement references retained')
