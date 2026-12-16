import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { chromium } from '@playwright/test'
import { client, origin, home, password } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const code = 'Q' + randomUUID().slice(0, 8).toUpperCase()
const sys = await api('systems', { code, name: '查询性能验收', description: '隔离测试系统' })
const path = 'systems/' + sys.id + '/'
await api(path + 'manage/member', { uid: 1, roles: ['admin', 'req', 'design', 'dev', 'test'] })

const db = new pg.Client({ host: home + '/socket', port: 56710, user: 'vibe', database: 'vibe' })
await db.connect()
try {
  await db.query(
    `INSERT INTO requirements(sid,num,proposer,maintainer,created)
    SELECT $1,n,1,1,now() FROM generate_series(1,1000) n`,
    [sys.id],
  )
  await db.query(
    `INSERT INTO records(sid,num,kind,version,uid,content)
    SELECT $1,n,'req',v,1,jsonb_build_object('title','设备工单 '||n,'detail',repeat('记录',512))
    FROM generate_series(1,1000) n CROSS JOIN generate_series(1,3) v ORDER BY n,v`,
    [sys.id],
  )
  await db.query(
    `INSERT INTO stage_times(sid,num,kind,ps,pe,initial_start,initial_end,planned_on)
    SELECT $1,n,k,current_date+j,current_date+j+4,current_date+j,current_date+j+4,current_date
    FROM generate_series(1,1000) n CROSS JOIN (VALUES ('req',0),('design',6),('dev',12),('test',18)) v(k,j)`,
    [sys.id],
  )
} finally {
  await db.end()
}
const summary = await api(path + 'board/records')
assert.equal(summary.records.length, 1000)
assert.ok(!JSON.stringify(summary).includes('记录记录'))
const bytes = Buffer.byteLength(JSON.stringify(summary))
assert.ok(bytes <= 300000, 'summary size ' + bytes)
const second = await api(path + 'board/records?before=998&limit=3')
assert.deepEqual(
  second.records.map((r) => r[1]),
  [997, 996, 995],
)
const history = await api(path + 'board/requirements/1000')
assert.deepEqual(
  history.records.map((r) => r.version),
  [3, 2, 1],
)
const detail = await api(path + 'board/records/' + history.records[2].id)
assert.match(detail.content.detail, /记录记录/)
const other = await api('systems', { code: code + 'B', name: '查询隔离', description: '隔离测试系统' })
await api('systems/' + other.id + '/board/records/' + detail.id, undefined, 404)

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  p.setDefaultTimeout(7000)
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  p.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) errors.push(msg.text())
  })
  await p.goto(origin + '/vibe/')
  await p
    .getByLabel('账号')
    .fill('admin')
    .catch(async (err) => {
      console.error(errors, await p.locator('body').innerText())
      throw err
    })
  await p.getByLabel('密码').fill(password)
  await p.getByRole('button', { name: '登录', exact: true }).click()
  await p.selectOption('#system', String(sys.id))
  await p.getByRole('button', { name: '设备工单 1000', exact: true }).waitFor()
  assert.equal(await p.locator('.board tbody tr').count(), 50)
  await p.getByRole('button', { name: '设备工单 1000', exact: true }).click()
  const activeRev = p.locator('.rev[aria-pressed=true]')
  await activeRev.getByText('V3', { exact: true }).waitFor()
  let finishOld
  const releaseOld = new Promise((resolve) => {
    finishOld = resolve
  })
  await p.route(
    '**/board/records/' + detail.id,
    async (route) => {
      await releaseOld
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await p.locator('.rev').getByText('V1', { exact: true }).click()
    await p.getByText('正在读取成果…', { exact: true }).waitFor()
    assert.equal(await p.locator('.paper').isVisible(), false)
    await p.locator('.rev').getByText('V2', { exact: true }).click()
    await activeRev.getByText('V2', { exact: true }).waitFor()
    const oldResult = p.waitForResponse('**/board/records/' + detail.id)
    finishOld()
    await oldResult
    await activeRev.getByText('V2', { exact: true }).waitFor()
  } finally {
    finishOld()
  }
  await p.getByRole('button', { name: '返回列表', exact: true }).click()
  await p.getByRole('button', { name: '下一页', exact: true }).click()
  await p.getByRole('button', { name: '设备工单 950', exact: true }).waitFor()
  await p.getByRole('button', { name: '甘特图', exact: true }).click()
  await p.getByText('1000 条需求　·　4000 个阶段', { exact: true }).waitFor()
  assert.ok((await p.locator('.g-row').count()) < 200)
  await p.locator('.g-scroll').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await p.locator('.g-group[data-num="1000"]').waitFor()
  assert.ok((await p.locator('.g-row').count()) < 200)
  const sample = await p.locator('.g-tools input').evaluate(async (search) => {
    const ms = []
    for (let i = 0; i < 30; i++) {
      const start = performance.now()
      search.value = i % 2 ? '设备' : '设备工单'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      ms.push(performance.now() - start)
    }
    return Math.round(ms.sort((a, b) => a - b)[28])
  })
  console.log('Gantt full-match input to two animation frames, 30 trials P95', sample, 'ms')
  await p.getByRole('searchbox', { name: '搜索需求' }).fill('工单 1000')
  await p.getByText('1 条需求　·　4 个阶段', { exact: true }).waitFor()
  const accessible = p.getByRole('button', { name: /设备工单 1000.*需求分析.*计划.*实际/ })
  await accessible.waitFor()
  await accessible.press('Enter')
  await p.locator('dialog[open]').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS paged results, on-demand history and body, system isolation, out-of-order version requests, 1000-demand summary ' +
      bytes +
      ' bytes, virtual Gantt end scroll and keyboard details',
  )
} finally {
  await browser.close()
}
