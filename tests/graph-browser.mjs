import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from '@playwright/test'
import { client, password, origin } from '../scripts/local-client.mjs'
import graph from './fixtures/ua-procurement.json' with { type: 'json' }

const admin = client()
await admin('login', { username: 'admin', password })
const { id: sid } = await admin('systems', { code: 'GRAPHWEB', name: '采购图谱验收', description: '' })
const root = 'systems/' + sid + '/'
const pass = randomUUID()
const { id: uid } = await admin('users', { username:'reqweb', name:'需求用户', password:pass })
await admin(root + 'manage/member', { uid, roles:['req'] })
const browser = await chromium.launch({channel:'chrome'})
try {
  async function open(username, password, prepare = async () => {}) {
    const page=await browser.newPage({viewport:{width:1360,height:860}})
    page.setDefaultTimeout(6000)
    await prepare(page)
    await page.goto(origin+'/vibe/')
    await page.getByLabel('账号').fill(username)
    await page.getByLabel('密码').fill(password)
    const click=(name)=>page.getByRole('button',{name,exact:true}).click()
    await click('登录')
    await page.locator('#system').selectOption(String(sid))
    await click('系统管理')
    await click('系统知识库')
    return {page,click}
  }
  const owner=await open('admin',password)
  await owner.click('创建知识库')
  await owner.page.getByRole('dialog',{name:'在桌面插件中继续'}).waitFor()
  assert.equal((await admin(root+'graph')).ownerId,null)
  await owner.click('知道了')
  await admin(root+'graph',{ownerId:1})
  await owner.click('刷新状态')
  await owner.page.getByText('待初始化',{exact:true}).waitFor()
  const binding = randomUUID()
  const modeRevision = (await admin(root + 'graph')).modeRevision
  await admin(root + 'graph/mode', { mode:'local', binding, modeRevision })
  const {job}=await admin('graph-agent/claim',{sid,binding})
  const data={sid,lease:job.lease,binding}
  const target='graph-agent/jobs/'+job.id+'/'
  await admin(target+'upload',{...data,graph,sha:'c'.repeat(40),digest:'a'.repeat(64)+':'+ 'b'.repeat(64)})
  await admin(target+'complete',{...data,unchanged:false})
  const {page,click}=await open('reqweb',pass)
  await page.getByText('可用 · V1',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'代码仓库'}).count(),1)
  assert.equal(await page.getByRole('button',{name:'移交管理员'}).count(),0)
  await click('AI 新建需求')
  await page.getByRole('dialog',{name:'在桌面插件中继续'}).waitFor()
  await click('知道了')
  await click('检查更新')
  await page.waitForFunction(()=>!document.querySelector('[data-graph-action=update]')?.disabled)
  await click('更新记录')
  await page.locator('.graph-history').getByText(/手动更新/).waitFor()
  assert.equal((await admin(root+'graph')).job.status,'queued')
  assert.equal((await admin('graph-agent/claim',{sid,binding})).job.trigger,'update')
  console.log('PASS browser desktop guidance, business member queues update, owner claims with login only')
  const directory = 'C:\\代码目录\\项目 A\\.ua'
  let savedDirectory = false, manualChecks = 0
  const localOwner = await open('admin', password, async (page) => {
    await page.route('**/api/me', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, headers: { ...response.headers(), 'x-vibe-desktop-session': 'ready' } })
    })
    await page.route('**/api/' + root + 'graph', (route) => route.fulfill({ json: {
      enabled: true, ownerId: 1, ownerName: '管理员', online: true, hasRepo: false,
      mode: 'local', modeRevision: savedDirectory ? 1 : 0, directoryBound: savedDirectory,
      versionMode: savedDirectory ? 'local' : null,
      version: savedDirectory ? 1 : null, versions: savedDirectory ? [1] : [], job: savedDirectory ? {
        status: 'succeeded', trigger: 'update', stage: '本地知识库暂无更新',
      } : null,
    } }))
    await page.route('**/api/' + root + 'local/graph-directory', (route) => {
      const request = route.request().postDataJSON()
      if (request.action === 'read') return route.fulfill({json:{directory:null,bound:false}})
      assert.equal(request.modeRevision, 0)
      assert.equal(request.directory, directory)
      assert.equal(request.action, 'save')
      savedDirectory = true
      return route.fulfill({ json: { directory, domains: 3, flows: 5, bound: true } })
    })
    await page.route('**/api/' + root + 'graph/update', (route) => {
      manualChecks++
      return route.fulfill({ json: { ok: true } })
    })
  })
  await localOwner.click('配置本地目录')
  await localOwner.page.getByLabel('本地目录').fill(directory)
  await localOwner.click('保存并检查更新')
  await localOwner.page.getByText('本地知识库暂无更新').waitFor()
  for (const name of ['下载代码并初始化', '切换为下载代码建库', '确认建库模型', '全量重建'])
    assert.equal(await localOwner.page.getByRole('button', {name, exact:true}).count(), 0)
  assert.equal(await localOwner.page.getByText(/每天 08:30/).count(), 0)
  assert.equal(await localOwner.page.locator('.shared-progress').count(), 0)
  await localOwner.click('检查更新')
  await localOwner.page.waitForFunction(() => !document.querySelector('[data-graph-action=update]')?.disabled)
  assert.equal(manualChecks, 1)
  console.log('PASS browser local directory without Git, no-change status and manual check')
} finally {
  await browser.close()
}
