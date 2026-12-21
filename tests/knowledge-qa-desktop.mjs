// Opt-in desktop integration with synthetic data and the local DSH model.
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { client, password, home } from '../scripts/local-client.mjs'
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
    return send({success:true,data:body.query_text === '没有命中' ? [] : [{id:'part',knowledge_id:'doc',knowledge_title:'工单规则',content:'工单下达须确认物料，并核对派工码 GK-7285',knowledge_base_id:'A'}]})
  }
  send({success:false},404)
})
upstream.listen(0,'127.0.0.1')
await once(upstream,'listening')

const env = { ...process.env }
for (const key of [

  'VIBE_HOME',
  'VIBE_SESSIONS',
  'VIBE_ANALYSIS',
  'VIBE_PORT',
  'VIBE_WEB_PORT',
])
  delete env[key]

let app, page
const turn = async (n) => {
  await expect(page.locator('body')).toContainText(new RegExp(n + '\\s*轮\\s*\\d+\\s*步'), { timeout: 90000 })
  // A turn counter advances on admission, before the streamed preview has finished.
  await expect
    .poll(
      async () => {
        const text = await page.locator('body').innerText()
        return text.match(/用量\s*[0-9.]+[KM]?\s*tok/g)?.length ?? 0
      },
      { timeout: 90000 },
    )
    .toBeGreaterThanOrEqual(n)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 15000 })
}
async function say(text, n) {
  const box = page.locator('[data-composer-input=true]').last()
  await box.fill(text)
  await box.press('Enter')
  await turn(n)
}

try {
  const admin=client()
  await admin('login',{username:'admin',password})
  const {id:sid}=await admin('systems',{code:'QADESK',name:'桌面问答演练',description:''})
  const base='systems/'+sid+'/'
  await admin(base+'manage/knowledge-save',{origin:'http://127.0.0.1:'+upstream.address().port,email:'qa@example.com',password:secret,revision:0,kb:'A'})
  app = await _electron.launch({timeout:90000, executablePath: process.env.VIBE_DESKTOP,
    args: ['--user-data-dir=' + home + '/electron'], env})
  page=await app.firstWindow({ timeout: 90000 })
  page.setDefaultTimeout(16000)
  const frame=page.frameLocator('#vibe-surface')
  await page.getByText('Vibe 工作台',{exact:true}).first().click({timeout:90000})
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button',{name:'登录',exact:true}).click()
  await frame.getByRole('button',{name:'知识问答',exact:true}).click()
  await page.locator('#vibe-surface').waitFor({state:'detached'})
  await turn(1)
  const before=queries.length
  await say('请查询工单下达需要核对的派工码，并注明文档名称。',2)
  assert.ok(queries.length>before)
  await expect(page.locator('body')).toContainText('GK-7285')
  await expect(page.locator('body')).toContainText('工单规则')
  const after=queries.length
  await say('再查一下还有什么要确认的？',3)
  assert.ok(queries.length>after)
  assert.equal((await admin(base+'records')).length,0)
  console.log('PASS real DSH native QA, model invoked retrieval on both turns, document and unique code displayed, no records')
} finally {
  if (app) {
    const timeout=setTimeout(()=>app.process().kill('SIGKILL'),12000)
    try {await app.close()} finally {clearTimeout(timeout)}
  }
  upstream.close()
}
