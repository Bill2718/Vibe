import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { selectBaseSkill, attachBaseSkill, scopedContent, verifyInstalled } from '../base-skill.mjs'

const task = {sid:2, sessionId:'a', started:Date.now()}
const stage = 'req', name = 'vibe-requirement'
const row = {stage, name, custom:true, version:3, defaultVersion:9}
const content = '当前发布版本'
const snapshot = {id:3,stage,action:'new',content,sha256:createHash('sha256').update(content).digest('hex')}
const select = (item, file=snapshot) => selectBaseSkill(task,stage,async (_,path) =>
  path.endsWith('/skills') ? {items:[item]} : file)
assert.equal((await select({...row,custom:false,version:9},{...snapshot,id:9})).source,'platform')
assert.equal((await select({...row,custom:false,version:null,defaultVersion:null})).source,'bundled')
await assert.rejects(select({...row,custom:false}),/生效版本/)
await assert.rejects(select({}),/目录/)
for (const bad of [{id:9},{stage:'dev'},{content:'替换'},{action:'edit'}])
  await assert.rejects(select(row,{...snapshot,...bad}),/校验失败/)
await assert.rejects(selectBaseSkill(task,stage,async()=>{throw Error('401')}),/401/)
task.baseSkill = await select(row)
assert.equal(task.baseSkill.source,'system')
const agent = {session:{id:'a'}}
task.boundAgent = new WeakRef(agent)
task.enterpriseAuthorize = async () => {}
attachBaseSkill(task,agent)
assert.equal(await scopedContent(name,{...agent}),undefined)
assert.equal(await scopedContent('vibe-design',agent),undefined)
assert.deepEqual(await Promise.all([
  verifyInstalled(agent,()=>scopedContent(name,agent)), scopedContent(name,agent),
]),[undefined,content])
task.enterpriseAuthorize = async () => {throw Error('已撤权')}
await assert.rejects(scopedContent(name,agent),/已撤权/)
task.cancelled = true
await assert.rejects(scopedContent(name,agent),/已失效/)
console.log('PASS base skill precedence, integrity, session isolation and authorization')
