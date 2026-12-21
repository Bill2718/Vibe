// Real Vibe API, desktop host proxy, browser workspace and DSH open-session message.
// Only WeKnora and DSH's renderer/session runtime are controlled fixtures.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chromium } from '@playwright/test'
import { client, origin, password } from '../scripts/local-client.mjs'

const admin = client()
const member = client()
const secret = crypto.randomUUID()
const token = crypto.randomUUID()
let queries = [], unavailable = false
const upstream = createServer(async (req, res) => {
  const send = (body,status=200) => res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body))
  let raw = ''
  for await (const part of req) raw += part
  if (req.url === '/api/v1/auth/login') {
    assert.deepEqual(JSON.parse(raw), {email:'qa@example.com',password:secret})
    return send({success:true,token})
  }
  assert.equal(req.headers.authorization,'Bearer '+token)
  if (req.url === '/api/v1/knowledge-bases') return send({success:true,data:[{id:'A',name:'工单知识',tenant_id:11}]})
  if (req.url === '/api/v1/knowledge-bases/A') return send({success:true,data:{id:'A',name:'工单知识',tenant_id:11}})
  if (req.url === '/api/v1/knowledge-bases/A/hybrid-search') {
    if (unavailable) return send({success:false},503)
    const body = JSON.parse(raw)
    queries.push(body.query_text)
    return send({success:true,data:body.query_text === '没有命中' ? [] : [{id:'part',knowledge_id:'doc',knowledge_title:'工单规则',content:'工单下达须确认物料',knowledge_base_id:'A'}]})
  }
  send({success:false},404)
})
upstream.listen(0,'127.0.0.1')
await once(upstream,'listening')

