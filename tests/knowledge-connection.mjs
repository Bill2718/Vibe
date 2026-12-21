import assert from 'node:assert/strict'
import { client,password } from '../scripts/local-client.mjs'
const admin = client()
await admin('login',{username:'admin',password})
const {id:sid}=await admin('systems',{code:'CONNECTION',name:'知识库名称测试',description:''})
const root='systems/'+sid+'/'
const path=root+'manage/knowledge'
const saved=await admin(path,{name:'  共享资料  ',revision:0})
assert.equal(saved.name,'共享资料')
assert.equal(saved.revision,1)
assert.deepEqual(await admin(path,{name:'共享资料',revision:1}),saved)
await admin(path,{name:'共享资料',revision:1,password:'unexpected'},400)
await admin(root+'manage/knowledge-connect',{},404)
await admin(root+'knowledge/ask',{query:'规则',revision:1},404)
console.log('PASS name normalization, idempotency, retired credential and retrieval routes')
