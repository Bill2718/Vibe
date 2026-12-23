import assert from 'node:assert/strict'
import { registrationFields, readList } from '../commit-list.mjs'
const system={repos:[{bindingId:'a',name:'后端'},{bindingId:'b',name:'前端'}]}
const repos=[{name:'前端',commits:[{sha:'b'.repeat(40),branch:'dev',message:'按钮\n导出',files:['a.js']},{sha:'c'.repeat(64)}]},
  {name:'后端',bindingId:'a',commits:[{sha:'a'.repeat(40),message:'接口'}]}]
const pack=(list,body='说明')=>registrationFields(system,list,body,true)
const result=pack(repos)
assert.equal(result.bindingId,'a')
const git={repoId:'a',sha:result.sha}
const read=changes=>readList({changes,git})
assert.deepEqual(read(result.changes),[{...repos[0],bindingId:'b'},repos[1]])
assert.equal(read('老记录'),undefined)
assert.throws(()=>read(result.changes.replace('按钮','其他')),/清单/)
assert.throws(()=>readList({changes:result.changes,git:{...git,repoId:'x'}}),/清单/)
assert.throws(()=>pack([repos[0]]),/首个绑定仓库/)
assert.throws(()=>pack([repos[1],{name:'其他',commits:[{sha:'123'}]}]),/SHA/)
assert.throws(()=>pack([repos[1],repos[1]]),/重复/)
const max=40000-result.changes.length+2
assert.equal(pack(repos,'x'.repeat(max)).changes.length,40000)
assert.throws(()=>pack(repos,'x'.repeat(max+1)),/40000/)
assert.equal(registrationFields(system,[repos[0]],'同仓',false).sha,'b'.repeat(40))
console.log('PASS commit list round trip, primary selection, legacy fallback, integrity, duplicate and size guards')
const baseline={sha:'c'.repeat(64)}
const single={repos:[system.repos[1]]}
assert.throws(()=>registrationFields(single,[repos[0]],'说明',false,baseline),/混入.*基线/)
assert.throws(()=>registrationFields(system,repos,'说明',true,{commits:[{bindingId:'b',...baseline}]}),/混入.*基线/)
assert.doesNotThrow(()=>registrationFields(system,repos,'说明',true,{commits:[{bindingId:'a',...baseline}]}))
assert.doesNotThrow(()=>registrationFields(single,[{...repos[0],commits:[repos[0].commits[1]]}],'补登记',false,baseline))
console.log('PASS baseline isolation, multi-repo scope and single backfill')
