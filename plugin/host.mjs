import { handleDelivery } from './delivery.mjs'
import { handleGit } from './local-git.mjs'
import { installKnowledgeSessions } from './knowledge-session.mjs'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { join } from 'node:path'
import { connection } from './connection.mjs'

export const name = 'vibe-workbench'
const desktop =
  !process.env.VIBE_HOME &&
  [process.env.DSH_HOME, join(homedir(), '.dsh')].some((home) => {
    if (!home) return false
    try {
      return realpathSync(process.cwd()) === realpathSync(join(home, 'profiles/desktop'))
    } catch {
      return false
    }
  })
const enabled = (name) => (process.env[name] === undefined ? desktop : process.env[name] === '1')
const analysis = enabled('VIBE_ANALYSIS')
const native = enabled('VIBE_SESSIONS')
export const inject = [
  'webServer',
  ...(native || analysis ? ['skills'] : []),
  ...(native || (desktop && analysis) ? ['tools'] : []),
  ...(desktop && (native || analysis) ? ['llm'] : []),
]

export async function apply(ctx) {
  const home = join(process.env.VIBE_HOME || process.cwd(), '.vibe')
  if (native || analysis) {
    const { installSkills } = await import('./skill-provider.mjs')
    installSkills(ctx)
  }
  if (analysis && desktop) {
    const { installDevelopment } = await import('./development.mjs')
    const { installAnalysisBridge } = await import('./requirement.mjs')
    installDevelopment(ctx)
    installAnalysisBridge(ctx, join(process.cwd(), '.vibe'))
  }
  // Desktop forwards its own session cookie. Keep the corresponding Vibe
  // session in memory and forward it only to the administrator-configured origin.
  const sessions = new Map()
  const config = connection(home, desktop, () => {
    sessions.clear()
  })
  const bind =
    native &&
    (await import('./session.mjs')).installSessions(
      ctx,
      () => config.target?.origin,
      home,
      desktop ? sessions : null,
    )
  const ask = native && installKnowledgeSessions(ctx, () => config.target?.origin, home, desktop ? sessions : null)
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/vibe',
      handler(req, res) {
        const port = desktop ? req.socket.localPort : Number(process.env.VIBE_WEB_PORT || 4670)
        const host = '127.0.0.1:' + port
        const cookies = (req.headers.cookie || '').split(';').map((value) => value.trim())
        const target = config.target
        const scopedCookie =
          target && 'vibe_' + createHash('sha256').update(target.origin).digest('hex').slice(0, 16) + '='
        const fallback = target?.hostname === '127.0.0.1' ? 'vibe_' + target.port + '=' : null
        const isVibeCookie = (value) =>
          scopedCookie && (value.startsWith(scopedCookie) || (fallback && value.startsWith(fallback)))
        const browserCookie = cookies.find(isVibeCookie)
        // Native forwarding can omit browser metadata. WebViews may instead keep
        // the loopback Origin and Sec-Fetch-Site on the same desktop session.
        const origin = req.headers.origin
        const site = req.headers['sec-fetch-site']
        const localOrigin = 'http://' + host
        const desktopCookie = cookies.filter(value => value && !value.startsWith('vibe_')).join(';')
        const key =
          desktop && desktopCookie && (!origin || origin === localOrigin) && (!site || site === 'same-origin')
            ? createHash('sha256').update(desktopCookie).digest('hex')
            : null
        const read = ['GET', 'HEAD'].includes(req.method)
        if (req.headers.host !== host || (!read && (
          (desktop && site && site !== 'same-origin') || (origin !== localOrigin && !key)
        ))) {
          res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: '请求来源无效，请从 DSH 工作台重新打开。' }))
          return
        }
        if (req.url === '/vibe/_desktop') return config.handle(req, res, key)
        if (!target) return res.writeHead(503).end('请先配置 Vibe 服务地址')
        const connect = target.protocol === 'https:' ? https : http
        const headers = {}
        for (const name of ['content-type', 'content-length', 'accept', 'x-vibe-user', 'x-vibe']) {
          if (req.headers[name] !== undefined) headers[name] = req.headers[name]
        }
        if (!read) headers.origin = target.origin
        const session = key ? sessions.get(key) : browserCookie
        if (
          bind &&
          [
            '/vibe/api/requirement-session',
            '/vibe/api/requirement-trial',
            '/vibe/api/requirement-managed',
            '/vibe/api/requirement-session/cancel',
            '/vibe/api/design-session',
            '/vibe/api/development-session',
            '/vibe/api/testing-session',
            '/vibe/api/testing-session/report',
          ].includes(req.url)
        )
          return bind(req, res, session)
        if (ask && req.url === '/vibe/api/knowledge-session') return ask(req, res, session)
        if (session) headers.cookie = session
        const local = desktop ? !!key : process.env.VIBE_LOCAL_GIT === '1' && !!process.env.VIBE_GIT_HOME
        if (local) headers['x-vibe-local-git'] = '1'
        const delivery = /^\/vibe\/api\/systems\/([1-9]\d*)\/local\/delivery\/([1-9]\d*)\/(push|verify)$/.exec(req.url)
        if (delivery && local) return handleDelivery(req, res, {
          target, session, user: headers['x-vibe-user'], sid: Number(delivery[1]),
          recordId: Number(delivery[2]), action: delivery[3],
          home: desktop ? join(process.cwd(), '.vibe') : process.env.VIBE_GIT_HOME,
          fixtures: desktop ? undefined : process.env.VIBE_GIT_FIXTURES,
        })
        const match = /^\/vibe\/api\/systems\/([1-9]\d*)\/local\/(status|download|sync|commits)$/.exec(
          req.url,
        )
        if (match && local) {
          return handleGit(req, res, {
            target,
            session,
            user: headers['x-vibe-user'],
            sid: Number(match[1]),
            action: match[2],
            home: desktop ? join(process.cwd(), '.vibe') : process.env.VIBE_GIT_HOME,
            fixtures: desktop ? undefined : process.env.VIBE_GIT_FIXTURES,
          })
        }
        const upstream = connect(
          {
            protocol: target.protocol,
            hostname: target.hostname.replace(/^\[|\]$/g, ''),
            port: target.port,
            method: req.method,
            path: req.url,
            headers,
          },
          (reply) => {
            if (target !== config.target) {
              reply.destroy()
              res.writeHead(409).end()
              return
            }
            if (key && reply.headers['set-cookie']) {
              const session = reply.headers['set-cookie'].find(isVibeCookie)?.split(';')[0]
              if (session) {
                sessions.delete(key)
                if (!session.endsWith('=')) {
                  if (sessions.size >= 32) sessions.delete(sessions.keys().next().value)
                  sessions.set(key, session)
                }
              }
              delete reply.headers['set-cookie']
            }
            // Report the local handler's decision even if a gateway strips the upstream request header.
            if (desktop && req.url === '/vibe/api/me')
              reply.headers['x-vibe-desktop-session'] = key && session ? 'ready' : 'missing'
            if (bind && req.url === '/vibe/api/me') {
              reply.headers['x-vibe-sessions'] = '1'
              reply.headers['x-vibe-skill-trial'] = '1'
              reply.headers['x-vibe-requirement'] = '2'
              reply.headers['x-vibe-stages'] = '1'
              reply.headers['x-vibe-policies'] = '1'
              reply.headers['x-vibe-mcp'] = '1'
              const model = ctx.get?.('agentDefaultModel')?.currentSelection?.()
              if (model?.model) reply.headers['x-vibe-trial-model'] = encodeURIComponent(model.provider + ' / ' + model.model)
            }
            if (bind && desktop && req.url === '/vibe/api/me') reply.headers['x-vibe-development'] = '1'
            res.writeHead(reply.statusCode, reply.headers)
            reply.on('error', () => res.destroy())
            reply.pipe(res)
          },
        )
        upstream.setTimeout(300000, () => upstream.destroy())
        upstream.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: 'Vibe 服务暂不可用' }))
          } else res.destroy()
        })
        res.on('close', () => {
          if (!res.writableEnded) upstream.destroy()
        })
        req.pipe(upstream)
      },
    }),
  )
}
