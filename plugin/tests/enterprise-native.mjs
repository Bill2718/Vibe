import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {prepareSkills,attachSkills,recommendations,disposeSkills} from '../enterprise-skills.mjs'

const footer='仅使用本阶段已授权的 Vibe 上下文和工具。缺关键输入时先澄清，区分已知、假设与未验证项。将本步具体结论和对应交付字段、事实来源回填 method_result，按进度继续。工具或权限不足导致无法完成时用 method_fail。遵守内置阶段的交付格式、执行及确认要求。'
const home=await mkdtemp(join(tmpdir(),'enterprise-native-'))
const task={uid:1,sid:2,sessionId:'s',origin:'http://localhost',cookie:'test'}
let provider
const agent={session:{id:'s'},ctx:{inject(_,fn){fn({skills:{
  list:()=>[{name:'vibe-ent-review'}],
  registerProvider(factory){provider=factory({});return ()=>{}}
}})}}}
const files={}
const items=['review','other'].map((key,i)=>{
  const data={'SKILL.md':'---\r\nname: '+key+'\r\n---\r\n保留方法正文\r\n\r\n'+footer+(i?'\n用户补充说明':'\r\n')}
  files[key]=data
  return {key,source:'platform',version:i+1,description:key,digest:createHash('sha256').update(JSON.stringify(data)).digest('hex')}
})
const api=async(_,path)=>path.endsWith('/methods')?{items,executionEnabled:false}:
  path.includes('compositions/')?{items:[items[0]]}:
  {...items.find(x=>x.key===path.split('/').pop()),files:files[path.split('/').pop()]}
try {
  await prepareSkills(task,'test',home,api)
  await attachSkills(task,agent)
  const opts={scope:agent}
  assert.deepEqual(await provider.list({scope:{}}),[])
  const entries=await provider.list(opts)
  assert.equal(entries.length,2)
  const [review,other]=items.map(i=>entries.find(e=>e.metadata.key===i.key))
  assert.notEqual(review.name,'vibe-ent-review')
  assert.deepEqual(recommendations(task).recommendedSkills,[review.name])
  const body=(await provider.get(review,opts)).content
  assert.match(body,/保留方法正文/)
  assert.doesNotMatch(body,/method_result|method_fail/)
  assert.ok((await provider.get(other,opts)).content.includes(footer))
  const cache=(await readdir(home,{recursive:true})).find(x=>x.endsWith(items[0].digest+'.json'))
  assert.deepEqual(JSON.parse(await readFile(join(home,cache),'utf8')),files.review)
  task.enterpriseAuthorize=async()=>{throw Error('已撤权')}
  await assert.rejects(provider.get(other,opts),/已撤权/)
  assert.deepEqual(await provider.list(opts),[])
  console.log('PASS optional recommendations, personal collision, legacy footer, original cache, session isolation and revocation')
} finally {
  disposeSkills(task)
  await rm(home,{recursive:true,force:true})
}
