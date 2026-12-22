import assert from 'node:assert/strict'
import {repositoryContext, sessionEvidence, testingScope} from '../repository-context.mjs'
import {registerDev} from '../development-session.mjs'

const repos=['backend','frontend'].map(name=>({name,bindingId:name,source:'https://fixture.invalid/'+name,branch:'main'}))
const t={system:{repos},origin:'https://fixture.invalid',scope:{scope:'v',repositories:repos.map(({bindingId})=>({bindingId,directories:['.']}))}}
const status=async ({action,body})=>{
  assert.equal(action,'status')
  return body.bindingId==='backend'?{}:{path:'/work/ui',branch:'feature',sha:'b'.repeat(40),dirty:true}
}
for(const reverse of [false,true]){
  if(reverse)t.scope.repositories.reverse()
  const list=await repositoryContext(t,'',status)
  const ui=list.find(r=>r.name==='frontend')
  assert.equal(ui.path,'/work/ui')
  assert.equal(ui.branch,'feature')
  assert.equal(ui.dirty,true)
  assert.equal(list.find(r=>r.name==='backend').path,null)
  assert.equal(sessionEvidence({...t,repositories:list}),undefined)
  assert.ok(list.every(r=>!('primary' in r)))
}
assert.deepEqual(await repositoryContext({...t,withoutGit:true},'',()=>assert.fail()),[])
for(const status of [403,409])await assert.rejects(repositoryContext(t,'',async()=>{throw Object.assign(Error('denied'),{status,authorization:true})}),/denied/)
let tool
registerDev({tools:{register(v){tool=v}}},{})
assert.deepEqual(tool.parameters.properties.action.enum,['context','mcp','design','save','test','submit'])
console.log('PASS either order, missing checkout, local branch, no-code scope, permission changes and native-only code tools')

const tester = {roles:['test'], repos}
assert.equal(testingScope(tester,false),undefined)
assert.equal(testingScope({...tester,roles:['req']},true),undefined)
const testing = {...t,system:tester,scope:testingScope(tester,true)}
assert.equal((await repositoryContext(testing,'',status)).length,2)
assert.deepEqual(await repositoryContext({...testing,planOnly:true},'',()=>assert.fail()),[])
assert.deepEqual(await repositoryContext({...testing,withoutGit:true},'',()=>assert.fail()),[])
console.log('PASS test-only role, disabled analysis, Web and no-code boundaries')