const proxy = createServer((req,res) => {
  if (req.url === '/') {
    return res.writeHead(200,{'content-type':'text/html'}).end(`<iframe id="view" src="/vibe/" style="width:1350px;height:850px"></iframe>
      <script>window.opened=[]; window.addEventListener('message', e => {
        if(e.origin !== location.origin || e.source !== document.querySelector('#view').contentWindow || e.data?.type !== 'vibe-requirement' || !e.ports[0])return;
        window.opened.push(e.data); e.ports[0].postMessage({ok:true})
      })</script>`)
  }
  handler(req,res)
})
let handler
const tools = new Map(), guards = [], effects = []
let browser
try {
  await admin('login',{username:'admin',password})
  const {id:sid}=await admin('systems',{code:'KNOWLEDGEQA',name:'知识问答系统',description:''})
  const {id:otherSid}=await admin('systems',{code:'QAPRIVATE',name:'其他系统',description:''})
  const base='systems/'+sid+'/'
  const mpass=crypto.randomUUID()
  const {id:uid}=await admin('users',{username:'qarunner',name:'测试用户',password:mpass})
  await member('login',{username:'qarunner',password:mpass})
  await admin(base+'manage/member',{uid,roles:['test']})
  const cfg={origin:'http://127.0.0.1:'+upstream.address().port,email:'qa@example.com',password:secret,revision:0,kb:'A'}
  await admin(base+'manage/knowledge-save',cfg)
  const {revision}=await admin(base+'knowledge')
  await member('systems/'+otherSid+'/knowledge/ask',{query:'工单',revision:1},403)

  proxy.listen(0,'127.0.0.1')
  await once(proxy,'listening')
  process.env.VIBE_SERVER_URL=origin
  process.env.VIBE_WEB_PORT=String(proxy.address().port)
  process.env.VIBE_SESSIONS='1'
  process.env.VIBE_ANALYSIS='0'
  const {apply}=await import('../plugin/host.mjs')
  let provider
  await apply({
    effect(fn) { effects.push(fn()) },
    skills: { registerProvider(factory) { provider = factory() } },
    webServer: { register(options) { handler = options.handler } },
    tools: { register(tool) { tools.set(tool.name, tool) }, guard(guard) { guards.push(guard) } },
  })
  assert.deepEqual((await provider.list()).map(item => item.name), [
    'vibe-requirement', 'vibe-design', 'vibe-detailed-design', 'vibe-development', 'vibe-testing',
  ])
  browser=await chromium.launch({channel:'chrome'})
  const page=await browser.newPage({viewport:{width:1400,height:900}})
  page.setDefaultTimeout(12000)
  await page.goto('http://127.0.0.1:'+proxy.address().port)
  const frame=page.frameLocator('#view')
  await frame.getByLabel('账号').fill('qarunner')
  await frame.locator('input[name=password]').fill(mpass)
  await frame.getByRole('button',{name:'登录',exact:true}).click()
  const askButton=frame.getByRole('button',{name:'知识问答',exact:true})
  for (const [info,message] of [
    [{state:'unbound'},'请联系管理员配置企业知识库'],
    [{state:'active',available:false},'企业知识库连接不可用'],
    [{state:'active',available:true,model:false},'该知识库仅限人工查阅'],
  ]) {
    await page.route('**/vibe/api/'+base+'knowledge', route=>route.fulfill({json:info}), {times:1})
    await askButton.click()
    await frame.getByText(message,{exact:false}).waitFor()
    assert.equal(await page.evaluate(()=>window.opened.length),0)
  }
  const policy = await admin(base + 'policies/qa')
  const paused = await admin(base + 'policies/qa', { revision: policy.revision, config: { ...policy.config, allowModel: false } })
  await askButton.click()
  await frame.getByText('本系统已暂停知识问答', { exact: false }).waitFor()
  assert.equal(await page.evaluate(() => window.opened.length), 0)
  await admin(base + 'policies/qa', { revision: paused.revision, config: null })
  await askButton.click()
  await page.waitForFunction(()=>window.opened.length===1)
  const opened=await page.evaluate(()=>window.opened[0])
  assert.equal(opened.action,'open')
  assert.match(opened.prompt,/知识问答系统/)
  assert.match(opened.prompt,/来源/)
  assert.ok(!JSON.stringify(opened).includes(secret))
  const tool=tools.get('vibe_knowledge')
  const session={id:opened.id,header:{cwd:opened.root}}
  const execute=query=>tool.execute({query},{agent:{session}})
  for (const guard of guards) assert.equal(guard({name:'vibe_knowledge',agent:{session}}),undefined)
  assert.ok(guards.some(guard=>guard({name:'shell',agent:{session}})))
  assert.ok(guards.every(guard=>guard({name:'shell',agent:{session:{id:'other',header:{cwd:'/tmp/other'}}}})===undefined))
  const answer=JSON.parse(await execute('工单下达'))
  assert.equal(answer.hits[0].title,'工单规则')
  assert.equal(answer.hits[0].excerpt,'工单下达须确认物料')
  assert.match(await execute('物料检查'),/工单规则/)
  assert.deepEqual(queries.slice(-2),['工单下达','物料检查'])
  assert.deepEqual(JSON.parse(await execute('没有命中')).hits,[])
  unavailable=true
  await assert.rejects(execute('工单下达'),/WeKnora 服务异常/)
  unavailable=false
  await assert.rejects(tool.execute({query:'工单'},{agent:{session:{id:'unbound',header:{cwd:opened.root}}}}),/打开/)
  await admin(base+'manage/member',{uid,roles:[]})
  await assert.rejects(execute('工单下达'),/系统访问权限/)
  await admin(base+'manage/member',{uid,roles:['test']})
  const editor = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await editor.goto(origin + '/vibe/')
  await editor.getByLabel('账号').fill('admin')
  await editor.getByLabel('密码').fill(password)
  await editor.getByRole('button', { name:'登录', exact:true }).click()
  await editor.locator('#system').selectOption(String(sid))
  await editor.getByRole('button', { name:'需求管理', exact:true }).click()
  await editor.getByRole('button', { name:'新建需求', exact:true }).click()
  const form = editor.locator('dialog[open]')
  await form.locator('[name=title]').fill('工单物料检查')
  const search = form.getByLabel('知识关键词')
  await search.fill('工单下达')
  await form.getByRole('button', { name:'检索知识库' }).click()
  const hit = form.locator('.kb-hit').first()
  await hit.waitFor()
  await form.getByRole('button', { name:'提交需求' }).click()
  const error = form.locator('footer .error')
  await error.getByText(/逐条核对/).waitFor()
  await hit.locator('select').selectOption({ label:'验收标准' })
  assert.match(await error.innerText(), /逐条核对/)
  await hit.locator('input').fill('下达前逐项核对物料')
  assert.equal(await error.innerText(), '')
  assert.match(await form.locator('#req-knowledge summary').first().innerText(), /已填写 1\/1/)
  await hit.locator('input').fill(' ')
  assert.match(await form.locator('#req-knowledge summary').first().innerText(), /已填写 0\/1/)
  await search.fill('材料')
  assert.equal(await form.locator('.kb-hit').count(), 0)
  assert.match(await form.locator('#req-knowledge summary').first().innerText(), /待检索/)
  await editor.close()
  console.log('PASS reference progress, incomplete review stays blocked, stale message clears on completion and query reset')
  await admin(base+'manage/knowledge-unbind',{revision})
  await assert.rejects(execute('工单下达'),/配置企业知识库/)
  console.log('PASS browser knowledge QA native bridge, real API, same session follow-up, source, empty, error, guard isolation, revoke and unbind')
} finally {
  await browser?.close()
  for(const cleanup of effects.reverse())cleanup?.()
  proxy.close()
  upstream.close()
}
