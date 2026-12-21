// Real DSH and Vibe with synthetic WeKnora HTTP data. Run via scripts/test-dual-knowledge.sh.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import express from 'express'
import { chromium, expect } from '@playwright/test'

import { client, password, home, origin } from '../scripts/local-client.mjs'
const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  await new Promise((r) => s.close(r))
  return p
}
const dshPort = await freePort()
const live = process.env.VIBE_DUAL_LIVE === '1'
const plugin = resolve(process.env.VIBE_WEKNORA_PLUGIN || '../WeknoraCliPlus')
const admin = client()
await admin('login',{username:'admin',password})
const {id} = await admin('systems',{code:'MES',name:'派工系统',description:''})
const root = 'systems/'+id+'/'
await admin(root+'manage/knowledge',{name:'工单知识',revision:0})
const app = express()
const calls = []
const key = randomUUID()
app.use(express.json())
app.use((req,res,next)=>{
  if(req.get('X-API-Key')!==key) return res.sendStatus(403)
  calls.push([req.path,req.body])
  next()
})
app.get('/api/v1/knowledge-bases',(_,res)=>res.json({success:true,data:[{name:'无关库',id:'other'}]}))
app.get('/api/v1/shared-knowledge-bases',(_,res)=>res.json({success:true,data:[{knowledge_base:{id:'shared-mes',name:'工单知识'}}]}))
app.post('/api/v1/knowledge-search',(req,res)=>res.json({success:true,data:[{knowledge_id:'dispatch-doc',knowledge_title:'工单制度',knowledge_base_id:'shared-mes',content:'派工码 GK-7285',id:'chunk1'}]}))
app.get('/api/v1/knowledge/search',(_,res)=>res.json({success:true,data:[]}))
app.get('/api/v1/knowledge/dispatch-doc',(_,res)=>res.json({success:true,data:{title:'工单制度'}}))
app.get('/api/v1/chunks/dispatch-doc',(_,res)=>res.json({success:true,data:[{content:'放行前整单复核',chunk_index:0}]}))
const server = app.listen(0,'127.0.0.1')
await once(server,'listening')
const env = {...process.env, DSH_HOME:join(home,'dsh'), VIBE_SERVER_URL:origin, VIBE_WEB_PORT:String(dshPort),
  VIBE_SESSIONS:'1', VIBE_ANALYSIS:'0', VIBE_BUTTON_LOG:join(home,'model.log'),
  WEKNORA_API_KEY:key, WEKNORA_BASE_URL:'http://127.0.0.1:'+server.address().port,
  WEKNORA_KNOWLEDGE_BASE_IDS:'',npm_config_offline:'true'}
for(const k of ['DEEPSEEK_API_KEY','ANTHROPIC_API_KEY','OPENAI_API_KEY']) delete env[k]
let child,
  browser,
  p,
  log = ''
try {
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', 'link:' + resolve(process.env.VIBE_DUAL_PLUGIN || 'plugin')], {
    env,
    stdio: 'pipe',
  })
  execFileSync('dsh',['plugin','--profile','web','add',plugin.endsWith('.tgz')?plugin:'link:'+plugin],{env,stdio:'pipe'})
  const profile = join(env.DSH_HOME, 'profiles/web')
  mkdirSync(profile, { recursive: true })
  copyFileSync(resolve('tests/dual-model.mjs'), join(profile, 'model.mjs'))
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    `- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-pi-ai
  disabled: true
- id: agent-default-model
  config:
    provider: vibe-button-test
    model: context-check
- insert:
    - id: method-adapter
      name: './model.mjs'
`,
  )
  if (live) {
    assert.ok(process.env.DEEPSEEK_API_KEY)
    env.DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY
    writeFileSync(join(profile,'cordis.patch.yml'),'[]')
  }
  child = spawn('dsh', ['--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', String(dshPort)], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  child.stdout.on('data', (b) => (log += b))
  child.stderr.on('data', (b) => (log += b))
  const url = 'http://127.0.0.1:' + dshPort
  await expect.poll(() => log.includes(url + '/?token='), { timeout: 30000 }).toBe(true)
  browser = await chromium.launch({ channel: 'chrome' })
  p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  p.setDefaultTimeout(30000)
  const launch = log.split(/\s+/).find((x) => x.startsWith(url + '/?token='))
  if (launch) assert.ok((await p.request.get(launch)).ok())
  await p.goto(url + '/?vibe=1')
  for (const name of ['继续', '稍后配置']) {
    const btn = p.getByRole('button', { name, exact: true })
    await p.addLocatorHandler(btn, () => btn.click())
  }
  const frame = p.frameLocator('#vibe-surface')
  await frame.getByLabel('账号').fill('admin')
  await frame.locator('input[name=password]').fill(password)
  await frame.getByRole('button',{name:'登录',exact:true}).click()
  for (const entry of ['知识问答','AI 新建需求']) {
    if (calls.length) await p.goto(url+'/?vibe=1')
    const before = calls.length
    await frame.getByRole('button',{name:entry,exact:true}).click()
    if (live) {
      const box = p.locator('[data-composer-input=true]').last()
      await expect(p.locator('body')).toContainText(/用量\s*[0-9.]+[KM]?\s*tok/,{timeout:90000})
      await box.waitFor()
      await expect(p.getByRole('button',{name:'停止生成'})).toHaveCount(0,{timeout:90000})
      await box.fill('请查询当前系统指定知识库的派工码，务必使用原文阅读工具查看命中文档全文，回答派工码和放行前必须做的事情，注明来源，暂不创建草稿。')
      await box.press('Enter')
    }
    await expect.poll(()=>calls.slice(before).some(([path])=>path.endsWith('/chunks/dispatch-doc')),{timeout:live?110000:25000}).toBe(true)
    for(const text of live?['GK-7285','整单复核']:['DUAL_PASS'])
      await expect(p.locator('body')).toContainText(text,{timeout:60000})
    assert.ok(calls.slice(before).some(([path])=>path.endsWith('/shared-knowledge-bases')))
    const queries=calls.slice(before).filter(([path])=>path.endsWith('/knowledge-search'))
    assert.ok(queries.length)
    for (const [,body] of queries) assert.deepEqual(body.knowledge_base_ids,['shared-mes'])
    console.log('PASS',entry,'shared-mes → dispatch-doc → GK-7285 + 整单复核')
  }
  assert.equal((await admin(root+'records')).length,0)
  if (!live) {
    const box=p.locator('[data-composer-input=true]').last()
    for (const [input,output] of [['起草派工需求','DRAFT_PASS'],['提交需求','SUBMIT_PASS']]) {
      await box.fill(input)
      await box.press('Enter')
      await expect(p.locator('body')).toContainText(output,{timeout:15000})
    }
    const [record]=await admin(root+'records')
    const detail=await admin(root+'board/records/'+record.id)
    assert.equal(detail.knowledge.citations[0].document,'dispatch-doc')
    console.log('PASS DSH draft, separate confirmation, saved citation and API readback')
  }
} catch (error) {
  console.error(log.split('\n').filter(line=>/error|warn|weknora/i.test(line)&&!line.includes('token=')).slice(-8))
  console.error(calls.map(([path])=>path))
  try {console.error(readFileSync(env.VIBE_BUTTON_LOG,'utf8').slice(-1800))} catch {}
  throw error
} finally {
  await browser?.close()
  if (child && child.exitCode === null) { child.kill(); await once(child,'exit') }
  server.close()
}
