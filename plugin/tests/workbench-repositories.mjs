import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { chromium } from 'playwright'
import { validateTestingDraft } from '../testing-session.mjs'
import { transformSync } from 'esbuild'

const web = new URL('../../web/', import.meta.url)
const host = process.env.VIBE_TEST_PLUGIN
  ? pathToFileURL(resolve(process.env.VIBE_TEST_PLUGIN, 'host.mjs'))
  : new URL('../host.mjs', import.meta.url)
const source = readFileSync(new URL('documents.js',web),'utf8').replaceAll('\r\n','\n')
const crlf = source.replaceAll('\n','\r\n')
const variants = [
  ['Windows CRLF',crlf],
  ['LF',source],
  ['CRLF + tabs + gzip',crlf.replaceAll('  ','\t'),'gzip'],
  ['minified + Brotli',transformSync(source,{minify:true,format:'esm'}).code,'br'],
]
let variant
const upstream = createServer((req,res) => {
  const file = req.url.slice(6)
  if (!file) return res.writeHead(200,{'content-type':'text/html'}).end('<dialog></dialog><button>AI</button>')
  if (!/^(?:editor-chunks\/)?[\w.-]+\.js$/.test(file)) return res.writeHead(404).end()
  res.setHeader('content-type','text/javascript')
  if (file !== 'documents.js') return res.end(readFileSync(new URL(file,web)))
  const [,body,encoding] = variant
  if (encoding) res.setHeader('content-encoding',encoding)
  res.end(encoding === 'gzip' ? gzipSync(body) : encoding === 'br' ? brotliCompressSync(body) : body)
})
const listen = server => new Promise(resolve => server.listen(0,'127.0.0.1',
  () => resolve('http://127.0.0.1:'+server.address().port)))
