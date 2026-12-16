import {createHash} from 'node:crypto'
import {execFileSync,spawnSync} from 'node:child_process'
import {readFileSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const check = (ok, reason) => { if (!ok) throw Error('开发检查失败：'+reason) }
const text = value => typeof value==='string' && value.trim().length>0
const list = values => Array.isArray(values) && values.every(text) && new Set(values).size===values.length
export const digest = value => createHash('sha256').update(value).digest('hex')

export function validateScope(scope, basis) {
  check(text(scope?.version) && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(scope.sha),'缺少确认版本或基线')
  for (const key of ['files','acceptance','tasks']) {
    check(list(scope[key]) && scope[key].length,'缺少或重复的范围项 '+key)
  }
  for(const file of scope.files) {
    check(!/[\\\0\r\n]|^[A-Za-z]:/.test(file) && !file.split('/').some(p=>['','.','..','.git'].includes(p.toLowerCase())), '路径无效 '+file)
  }
  if(basis!==undefined){
    for(const token of [scope.version,scope.sha,...scope.files,...scope.acceptance,...scope.tasks]) {
      check(basis.includes(token),'依据缺少 '+token)
    }
    for(const id of basis.match(/\bAC-\d+\b/g)??[]) check(scope.acceptance.includes(id),'未列入范围 '+id)
  }
}

export function validateSteps(steps, scope) {
  check(Array.isArray(steps) && steps.length,'缺少开发步骤')
  const previous = new Set()
  for(const step of steps) {
    check(/^DEV-\d+$/.test(step?.id) && !previous.has(step.id),'开发编号无效或重复')
    check(list(step.depends) && step.depends.every(id=>previous.has(id)),'依赖缺失或顺序错误')
    for(const key of ['files','acceptance','tasks']){
      check(list(step[key]) && step[key].length && step[key].every(v=>scope[key].includes(v)),step.id+' 范围错误 '+key)
    }
    for(const key of ['change','test','expected','onFailure']) check(text(step[key]),step.id+' 缺少 '+key)
    previous.add(step.id)
  }
  for(const key of ['files','acceptance','tasks']){
    const covered = new Set(steps.flatMap(s=>s[key]))
    for(const value of scope[key]) check(covered.has(value),'计划遗漏 '+value)
  }
}

// Hash the actual working files. Do not stage files or run commands suggested by a model.
export function snapshot(cwd, plan) {
  validateScope(plan.scope)
  validateSteps(plan.steps,plan.scope)
  const git=(...args)=>execFileSync('git',['--no-optional-locks',...args],{cwd,encoding:'utf8'})
  check(git('rev-parse','--show-prefix').trim()==='','请在仓库根目录检查')
  check(!git('ls-files','-u','-z'),'存在未解决冲突')
  const {sha,files}=plan.scope
  check(git('rev-parse','HEAD').trim()===sha,'基线已变化')
  const names=(...args)=>git(...args).split('\0').filter(Boolean)
  const diff=['--name-only','--no-renames','--no-ext-diff','-z',sha,'--']
  const changed=[...new Set([...names('diff',...diff),...names('diff','--cached',...diff),
    ...names('ls-files','--others','--exclude-standard','-z')])].sort()
  const states=changed.map(file=>{
    check(files.includes(file),'计划外文件 '+file)
    const path=join(cwd,file)
    const stat=lstatSync(path,{throwIfNoEntry:false})
    if (!stat) return [file,'deleted']
    check(stat.isFile(),'请单独核对非常规文件 '+file)
    return [file,stat.mode,digest(readFileSync(path))]
  })
  const staged=digest(git('diff','--cached','--raw','--no-abbrev','--no-renames','-z',sha,'--'))
  return {changed, fingerprint:digest(JSON.stringify({plan,states,staged}))}
}

export function verifyTests(state,plan,results) {
  check(state.changed.length>0 && Array.isArray(results),'缺少改动或测试记录')
  check(plan.scope.files.every(f=>state.changed.includes(f)),'计划文件未全部落实')
  for(const step of plan.steps) {
    const records=results.filter(r=>r.step===step.id && r.fingerprint===state.fingerprint)
    check(records.length && records.every(r=>r.exit===0 && text(r.command) && text(r.observed)),step.id+' 测试缺失、失败或已过期')
  }
  check(results.every(r=>plan.steps.some(s=>s.id===r.step)),'未知测试步骤')
  return {status:'tested',...state}
}

// Build a local review packet only after a successful test check.
export function packet(cwd,plan,results,red='') {
  const state=verifyTests(snapshot(cwd,plan),plan,results)
  const git=(...args)=>execFileSync('git',['--no-optional-locks',...args],{cwd,encoding:'utf8'})
  const diff=['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color']
  const staged=git(...diff,'--cached',plan.scope.sha,'--')
  const tracked=git(...diff,'--')
  const added=git('ls-files','--others','--exclude-standard','-z').split('\0').filter(Boolean).map(file=>{
    const result=spawnSync('git',[...diff,'--no-index','--','/dev/null',file],{cwd,encoding:'utf8'})
    check(!result.error && result.status===1,'无法读取新增文件 '+file)
    return result.stdout
  }).join('')
  const changes=staged+tracked+added
  check(changes.trim() && !/^Binary files .* differ$/m.test(changes),'差异缺失或包含未审查的二进制文件')
  check(snapshot(cwd,plan).fingerprint===state.fingerprint,'生成差异时文件发生变化')
  const artifact=JSON.stringify({plan,results,red,staged,tracked,added})
  check(artifact.length<=120000,'评审资料过长，请分范围核对')
  return artifact
}

export function delivery(cwd,{plan,results,red,review}) {
  const artifact=packet(cwd,plan,results,red)
  check(review?.stage==='code-review' && review.status==='reviewed' && review.reviews?.[0]?.corrections?.length===0,'独立评审未通过')
  check(review.designHash===plan.designHash && review.artifactHash===digest(artifact),'设计或评审资料已变化')
  return {status:'ready-for-handoff',version:plan.scope.version,base:plan.scope.sha,
    files:plan.scope.files,steps:plan.steps.map(s=>({id:s.id,tasks:s.tasks,acceptance:s.acceptance,change:s.change})),
    results,advisories:review.reviews[0].advisories,commit:null}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const input=JSON.parse(readFileSync(0,'utf8'))
  const {plan,results,red,action='snapshot'}=input
  const cwd=process.cwd()
  if(action==='prepare') process.stdout.write(packet(cwd,plan,results,red))
  else if(action==='deliver') console.log(JSON.stringify(delivery(cwd,input)))
  else {
    check(action==='snapshot','未知检查动作')
    console.log(JSON.stringify(snapshot(cwd,plan)))
  }
}
