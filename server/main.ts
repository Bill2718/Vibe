import { installDelivery } from './delivery.ts'
import { installGraphs, invalidateGraphTasks } from './graphs.ts'
import { installRecordKnowledge } from './record-knowledge.ts'
import { installKnowledge } from './knowledge.ts'
import { installReceipts } from './receipts.ts'
import {
  audit,
  lockAdministratorChanges,
  preserveAdministrators,
  transferRequirements,
} from './administration.ts'
import { installQueries } from './queries.ts'
import { readFile } from 'node:fs/promises'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  analysisEnabled,
  authorize,
  effectiveRoles,
  check,
  db,
  id,
  matches,
  password,
  Problem,
  roles,
  setup,
  username,
  secret,
  text,
  transaction,
} from './core.ts'
import { bind, publicRepo, publicRepos } from './git.ts'
import { record, designScope, developmentScope } from './records.ts'
import { installAttachments, purgeUploads } from './attachments.ts'

import { installSchedule, saveTime, timing } from './schedule.ts'
await setup()
await purgeUploads(true)
setInterval(() => purgeUploads().catch(() => console.error('临时附件清理失败')), 3600000).unref()
const app = express()
const port = Number(process.env.VIBE_PORT || 4671)
const publicOrigin = process.env.VIBE_PUBLIC_ORIGIN
const publicUrl = publicOrigin ? new URL(publicOrigin) : null
if (
  publicUrl &&
  (!['http:', 'https:'].includes(publicUrl.protocol) ||
    ![publicUrl.origin, publicUrl.origin + '/'].includes(publicOrigin!))
)
  throw new Error('VIBE_PUBLIC_ORIGIN 应为 HTTP 或 HTTPS 源地址')
const origins = publicUrl
  ? [publicUrl]
  : [port, Number(process.env.VIBE_WEB_PORT || 4670)].map((n) => new URL('http://127.0.0.1:' + n))
const cookie = publicUrl
  ? 'vibe_' + createHash('sha256').update(publicUrl.origin).digest('hex').slice(0, 16)
  : 'vibe_' + port