const cwd = process.cwd()
const home = mkdtempSync(join(tmpdir(),'vibe-desktop-'))
let proxy, browser
try {
  const profile = join(home,'profiles','desktop')
  mkdirSync(profile,{recursive:true})
  delete process.env.VIBE_HOME
  Object.assign(process.env,{DSH_HOME:home,VIBE_ANALYSIS:'0',VIBE_SESSIONS:'1',VIBE_SERVER_URL:await listen(upstream)})
  process.chdir(profile)
  const {apply} = await import(host.href)
  await apply({tools:{guard(){},register(){}},skills:{registerProvider(){}},effect:fn=>fn(),
    webServer:{register:({handler})=>{proxy=createServer(handler)}}})
  process.chdir(cwd)
  const address = await listen(proxy)+'/vibe/'
  browser = await chromium.launch()
  for (variant of variants) {
    const page = await browser.newPage()
    const tasks = []
    await page.route('**/vibe/api/*-session',route=>{
      tasks.push([new URL(route.request().url()).pathname,route.request().postDataJSON()])
      return route.fulfill({json:{id:'s',root:'/test',prompt:'ok'}})
    })
    await page.goto(address)
    await page.evaluate(async()=>{
      const {docActions,board,unpackBoard} = await import('./documents.js')
      if (!board || !unpackBoard) throw Error('Missing workbench export')
      const {state} = await import('./ui.js')
      Object.assign(state,{nativeSessions:true,nativeDevelopment:true,localPaths:true,analysisEnabled:true,
        system:{id:3,repos:[{bindingId:9},{bindingId:5}]}})
      window.addEventListener('message',event=>event.ports[0]?.postMessage({}))
      window.dialogs = 0
      const show = HTMLDialogElement.prototype.showModal
      HTMLDialogElement.prototype.showModal = function(){ window.dialogs++; return show.call(this) }
      const button = document.querySelector('button')
      window.configure = (name,id,change) => {
        Object.assign(state,change)
        button.onclick = () => { window.done = docActions[name](id,button).catch(e=>e.message) }
      }
    })
    const click = async (name,id,change={}) => {
      await page.evaluate(args=>window.configure(...args),[name,id,change])
      await page.locator('body > button').click()
      const result = await page.evaluate(()=>window.done)
      assert.equal(await page.evaluate(()=>window.dialogs),0,variant[0])
      assert.equal(await page.locator('dialog[open]').count(),0)
      return result
    }
    await page.evaluate(() => {
      const panel = document.createElement('section')
      panel.innerHTML = '<article class="repo-item"><span class="repo-primary">主仓库</span></article><div class="block"><div class="line"><span>主仓库分支</span></div></div><button data-action="makePrimary">设为主仓库</button>'
      const brief = document.createElement('textarea')
      brief.readOnly = true
      brief.className = 'vibe-brief'
      brief.setAttribute('aria-label','开发依据')
      brief.value = '准备开发设计\nMES\n联合核对各授权仓库的分支、提交和跨仓调用，标明未覆盖范围。\n用户原文'
      panel.append(brief)
      document.body.append(panel)
    })
    assert.match(await page.locator('.vibe-brief').inputValue(), /按任务选择.*最小改动。\n用户原文$/)
    assert.equal(await page.locator('.repo-primary,.block .line').count(),0)
    assert.equal(await page.locator('[data-action=makePrimary]').textContent(),'移到列表首位')
    for (const [name,id,path] of [['aiDesign','2:7','design'],['aiDev','2:7','development'],['aiDev','2:7:code','development']]) {
      assert.equal(await click(name,id),undefined)
      assert.equal(tasks.length,1)
      const [endpoint,task] = tasks.pop()
      assert.equal(endpoint,'/vibe/api/'+path+'-session')
      assert.deepEqual(task.useRepositories,[9,5])
      assert.equal(task.withoutGit,process.env.VIBE_NATIVE_LEGACY !== '1' && id.endsWith(':code'))
      assert.equal(!!task.coding,id.endsWith(':code'))
    }
    assert.equal(await click('aiDesign','2:7',{system:{id:4,repo:{bindingId:8}}}),undefined)
    assert.deepEqual(tasks.pop()[1].useRepositories,[8])
    assert.match(await click('aiDev','2:7',{localPaths:false}),/请升级/)
    assert.match(await click('aiDev','2:7',{localPaths:true,system:{id:3,repos:[]}}),/请检查系统仓库/)
    assert.equal(tasks.length,0)
    assert.equal(await click('aiDesign','2:7'),undefined)
    assert.equal(tasks.pop()[1].useRepositories,undefined)
    console.log('PASS',variant[0], 'three single-click launches, zero dialogs, repository guards')
    await page.evaluate(async () => {
      const {state} = await import('./ui.js')
      const {docActions, board} = await import('./documents.js')
      document.body.insertAdjacentHTML('beforeend','<div id="metrics"></div><div id="workspace"></div>')
      const row = (id,kind,version) => ({id,num:2,kind,version,created:Date.now(),author:'QA',content:{title:'订单查询'}})
      Object.assign(state,{page:'test',user:{id:6},analysisEnabled:false,stageSessions:true,
        system:{id:3,code:'MES',roles:['test'],knowledgeRevision:4},
        records:[row(9,'dev',2),row(8,'dev',1),row(7,'req',1)]})
      document.addEventListener('click',e=>{
        const btn = e.target.closest('[data-action=aiTest]')
        if (btn) window.done = docActions.aiTest(btn.dataset.id,btn)
      })
      board()
    })
    const ai = page.locator('#grid [data-action=aiTest]')
    assert.equal(await ai.textContent({timeout:2000}),'AI 测试')
    assert.equal(await page.locator('#grid [data-action=edit]').textContent(),'手工登记')
    await ai.click()
    await page.evaluate(()=>window.done)
    assert.deepEqual(tasks.pop(),['/vibe/api/testing-session',{sid:3,num:2,record:9,knowledgeRevision:4}])
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('vibe-test-session:6:3:9')),'s')
    // The original report editor only mounts for a Git-backed development record.
    const sha = 'a'.repeat(40)
    const draft = validateTestingDraft({record:9,sha},{action:'report',environment:'QA',issues:'无',
      cases:[['订单查询','输入编号','匹配订单','匹配订单','通过','日志 1']]})
    assert.equal(draft.sha,sha)
    await page.route('**/vibe/api/testing-session/report',route=>{
      assert.deepEqual(route.request().postDataJSON(),{sid:3,record:9,id:'s'})
      return route.fulfill({json:{report:{draft}}})
    })
    await page.evaluate(async sha=>{
      const {mountTesting} = await import('./testing.js')
      const form = document.createElement('form')
      form.innerHTML = '<select name="parent"><option>9</option></select><div id="source"></div>'
      document.body.append(form)
      const blank = [{id:'a',type:'table',content:{rows:[{}]}},{id:'b',type:'paragraph'},{id:'c',type:'paragraph'}]
      form.editor = {read:()=>({blocks:blank}),applyUpdates:updates=>{window.updates=updates}}
      mountTesting(form,{item:{id:9,num:2,content:{git:{sha}}},blank,basis:'需求',reports:[]})
    },sha)
    assert.equal(await page.locator('.testing-assistant').evaluate(el=>el.open),true)
    await page.locator('.native-report').click()
    await page.locator('.adopt').click({timeout:2000})
    assert.equal(await page.evaluate(()=>window.updates[1].content[0].text),'QA')
    await page.locator('#tools [data-action=aiTest]').click()
    assert.equal(await page.locator('dialog select').inputValue(),'9')
    await page.locator('dialog [type=submit]').click()
    await page.locator('dialog').waitFor({state:'hidden',timeout:2000})
    assert.equal(tasks.pop()[1].record,9)
    await page.locator('#query').fill('订单')
    assert.equal(await ai.count(),1)
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
      '<div class="headline"><button data-action="handoff" data-id="test:2:8">开始测试</button></div>'))
    await page.locator('.headline [data-action=aiTest]').click()
    await page.evaluate(()=>window.done)
    assert.equal(tasks.pop()[1].record,8)
    await page.evaluate(async()=>{
      const {state} = await import('./ui.js')
      state.system.roles=[]
      const {board} = await import('./documents.js')
      board()
    })
    assert.equal(await page.locator('#workspace [data-action=aiTest]').count(),0)
    console.log('PASS',variant[0],'AI testing, header, latest and historical records, no repository, report key and permissions')
    await page.close()
  }
} finally {
  process.chdir(cwd)
  await browser?.close()
  proxy?.close()
  upstream.close()
  rmSync(home,{recursive:true,force:true})
}
