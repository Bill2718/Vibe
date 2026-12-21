// Real DSH Web host and tool executor, isolated service fixture and deterministic model.
// Usage: node tests/method-plugin-host.mjs
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import express from 'express'
import { chromium, expect } from '@playwright/test'

const hash = (s) => createHash('sha256').update(s).digest('hex')
const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  await new Promise((r) => s.close(r))
  return p
}
const home = mkdtempSync(join(tmpdir(), 'vibe-method-host-'))
const port = await freePort(),
  dshPort = await freePort(),
  origin = 'http://127.0.0.1:' + port
const env = {
  ...process.env,
  DSH_HOME: join(home, 'dsh'),
  VIBE_SERVER_URL: origin,
  VIBE_SESSIONS: '1',
  VIBE_ANALYSIS: '0',
  VIBE_WEB_PORT: String(dshPort),
  VIBE_PORT: String(port),
  VIBE_BUTTON_LOG: join(home, 'model.log'),
}
for (const key of ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'VIBE_HOME']) delete env[key]
const app = express(),
  runs = new Map(),
  cookie = 'vibe_' + port + '=' + randomUUID()
const items = [
  {
    position: 1,
    key: 'explore',
    description: '变化分析',
    required: true,
    version: 1,
    digest: '1'.repeat(64),
  },
  { position: 2, key: 'review', description: '复核', required: false, version: 2, digest: '2'.repeat(64) },
]
const system = {
  id: 1,
  code: 'MES',
  name: 'MES 验收',
  description: '合成需求',
  enabled: true,
  roles: ['req', 'admin'],
  requirementSkillProtocol: 2,
  compositionProtocol: 1,
}
const progress = (run) => ({
  steps: run.steps,
  next: run.steps.find((x) => !['completed', 'omitted', 'skipped'].includes(x.status))?.position ?? null,
  ready: run.steps.every((x) => ['completed', 'omitted', 'skipped'].includes(x.status)),
})
app.use('/vibe', express.static(resolve('web')))
app.use(express.json())
app.get('/vibe/api/health', (_, res) => res.json({ ok: true, workbenchProtocol: 5 }))
app.get('/vibe/api/me', (_, res) => {
  res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Strict; Path=/vibe/')
  res.json({ user: { id: 1, username: 'pilot', name: '试点人员', root: true }, systems: [system] })
})
app.use('/vibe/api/systems/:sid', (req, res, next) => {
  if (req.params.sid !== '1' || !req.headers.cookie?.includes(cookie) || req.get('x-vibe-user') !== '1')
    return res.status(403).json({ error: '测试身份不匹配' })
  next()
})
app.get('/vibe/api/systems/1/board/records', (_, res) =>
  res.json({ records: [], dates: [], names: [], involved: [], calendar: { times: [], today: '2026-12-21' } }),
)
app.get('/vibe/api/systems/1/board/requirement-context', (_, res) => res.json({ systemTotal: 0, items: [] }))
app.get('/vibe/api/systems/1/schedule', (_, res) => res.json({ times: [], today: '2026-12-21' }))
app.get('/vibe/api/systems/1/knowledge', (_, res) => res.json({ state: 'unbound', revision: 0 }))
app.get('/vibe/api/systems/1/board/requirements', (_, res) => res.json({ items: [], records: [] }))
app.post('/vibe/api/systems/1/requirement-runs', (req, res) => {
  assert.equal(req.body.compositionProtocol, 1)
  const content = '内置需求分析：先按上下文清单使用对应的专业方法。'
  const run = {
    ...req.body,
    runId: randomUUID(),
    sid: 1,
    uid: 1,
    version: '1',
    sha256: hash(content),
    composition: { revision: 1, items },
    content,
    steps: items.map((x) => ({ ...x, status: 'pending', attempt: 1 })),
  }
  runs.set(run.runId, run)
  res.json(run)
})
app.post('/vibe/api/systems/1/requirement-runs/:id/:op{/:position/:step}', (req, res) => {
  const run = runs.get(req.params.id)
  if (!run || run.sessionId !== req.body.sessionId) return res.status(403).json({ error: '会话不符' })
  const { op, position, step } = req.params
  if (op === 'requirement') return res.json({ runId: run.runId, version: run.version, content: run.content })
  if (op === 'loaded') return res.json({ ok: true, runId: run.runId })
  if (op === 'check') return res.json({ ok: true })
  if (op === 'progress') return res.json(progress(run))
  if (op === 'steps') {
    const row = run.steps[Number(position) - 1]
    assert.equal(row.position, progress(run).next)
    assert.equal(row.attempt, req.body.attempt)
    const content = JSON.stringify({
        files: { 'SKILL.md': position === '1' ? 'METHOD-FIRST' : 'METHOD-SECOND' },
      }),
      sha256 = hash(content)
    if (step === 'read') {
      row.status = 'reading'
      return res.json({ ...progress(run), content, sha256 })
    }
    if (step === 'loaded') {
      assert.equal(req.body.sha256, sha256)
      row.status = 'loaded'
    }
    if (step === 'decide') {
      assert.equal(row.required, false)
      row.status = req.body.use ? 'selected' : 'omitted'
    }
    if (step === 'result') {
      assert.equal(row.status, 'loaded')
      row.status = 'completed'
    }
    return res.json(progress(run))
  }
  res.status(404).json({ error: 'not implemented' })
})
app.use((req, res) => res.status(404).json({ error: '测试服务未提供 ' + req.path }))
const server = app.listen(port, '127.0.0.1')
await once(server, 'listening')
let child,
  browser,
  p,
  log = ''
try {
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', 'link:' + resolve('plugin')], {
    env,
    stdio: 'pipe',
  })
  const profile = join(env.DSH_HOME, 'profiles/web')
  mkdirSync(profile, { recursive: true })
  copyFileSync(resolve('tests/method-plugin-model.mjs'), join(profile, 'model.mjs'))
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
  await frame.getByRole('button', { name: 'AI 新建需求', exact: true }).click()
  await expect(p.locator('body')).toContainText('METHOD_HOST_PASS', { timeout: 90000 })
  const events = readFileSync(env.VIBE_BUTTON_LOG, 'utf8').trim().split('\n').map(JSON.parse)
  for(const event of events.filter(x=>x.event==='visible')) assert.deepEqual(event.names,['vibe_requirement'])
  assert.equal(events.filter((x) => x.event === 'forbidden-executed').length, 0)
  assert.ok(events.find((x) => x.event === 'finished' && x.ok))
  assert.equal(runs.size, 1)
  assert.ok(progress([...runs.values()][0]).ready)
  console.log(
    'PASS real DSH Web host, two method tool loads in one native session, only the bound tool advertised',
  )
} catch (error) {
  writeFileSync(join(home, 'host.log'), log)
  if (p) {
    await p.screenshot({ path: join(home, 'failure.png') }).catch(() => {})
    writeFileSync(
      join(home, 'page.txt'),
      await p
        .locator('body')
        .innerText()
        .catch(() => ''),
    )
  }
  throw error
} finally {
  await browser?.close()
  if (child) {
    child.kill()
    await once(child, 'exit').catch(() => {})
  }
  server.close()
  if (process.env.VIBE_KEEP_METHOD_TEST !== '1') rmSync(home, { recursive: true, force: true })
  else console.log('Evidence directory: ' + home)
}
