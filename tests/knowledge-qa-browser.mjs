// Real Vibe API, desktop host proxy, browser workspace and DSH open-session message.
// Only WeKnora and DSH's renderer/session runtime are controlled fixtures.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chromium } from '@playwright/test'
import { client, origin, password } from '../scripts/local-client.mjs'

const admin = client()
const member = client()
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
  await admin(base+'manage/knowledge',{name:'工单知识',revision:0})
  const {revision}=await admin(base+'knowledge')
  await member('systems/'+otherSid+'/knowledge',undefined,403)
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
  assert.match(opened.prompt,/工单知识/)
  const session={id:opened.id,header:{cwd:opened.root}}
  assert.ok(guards.some(guard=>guard({name:'shell',agent:{session}})))
  assert.ok(guards.every(guard=>guard({name:'shell',agent:{session:{id:'other',header:{cwd:'/tmp/other'}}}})===undefined))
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
  assert.equal(await form.getByRole('button',{name:'检索知识库'}).count(),0)
  await editor.close()
  await admin(base+'manage/knowledge',{name:'',revision})
  console.log('PASS browser knowledge QA native bridge with configured name and manual editor independent of retrieval')
} finally {
  await browser?.close()
  for(const cleanup of effects.reverse())cleanup?.()
  proxy.close()
}
