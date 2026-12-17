// Real desktop proxy, browser, API and database. Only the DSH host registration is simulated.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { client, home, origin, password } from '../scripts/local-client.mjs'
import sample from './fixtures/ua-procurement.json' with { type: 'json' }

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', {code:'LOCALUI',name:'桌面本地同步',description:''})
const path = 'systems/' + sid + '/graph'
const profile = join(home,'profiles','desktop')
const directory = join(home,'采购 图谱','.ua')
await mkdir(profile,{recursive:true})
await mkdir(directory,{recursive:true})
const project = {gitCommitHash:'b'.repeat(40)}
await writeFile(join(directory,'knowledge-graph.json'),JSON.stringify({project,nodes:[{id:'file:private'}],edges:[]}))
await writeFile(join(directory,'domain-graph.json'),JSON.stringify({project,...sample}))
process.chdir(profile)
delete process.env.VIBE_HOME
process.env.DSH_HOME = home
process.env.VIBE_SERVER_URL = origin
process.env.VIBE_ANALYSIS = process.env.VIBE_SESSIONS = '0'
const {apply} = await import('../plugin/host.mjs')
const host = createServer()
const cleanups = []
await apply({effect(fn){cleanups.push(fn())},webServer:{register({handler}){host.on('request',handler)}}})
host.listen(0,'127.0.0.1')
await once(host,'listening')
const url = 'http://127.0.0.1:' + host.address().port
const browser = await chromium.launch({channel:'chrome'})
const page = await browser.newPage()
page.setDefaultTimeout(12000)
try {
  await page.context().addCookies([{name:'dsh-session',value:'desktop-test',url}])
  await page.goto(url+'/vibe/')
  const click = name => page.getByRole('button',{name,exact:true}).click()
  await page.getByLabel('账号').fill('admin')
  await page.getByLabel('密码').fill(password)
  await click('登录')
  await page.locator('#system').selectOption(String(sid))
  await click('系统管理')
  await click('系统知识库')
  await click('创建知识库')
  await page.locator('dialog select[name=ownerId]').selectOption('1')
  await click('保存')
  await click('同步本地知识库')
  await page.getByLabel('本地目录').fill(directory)
  await click('保存并检查更新')
  await page.getByText('可用 · V1',{exact:true}).waitFor()
  await page.getByText('已更新 2 个图谱文件 · 已发布 V1',{exact:true}).waitFor()
  await click('检查更新')
  await page.getByText('本地知识库暂无更新',{exact:true}).waitFor()
  assert.equal((await admin(path)).version,1)
  sample.nodes[0].summary = '调整采购申请撤回权限'
  await writeFile(join(directory,'domain-graph.json'),JSON.stringify({project,...sample}))
  await click('检查更新')
  await page.getByText('已更新 1 个图谱文件 · 已发布 V2',{exact:true}).waitFor()
  await click('修改本地目录')
  assert.equal(await page.getByLabel('本地目录').inputValue(),directory)
  assert.equal((await admin(path)).version,2)
  console.log('PASS desktop proxy + browser + API: create without Git, check/save, publish, manual deduplication and read binding')
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(-1100))
  throw error
} finally {
  await browser.close()
  host.close()
  for (const cleanup of cleanups.reverse()) cleanup?.()
}
