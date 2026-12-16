import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {discover} from '../plugin/skills/vibe-development/scripts/discover.mjs'
import {derive} from '../plugin/source-review.mjs'
import {designSession} from '../plugin/design-review.mjs'

const cwd=mkdtempSync(join(tmpdir(),'vibe-discovery-'))
const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
const write=(file,code)=>writeFileSync(join(cwd,'src',file),code)
try {
  mkdirSync(join(cwd,'src'))
  git('init','-q')
  write('index.js',`import {make} from './order.js'
let service
service = make()
function total(n) { return service.fee(n) }`)
  write('order.js',`import {build} from './policy.js'
export function make() {
  const rules=build()
  function fee(n,limit=12) { return rules.check(n,limit) }
  return {fee}
}`)
  write('policy.js',`export function build() {
  function check(n,cap=40) { return n.cost + cap }
  return {check}
}`)
  write('other.js','function check(n,cap=70){return n.cost + cap}')
  git('add','src')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixtures')
  const sha=git('rev-parse','HEAD')
  const spec={dirs:['src'],proposal:'调整 src/index.js 的 total 函数',ac:'AC-01',scope:'费用'}
  write('policy.js','throw Error("not the requested version")')
  const found=discover(cwd,sha,spec)
  assert.deepEqual(found.map(f=>f.chain.map(x=>x.call)),[['total','service.fee','rules.check']])
  assert.equal(derive(found,sha+' AC-01')[0].marker,'rules.check(cap=12)')
  assert.throws(()=>discover(cwd,sha,{...spec,dirs:['src/index.js']}),/没有定位/)
  assert.throws(()=>discover(cwd,sha,{...spec,dirs:['../src']}),/授权目录/)
  assert.throws(()=>discover(cwd,sha,{...spec,proposal:'no references'}),/没有定位/)
} finally {
  rmSync(cwd,{recursive:true,force:true})
}
const session=designSession('AC-01 ratio=0.123',[],'[{"ratio":0.123456789}]')
const first=session.review({checks:[],findings:[]})
assert.equal(first.corrections[0].source,'precision')
session.revise([{line:1,text:'AC-01 ratio=0.12346'}])
const verdict=()=>({checks:[{id:'R1',resolved:true,reason:'已核对'}],findings:[]})
assert.equal(session.review(verdict()).checks[0].resolved,false)
session.revise([{line:1,text:'AC-01 ratio=0.123456789 ≈ 0.123'}])
assert.equal(session.review(verdict()).corrections.length,0)
console.log('PASS 自动定位跨模块调用、同名隔离、提交与目录边界、精度复查')
