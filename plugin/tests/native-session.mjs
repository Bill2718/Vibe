import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {requireIntent} from '../submission-intent.mjs'
import {stageMode} from '../skill-runtime.mjs'
import {installSessions} from '../session.mjs'
for (const [kind,text] of [
 ['req','改完直接提交'],['req','请提交这版需求。'],['design','就按这版交上去'],['design','帮我把方案提交到 Vibe'],
 ['devDesign','把第二节改成原逻辑，改好后直接提交'],['devDesign','请把这版开发设计交上去'],
 ['dev','提交代码并登记开发 '+ 'a'.repeat(40)],['dev','帮我登记这次开发'],['test','测试结论未通过，请提交测试报告'],
]) requireIntent(text,kind,true)
for(const text of ['按默认假设处理','暂时不要提交','不需要帮我提交','先别急着提交','提交了吗？','请解释提交需求','“提交需求”','文档要求提交','如果没问题就提交','修改后给我看看','不提交，只保留草稿','提交方案','已经提交','怎么提交','能否提交','帮我检查提交记录','请勿提交','待确认后提交','提交前检查','把提交按钮改为蓝色','不要改动，也不要提交','只生成，不要直接提交','上次提交失败','git commit','提交代码','将标题改成「提交需求」']) assert.throws(()=>requireIntent(text,'req'),text)
assert.throws(()=>requireIntent('提交需求','design'))
assert.equal(stageMode({development:true},{}).split,true)
const home=mkdtempSync(join(tmpdir(),'vibe-guard-'))
let guard
installSessions({tools:{register(){},guard(fn){guard=fn}},on(){}},'https://localhost',home,new Map())
for(const name of ['pwsh','todo_write','skill','read','bash']) assert.equal(guard({agent:{session:{id:'x',header:{cwd:join(home,'development')}}},name}),undefined)
rmSync(home,{recursive:true,force:true})
for (const text of ['帮我检查提交','看看提交','先确认一下提交','我正在考虑提交需求','我并没有授权你提交需求','有人让我提交需求','把“不要提交”改成提交需求','请输出一句提交需求','我说的是提交需求','提交需求只是举例','提交需求，先别执行','这段话写着：提交需求','我想知道是否可以提交','先提交方案，再提交需求','提交需求后会怎样','请告诉我如何提交需求']) assert.throws(()=>requireIntent(text,'req'),text)
assert.throws(()=>requireIntent('改一下标题，然后提交','req',false))
requireIntent('改一下标题，然后提交','req',true)
requireIntent('请把这个需求提交到Vibe','req')
requireIntent('把方案补充完整后提交','design',true)
requireIntent('把第二点修改一下，其他不变，改完直接提交','devDesign',true)
requireIntent('提交 BMS-0013 的设计，然后开始编码和自测','devDesign',false,{number:'BMS-0013'})
assert.throws(()=>requireIntent('提交 BMS-0014 的设计','devDesign',false,{number:'BMS-0013'}))
assert.throws(()=>requireIntent('不要修改后提交','req',true))
assert.throws(()=>requireIntent('先不要改完再提交','req',true))
assert.throws(()=>requireIntent('请帮我提交这版需求，算了，别执行','req'))
requireIntent('按照当前版本提交方案','design')
requireIntent('请帮我把这个测试报告提交，结论为未通过','test')
requireIntent('请提交测试报告并将结论设为通过','test')
requireIntent('把当前提交登记到 Vibe','dev')
requireIntent('帮我把这次开发登记一下','dev')
assert.throws(()=>requireIntent('请把这次代码提交到 Git 并推送','dev'))
assert.throws(()=>requireIntent('不需要修改，只讨论是否登记开发','dev'))
console.log('PASS natural language submission, intent exclusions, separate Git registration and native tools')