const options = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: publicUrl?.protocol === 'https:',
  path: '/vibe/api',
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const profile = z.object({ name: text, description: z.string().trim().max(3000) })
const userFields = 'id,username,name,enabled,root'
app.disable('x-powered-by')
if (process.env.VIBE_TRUST_GATEWAY === '1') app.set('trust proxy', 1)
app.use((req, res, next) => {
  const upload =
    req.is('application/octet-stream') &&
    /^\/vibe\/api\/systems\/\d+\/uploads\/(req|design|devDesign|test)$/.test(req.path)
  if (
    !origins.some((url) => url.host === req.headers.host) ||
    (!['GET', 'HEAD'].includes(req.method) &&
      (!origins.some((url) => url.host === req.headers.host && url.origin === req.headers.origin) ||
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
app.use('/vibe/api/graph-agent/jobs/:job/upload', express.json({limit:'12mb'}))
app.use('/vibe/api', express.json({ limit: '512kb' }), api)
app.get(/^\/(?:vibe)?$/, (_req, res) => {
  res.redirect('/vibe/')
})
app.get(['/vibe/', '/vibe/index.html'], async (req, res, next) => {
  if (!res.locals.nonce) return next()
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  res.type('html').send(html.replace('VIBE_STYLE_NONCE', res.locals.nonce))
})
app.use('/vibe', express.static(fileURLToPath(new URL('../web/', import.meta.url))))
api.get('/health', async (_req, res) => {
  await db.query('SELECT 1')
  res.json({ ok: true, workbenchProtocol: 5 })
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
// Local paths and credentials belong exclusively to the DSH host.
api.use('/systems/:sid/local', (_req, res) => {
  res.status(404).json({ error: '请通过 DSH 桌面插件操作本机代码' })
})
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
installGraphs(api)
installDelivery(api)
installReceipts(api)
installKnowledge(api)
installRecordKnowledge(api)
installAttachments(api)
installSchedule(api)
installQueries(api)
if (analysisEnabled) {
  api.post(['/systems/:sid/analysis','/systems/:sid/analysis/verify'], () => {
    throw new Problem(410,'请使用新版 DSH 业务图谱需求会话')
  })
  const { installDesign } = await import('./design.ts')
  installDesign(api)
}
api.post('/logout', async (_req, res) => {
  await db.query('DELETE FROM sessions WHERE token=$1', [res.locals.token])
  res.clearCookie(cookie, options).json({ ok: true })
})
api.get('/me', async (req, res) => {
  const user = res.locals.user
  const { rows: systems } = await db.query(
    `SELECT s.id,s.code,s.name,s.description,s.enabled,${effectiveRoles} AS roles,
    (SELECT revision FROM system_changes WHERE sid=s.id) AS revision,
    (SELECT CASE WHEN state='active' THEN revision END FROM knowledge_bindings WHERE sid=s.id
       ORDER BY revision DESC LIMIT 1) AS "knowledgeRevision",
    (u.root OR EXISTS(SELECT 1 FROM source_grants WHERE sid=s.id AND uid=u.id)) AS "sourceAccess",
    EXISTS(SELECT 1 FROM system_graphs WHERE sid=s.id AND owner_id=u.id AND enabled) AS "graphOwner",
    EXISTS(SELECT 1 FROM system_graphs WHERE sid=s.id AND owner_id=u.id AND runner_enabled) AS "graphRunner",
    (SELECT version FROM system_graphs WHERE sid=s.id AND enabled) AS "graphVersion",
    s.repo FROM systems s
    JOIN users u ON u.id=$1 AND u.enabled LEFT JOIN members m ON s.id=m.sid AND m.uid=u.id
    WHERE u.root OR (m.uid IS NOT NULL AND (s.enabled OR 'admin'=ANY(m.roles))) ORDER BY s.id`,
    [user.id],
  )
  for (const system of systems) {
    system.repos = system.sourceAccess ? publicRepos(system.repo) : []
    system.repo = system.repos[0] ?? null
  }
  res.json({
    user,
    systems,
    localGit: req.get('x-vibe-local-git') === '1',
    analysisEnabled,
  })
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
    await transaction(async (c) => {
      const {
        rows: [user],
      } = await c.query('INSERT INTO users(username,name,hash) VALUES($1,$2,$3) RETURNING ' + userFields, [
        input.username,
        input.name,
        await password(input.password),
      ])
      await audit(c, res.locals.user.id, null, 'user.create', { uid: user.id })
      return user
    }),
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
    await lockAdministratorChanges(c)
    if (!data.enabled) await preserveAdministrators(c, uid)
    const result = await c.query('UPDATE users SET name=$1,enabled=$2,hash=coalesce($3,hash) WHERE id=$4', [
      data.name,
      data.enabled,
      data.password ? await password(data.password) : null,
      uid,
    ])
    check(result.rowCount, '账号不存在', 404)
    if (!data.enabled || data.password) await c.query('DELETE FROM sessions WHERE uid=$1', [uid])
    if (!data.enabled || data.password) {
      for (const {sid} of (await c.query('SELECT sid FROM system_graphs WHERE owner_id=$1',[uid])).rows)
        await invalidateGraphTasks(c,sid)
    }
    await audit(c, res.locals.user.id, null, 'user.update', {
      uid,
      enabled: data.enabled,
      passwordReset: !!data.password,
    })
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
      await audit(c, res.locals.user.id, s.id, 'system.create', { code })
      if (when)
        await saveTime(
          c,
          s.id,
          res.locals.user.id,
          { roles: roles.options, root: res.locals.user.root },
          { ...when, kind: 'init', action: 'save' },
        )
      return s
    }),
  )
})
api.get('/systems/:sid/development-session/mine', async (req, res) => {
  const sid = id.parse(req.params.sid),
    uid = res.locals.user.id
  res.set('Cache-Control', 'no-store').json(
    await transaction(async (c) => {
      await authorize(c, uid, sid, 'dev')
      const { rows } = await c.query(
        `SELECT d.num,d.kind,d.version,p.kind AS basis,p.version AS "basisVersion",r.content->>'title' AS title,d.content#>>'{git,sha}' AS sha
     FROM records d JOIN records p ON p.id=d.parent LEFT JOIN records a ON a.id=p.parent
     JOIN records r ON r.id=CASE WHEN p.kind='devDesign' THEN a.parent ELSE p.parent END
     WHERE d.sid=$1 AND d.uid=$2 AND d.kind IN ('devDesign','dev') ORDER BY d.id DESC LIMIT 100`,
        [sid, uid],
      )
      return { records: rows }
    }),
  )
})
api.get('/systems/:sid/development-session', async (req, res) => {
  const system = await authorize(db, res.locals.user.id, id.parse(req.params.sid), 'dev')
  check(system.sourceAccess,'请先取得源码授权')
  res.set('Cache-Control', 'no-store').json(developmentScope(system))
})
api.get('/systems/:sid/design-session/mine', async (req, res) => {
  const sid = id.parse(req.params.sid),
    uid = res.locals.user.id
  res.json(
    await transaction(async (c) => {
      await authorize(c, uid, sid, 'design')
      const { rows } = await c.query(
        `SELECT d.num,d.version,d.parent,r.version AS requirement,r.content->>'title' AS title
      FROM records d JOIN records r ON r.id=d.parent WHERE d.sid=$1 AND d.uid=$2 AND d.kind='design'
      ORDER BY d.id DESC LIMIT 100`,
        [sid, uid],
      )
      return { records: rows }
    }),
  )
})
api.get('/systems/:sid/design-session', async (req, res) => {
  const system = await authorize(db, res.locals.user.id, id.parse(req.params.sid), 'design')
  res.set('Cache-Control', 'no-store').json(designScope(system))
})
api.get('/systems/:sid/settings', async (req, res) => {
  const sid = id.parse(req.params.sid)
  res.json(
    await transaction(async (c) => {
      const s = await authorize(c, res.locals.user.id, sid, 'admin')
      const { rows: users } = await c.query(
        `SELECT u.id,u.name,u.username,u.enabled,u.root,${effectiveRoles} AS roles,
      (u.root OR EXISTS(SELECT 1 FROM source_grants WHERE sid=$1 AND uid=u.id)) AS "sourceAccess" FROM users u
      LEFT JOIN members m ON m.uid=u.id AND m.sid=$1 WHERE u.enabled OR m.uid IS NOT NULL ORDER BY u.id`,
        [sid],
      )
      const { rows: maintainers } = await c.query(
        `SELECT q.maintainer AS uid,u.name,count(*)::int AS count FROM requirements q
         JOIN users u ON u.id=q.maintainer WHERE q.sid=$1 GROUP BY q.maintainer,u.name ORDER BY u.name`,
        [sid],
      )
      return {
        users,
        maintainers,
        repo: publicRepo(s.repo),
        repos: publicRepos(s.repo),
        repositoryScopes: s.repository_scopes,
        directories: s.analysis_dirs,
        design: s.design_cloud,
        development: s.development_cloud,
        legacyRepo: !!s.repo && !publicRepo(s.repo),
      }
    }),
  )
})
api.post('/systems/:sid/manage/:action', async (req, res) => {
  const sid = id.parse(req.params.sid),
    me = res.locals.user.id
  res.json(
    await transaction(async (c) => {
      if (req.params.action === 'member') await lockAdministratorChanges(c)
      const s = await authorize(c, me, sid, 'admin', true)
      switch (req.params.action) {
        case 'bind':
          check(s.enabled, '请先启用系统', 409)
          return bind(c, sid, me, s.repo, req.body)
        case 'profile': {
          const { name, description } = profile.parse(req.body)
          await c.query('UPDATE systems SET name=$1,description=$2 WHERE id=$3', [name, description, sid])
          await audit(c, me, sid, 'system.profile', { name })
          break
        }
        case 'enabled': {
          const enabled = z.boolean().parse(req.body.enabled)
          await c.query('UPDATE systems SET enabled=$1 WHERE id=$2', [enabled, sid])
          if (!enabled) await invalidateGraphTasks(c,sid)
          await audit(c, me, sid, 'system.enabled', { before: s.enabled, after: enabled })
          break
        }
        case 'transfer':
          return transferRequirements(c, sid, me, req.body)
        case 'member': {
          const uid = id.parse(req.body.uid),
            list = [...new Set(z.array(roles).parse(req.body.roles))]
          const target = await c.query('SELECT root,enabled FROM users WHERE id=$1 FOR SHARE', [uid])
          check(!target.rows[0]?.root, '超级管理员权限由平台统一授予，不能按系统修改或移除', 403)
          check(uid !== me || list.includes('admin'), '请保留自己的系统管理权限', 400)
          check(target.rowCount && (target.rows[0].enabled || !list.length), '用户不存在或已停用', 400)
          const {
            rows: [previous],
          } = await c.query('SELECT roles FROM members WHERE sid=$1 AND uid=$2', [sid, uid])
          if (previous?.roles.includes('admin') && !list.includes('admin'))
            await preserveAdministrators(c, uid, sid)
          if (list.length)
            await c.query(
              'INSERT INTO members VALUES($1,$2,$3) ON CONFLICT(sid,uid) DO UPDATE SET roles=EXCLUDED.roles',
              [sid, uid, list],
            )
          else await c.query('DELETE FROM members WHERE sid=$1 AND uid=$2', [sid, uid])
          if (!list.some(role=>role!=='req')) {
            await c.query('DELETE FROM source_grants WHERE sid=$1 AND uid=$2',[sid,uid])
            await invalidateGraphTasks(c,sid,uid)
          }
          await audit(c, me, sid, 'member.roles', { uid, before: previous?.roles ?? [], after: list })
          break
        }
        case 'analysis': {
          check(analysisEnabled, '功能未启用', 404)
          check(publicRepo(s.repo) && s.enabled, '请先绑定仓库', 409)
          const directoryList = z
            .array(
              z
                .string()
                .trim()
                .max(180)
                .regex(
                  /^(?:\.|[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*(?:\/[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*)*)$/,
                ),
            )
            .max(24)
          const repos = publicRepos(s.repo)
          const bindingId = z.uuid().parse(req.body.bindingId ?? repos[0].bindingId)
          check(repos.some(r => r.bindingId === bindingId), '仓库已变化，请刷新', 409)
          const directories = directoryList.parse(req.body.directories)
          check(!directories.length || req.body.deepseek === true, '请确认授权 DeepSeek 读取所选代码', 400)
          const setting = {
            directories,
            design: !!directories.length && req.body.design === true,
            development: !!directories.length && req.body.development === true,
          }
          await c.query('UPDATE systems SET repository_scopes=jsonb_set(repository_scopes,ARRAY[$2::text],$3) WHERE id=$1',
            [sid, bindingId, setting])
          if (bindingId === repos[0].bindingId) await c.query(
            'UPDATE systems SET analysis_dirs=$2,analysis_cloud=$3,design_cloud=$4,development_cloud=$5 WHERE id=$1',
            [sid, directories, !!directories.length, setting.design, setting.development],
          )
          return { ok: true }
        }
        default:
          throw new Problem(404, '未找到操作')
      }
      return { ok: true }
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
          `SELECT r.*,u.name AS author,h.snapshot AS timing,
          q.proposer,q.maintainer,p.name AS proposer_name,m.name AS maintainer_name
          FROM records r JOIN users u ON u.id=r.uid JOIN requirements q ON (q.sid,q.num)=(r.sid,r.num)
          JOIN users p ON p.id=q.proposer JOIN users m ON m.id=q.maintainer
          LEFT JOIN record_times l ON l.record=r.id LEFT JOIN time_history h ON h.slot=l.slot AND h.revision=l.revision WHERE r.sid=$1 ORDER BY r.id DESC`,
          [sid],
        )
      ).rows
      if (!s.sourceAccess) {
        for (const row of rows) {
          delete row.content.git
          delete row.content.developmentSession
        }
      }
      return rows
    }),
  )
})
api.post('/systems/:sid/records', async (req, res) => {
  res.json(await record(id.parse(req.params.sid), res.locals.user.id, req.body, res.locals.token))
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
const server = app.listen(port, process.env.VIBE_BIND || '127.0.0.1', () =>
  console.log('Vibe management API listening', port),
)
process.on('SIGTERM', () => {
  server.close(() => void db.end())
  server.closeIdleConnections()
})
