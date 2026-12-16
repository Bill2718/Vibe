import { readFile } from 'node:fs/promises'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  authorize,
  check,
  db,
  id,
  matches,
  password,
  Problem,
  roles,
  setup,
  text,
  transaction,
} from './core.ts'
import { commits, directory, download, probe, snapshot, sync } from './git.ts'
import { record } from './records.ts'
import { installAttachments, purgeUploads } from './attachments.ts'

import { installSchedule, saveTime, timing } from './schedule.ts'
await setup()
await purgeUploads(true)
setInterval(() => purgeUploads().catch(() => console.error('临时附件清理失败')), 3600000).unref()
const app = express()
const port = Number(process.env.VIBE_PORT || 4671)
const origins = [port, Number(process.env.VIBE_WEB_PORT || 4670)].map((n) => 'http://127.0.0.1:' + n)
const cookie = 'vibe_' + port
const options = { httpOnly: true, sameSite: 'strict' as const, path: '/vibe/api' }
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const username = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.-]{2,40}$/)
const secret = z.string().min(8).max(128)
const profile = z.object({ name: text, description: z.string().trim().max(3000) })
const userFields = 'id,username,name,enabled,root'
app.disable('x-powered-by')
app.use((req, res, next) => {
  const upload =
    req.is('application/octet-stream') &&
    /^\/vibe\/api\/systems\/\d+\/uploads\/(req|design|test)$/.test(req.path)
  if (
    !origins.includes('http://' + req.headers.host) ||
    (req.method !== 'GET' &&
      (!origins.includes(req.headers.origin || '') ||
        req.get('x-vibe') !== '1' ||
        (!req.is('application/json') && !upload)))
  )
    throw new Problem(403, '请求来源无效')
  const page = req.path === '/vibe/' || req.path === '/vibe/index.html'
  if (page) res.locals.nonce = randomBytes(18).toString('base64')
  const style = page ? `style-src 'self' 'nonce-${res.locals.nonce}'; ` : ''
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      style + "default-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'",
  })
  next()
})
const api = express.Router()
app.use('/vibe/api', express.json({ limit: '512kb' }), api)
app.get(['/vibe/', '/vibe/index.html'], async (req, res, next) => {
  if (!res.locals.nonce) return next()
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  res.type('html').send(html.replace('VIBE_STYLE_NONCE', res.locals.nonce))
})
app.use('/vibe', express.static(fileURLToPath(new URL('../web/', import.meta.url))))
api.get('/health', async (_req, res) => {
  await db.query('SELECT 1')
  res.json({ ok: true })
})
api.post(
  '/login',
  rateLimit({
    windowMs: 60000,
    limit: 30,
    skipSuccessfulRequests: true,
    message: { error: '尝试次数过多，请稍后重试' },
  }),
  async (req, res) => {
    const input = z.object({ username, password: z.string().max(128) }).parse(req.body)
    const {
      rows: [u],
    } = await db.query('SELECT * FROM users WHERE enabled AND username=$1', [input.username])
    check(u && (await matches(input.password, u.hash)), '账号或密码不正确，或账号已停用', 401)
    const token = randomBytes(32).toString('hex')
    await db.query('DELETE FROM sessions WHERE expires<=now()')
    await db.query("INSERT INTO sessions VALUES($1,$2,now()+interval '12 hours')", [digest(token), u.id])
    res.cookie(cookie, token, { ...options, maxAge: 43200000 }).json({ ok: true })
  },
)
api.use(async (req, res, next) => {
  const token =
    req.headers.cookie
      ?.split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookie + '='))
      ?.split('=')[1] || ''
  res.locals.token = digest(token)
  const {
    rows: [user],
  } = await db.query(
    `SELECT ${userFields} FROM users JOIN sessions ON uid=id WHERE token=$1 AND expires>now() AND enabled`,
    [res.locals.token],
  )
  check(user, '请登录 Vibe', 401)
  check(
    !req.get('x-vibe-user') || req.get('x-vibe-user') === String(user.id),
    '账号已切换，请刷新工作台',
    409,
  )
  res.locals.user = user
  next()
})
installAttachments(api)
installSchedule(api)
api.post('/logout', async (_req, res) => {
  await db.query('DELETE FROM sessions WHERE token=$1', [res.locals.token])
  res.clearCookie(cookie, options).json({ ok: true })
})
api.get('/me', async (_req, res) => {
  const user = res.locals.user
  const { rows: systems } = await db.query(
    `SELECT s.id,s.code,s.name,s.description,s.enabled,m.roles,
    s.repo->>'branch' AS branch,s.repo->>'sha' AS sha FROM systems s JOIN members m ON s.id=m.sid
    WHERE m.uid=$1 AND (s.enabled OR 'admin'=ANY(m.roles)) ORDER BY s.id`,
    [user.id],
  )
  res.json({ user, systems })
})
api.post('/password', async (req, res) => {
  const { current, next } = z.object({ current: z.string().max(128), next: secret }).parse(req.body)
  const uid = res.locals.user.id
  await transaction(async (c) => {
    const {
      rows: [u],
    } = await c.query('SELECT hash FROM users WHERE id=$1 FOR UPDATE', [uid])
    check(await matches(current, u.hash), '原密码错误', 400)
    await c.query('UPDATE users SET hash=$1 WHERE id=$2', [await password(next), uid])
    await c.query('DELETE FROM sessions WHERE uid=$1 AND token<>$2', [uid, res.locals.token])
  })
  res.json({ ok: true })
})
api.get('/users', async (_req, res) => {
  check(res.locals.user.root)
  res.json((await db.query('SELECT ' + userFields + ' FROM users ORDER BY id')).rows)
})
api.post('/users', async (req, res) => {
  check(res.locals.user.root)
  const input = z.object({ username, name: text, password: secret }).parse(req.body)
  res.json(
    (
      await db.query('INSERT INTO users(username,name,hash) VALUES($1,$2,$3) RETURNING ' + userFields, [
        input.username,
        input.name,
        await password(input.password),
      ])
    ).rows[0],
  )
})
api.post('/users/:id', async (req, res) => {
  check(res.locals.user.root)
  const uid = id.parse(req.params.id)
  const data = z.object({ name: text, password: secret.optional(), enabled: z.boolean() }).parse(req.body)
  check(
    res.locals.user.id !== uid || (data.enabled && !data.password),
    '本账号请使用修改密码，不能停用自己',
    400,
  )
  await transaction(async (c) => {
    const result = await c.query('UPDATE users SET name=$1,enabled=$2,hash=coalesce($3,hash) WHERE id=$4', [
      data.name,
      data.enabled,
      data.password ? await password(data.password) : null,
      uid,
    ])
    check(result.rowCount, '账号不存在', 404)
    if (!data.enabled || data.password) await c.query('DELETE FROM sessions WHERE uid=$1', [uid])
  })
  res.json({ ok: true })
})
api.post('/systems', async (req, res) => {
  check(res.locals.user.root)
  const {
    code,
    name,
    description,
    timing: when,
  } = profile
    .extend({
      timing: timing.optional(),
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z][A-Z0-9_-]{1,15}$/),
    })
    .parse(req.body)
  res.json(
    await transaction(async (c) => {
      const {
        rows: [s],
      } = await c.query('INSERT INTO systems(code,name,description) VALUES($1,$2,$3) RETURNING id', [
        code,
        name,
        description,
      ])
      await c.query('INSERT INTO members VALUES($1,$2,$3)', [s.id, res.locals.user.id, ['admin']])
      if (when)
        await saveTime(c, s.id, res.locals.user.id, ['admin'], { ...when, kind: 'init', action: 'save' })
      return s
    }),
  )
})
api.get('/systems/:sid/settings', async (req, res) => {
  const sid = id.parse(req.params.sid)
  res.json(
    await transaction(async (c) => {
      const s = await authorize(c, res.locals.user.id, sid, 'admin')
      const { rows: users } = await c.query(
        `SELECT u.id,u.name,u.username,u.enabled,m.roles FROM users u
      LEFT JOIN members m ON m.uid=u.id AND m.sid=$1 WHERE u.enabled OR m.uid IS NOT NULL ORDER BY u.id`,
        [sid],
      )
      return { users, repo: s.repo ? { ...s.repo, path: directory(s.repo) } : null }
    }),
  )
})
api.post('/systems/:sid/manage/:action', async (req, res) => {
  const sid = id.parse(req.params.sid),
    me = res.locals.user.id
  res.json(
    await transaction(async (c) => {
      const s = await authorize(c, me, sid, 'admin', true)
      switch (req.params.action) {
        case 'profile': {
          const { name, description } = profile.parse(req.body)
          await c.query('UPDATE systems SET name=$1,description=$2 WHERE id=$3', [name, description, sid])
          break
        }
        case 'enabled':
          await c.query('UPDATE systems SET enabled=$1 WHERE id=$2', [
            z.boolean().parse(req.body.enabled),
            sid,
          ])
          break
        case 'member': {
          const uid = id.parse(req.body.uid),
            list = [...new Set(z.array(roles).parse(req.body.roles))]
          check(uid !== me || list.includes('admin'), '请保留自己的系统管理权限', 400)
          check(
            (await c.query('SELECT 1 FROM users WHERE id=$1 AND (enabled OR $2)', [uid, !list.length]))
              .rowCount,
            '用户不存在或已停用',
            400,
          )
          if (list.length)
            await c.query(
              'INSERT INTO members VALUES($1,$2,$3) ON CONFLICT(sid,uid) DO UPDATE SET roles=EXCLUDED.roles',
              [sid, uid, list],
            )
          else await c.query('DELETE FROM members WHERE sid=$1 AND uid=$2', [sid, uid])
          break
        }
        case 'probe':
          return probe(req.body)
        case 'bind':
        case 'sync': {
          check(s.enabled, '请先启用系统', 409)
          const isSync = req.params.action === 'sync'
          if (isSync) check(s.repo, '请先绑定仓库', 409)
          const repo = isSync ? await sync(s.repo) : await download(req.body)
          await c.query('UPDATE systems SET repo=$1 WHERE id=$2', [repo, sid])
          return { ...repo, path: directory(repo) }
        }
        default:
          throw new Problem(404, '未找到操作')
      }
      return { ok: true }
    }),
  )
})
api.get('/systems/:sid/commits', async (req, res) => {
  res.json(
    await transaction(async (c) => {
      const s = await authorize(c, res.locals.user.id, id.parse(req.params.sid), 'dev')
      check(s.repo, '请先由管理员绑定 Git 仓库', 409)
      const filter = z
        .string()
        .trim()
        .max(100)
        .parse(req.query.q || '')
      if (/^[a-f0-9]{40}$/.test(filter)) return [await snapshot(s.repo, filter)]
      return commits(s.repo, filter)
    }),
  )
})
api.get('/systems/:sid/records', async (req, res) => {
  const sid = id.parse(req.params.sid)
  res.json(
    await transaction(async (c) => {
      const s = await authorize(c, res.locals.user.id, sid)
      const rows = (
        await c.query(
          `SELECT r.*,u.name AS author,h.snapshot AS timing FROM records r JOIN users u ON u.id=r.uid
          LEFT JOIN record_times l ON l.record=r.id LEFT JOIN time_history h ON h.slot=l.slot AND h.revision=l.revision WHERE sid=$1 ORDER BY r.id DESC`,
          [sid],
        )
      ).rows
      if (!s.roles.some((r: string) => ['admin', 'dev', 'design', 'test'].includes(r))) {
        for (const row of rows) if (row.kind === 'dev') delete row.content.git
      }
      return rows
    }),
  )
})
api.post('/systems/:sid/records', async (req, res) => {
  res.json(await record(id.parse(req.params.sid), res.locals.user.id, req.body))
})
app.use((_req, _res) => {
  throw new Problem(404, '接口不存在')
})
const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof Problem) return res.status(err.status).json({ error: err.message })
  if (err instanceof z.ZodError)
    return res.status(400).json({ error: '请检查必填内容和格式（' + err.issues[0]?.path.join('.') + '）' })
  if (err.code === '23505') return res.status(409).json({ error: '该编号、账号或版本已存在，请刷新后重试' })
  if (err.status === 400 || err.status === 413)
    return res.status(err.status).json({ error: '提交内容过长或格式错误' })
  console.error(err.code || err.name, err.stack?.split('\n').slice(1, 3))
  res.status(500).json({ error: '服务异常，请稍后重试' })
}
app.use(errors)
const server = app.listen(port, '127.0.0.1', () => console.log('Vibe management API listening', port))
process.on('SIGTERM', () => {
  server.close(() => void db.end())
  server.closeIdleConnections()
})
