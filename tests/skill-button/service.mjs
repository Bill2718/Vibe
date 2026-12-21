// Loopback fixture for D1–D3 only. No production accounts or persistent data.
import express from 'express'
import { randomUUID, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const port = Number(process.env.VIBE_PORT)
const app = express()
const systems = ['MES','WMS'].map((code, i) => ({
  code, id: i+1, name: code + ' 试点', enabled: true, roles: ['req'], description: '合成需求',
  requirementSkillProtocol: 1,
}))
const runs = new Map()
const waiting = new Map()
const cookie = 'vibe_' + port + '=' + randomUUID()
const trace = (event, data) => console.log(JSON.stringify({event, ...data}))
app.use('/vibe', express.static(fileURLToPath(new URL('../../web/', import.meta.url))))
app.use(express.json())
app.get('/vibe/api/health', (_, res) => res.json({ok:true, workbenchProtocol:5}))
app.get('/vibe/api/me', (_, res) => {
  res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Strict; Path=/vibe/')
  res.json({user:{id:1, username:'pilot', name:'试点人员'}, systems})
})
app.use('/vibe/api/systems/:sid', (req, res, next) => {
  const system = systems.find(s => String(s.id) === req.params.sid)
  if (!system || !req.headers.cookie?.includes(cookie) || req.get('x-vibe-user') !== '1')
    return res.status(403).json({error:'测试身份不匹配'})
  res.locals.system = system
  next()
})
app.get('/vibe/api/systems/:sid/board/records', (_, res) => res.json({
  records:[], dates:[], names:[], involved:[], calendar:{times:[], today:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})},
}))
app.get('/vibe/api/systems/:sid/board/requirement-context', (_, res) => res.json({systemTotal:0,items:[]}))
app.post('/vibe/api/systems/:sid/skill-runs', (req, res) => {
  const {id:sid, code} = res.locals.system
  const {sessionId, skill, action, base, record} = req.body
  if (!sessionId || skill !== 'vibe-requirement' || action !== 'new' || base !== 0 || record !== null)
    return res.status(400).json({error:'运行目标错误'})
  const tag = 'VB3-' + code + '-' + randomUUID().slice(0,8)
  const content = (code === 'MES' ? '先确认工单或订单。' : '先核对库位与冻结库存。') + tag
  const sha256 = createHash('sha256').update(content).digest('hex')
  const meta = {runId:randomUUID(), version:'1.0.'+sid, sid, uid:1, sessionId, skill, action, base, record, sha256}
  runs.set(meta.runId, {...meta, content})
  trace('resolve', {...meta, code, tag})
  res.json(meta)
})
app.post('/vibe/api/systems/:sid/skill-runs/:id/requirement', (req, res) => {
  const row = runs.get(req.params.id)
  if (!row || row.sid !== res.locals.system.id || row.sessionId !== req.body.sessionId)
    return res.status(403).json({error:'运行绑定已失效'})
  trace('read', {runId:row.runId,sessionId:row.sessionId,sha256:row.sha256})
  const send = () => res.json({runId:row.runId, version:row.version, content:row.content})
  if (process.env.VIBE_TEST_PAIR !== '1') return send()
  // Hold the first HTTP response until both scoped providers are in flight.
  if (waiting.has(row.sid)) return res.sendStatus(409)
  const timer = setTimeout(() => {
    waiting.delete(row.sid)
    res.status(408).json({error:'并发验证超时'})
  }, 12000)
  waiting.set(row.sid, () => { clearTimeout(timer); send() })
  if (waiting.size === 2) {
    trace('overlap', {systems:[...waiting.keys()]})
    for (const finish of waiting.values()) finish()
    waiting.clear()
  }
})
app.use((req,res) => { trace('unhandled',{path:req.path}); res.status(404).json({error:'测试服务未提供此操作'}) })
app.listen(port, '127.0.0.1', () => trace('ready',{port}))
