import { handleGit } from './local-git.mjs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'

export const name = 'vibe-workbench'
const desktop =
  !process.env.VIBE_HOME &&
  [join(homedir(), '.dsh'), process.env.DSH_HOME].some(
    (home) => home && process.cwd() === join(home, 'profiles/desktop'),
  )
const analysis = process.env.VIBE_ANALYSIS === '1'
const native = process.env.VIBE_SESSIONS === '1' || (desktop && analysis && process.env.VIBE_SESSIONS !== '0')
export const inject = [
  ...new Set([
    ...(native ? (desktop ? ['tools', 'llm'] : ['tools']) : []),
    ...(analysis
      ? desktop
        ? ['webServer', 'skills', 'llm', 'tools']
        : ['webServer', 'skills']
      : ['webServer']),
  ]),
]

function serverUrl() {
  let configured = process.env.VIBE_SERVER_URL
  if (!configured && desktop) {
    try {
      configured = readFileSync(join(process.cwd(), '.vibe', 'server-url'), 'utf8').trim()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const port = Number(desktop ? 4691 : process.env.VIBE_PORT || 4671)
  const url = new URL(configured || 'http://127.0.0.1:' + port)
  if (
    ![url.origin, url.origin + '/'].includes(configured || url.origin) ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
  )
    throw new Error('VIBE_SERVER_URL 应为 HTTPS 源地址，或本机 HTTP 地址')
  return url
}

export async function apply(ctx) {
  const target = serverUrl()
  const connect = target.protocol === 'https:' ? https : http
  const scopedCookie = 'vibe_' + createHash('sha256').update(target.origin).digest('hex').slice(0, 16) + '='
  const fallbackCookie = target.hostname === '127.0.0.1' ? 'vibe_' + target.port + '=' : null
  const isVibeCookie = (value) =>
    value.startsWith(scopedCookie) || (fallbackCookie && value.startsWith(fallbackCookie))
  if (analysis) {
    const { installRequirement } = await import('./requirement.mjs')
    if (desktop) {
      const { installDevelopment } = await import('./development.mjs')
      installDevelopment(ctx)
    }
    installRequirement(ctx, desktop && join(process.cwd(), '.vibe'))
  }
  // Desktop forwards its own session cookie. Keep the corresponding Vibe
  // session in memory and forward it only to the administrator-configured origin.
  const sessions = new Map()
  const bind =
    native &&
    (await import('./session.mjs')).installSessions(
      ctx,
      target.origin,
      join(process.env.VIBE_HOME || process.cwd(), '.vibe'),
      desktop ? sessions : null,
    )
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/vibe',
      handler(req, res) {
        const port = desktop ? req.socket.localPort : Number(process.env.VIBE_WEB_PORT || 4670)
        const host = '127.0.0.1:' + port
        const cookies = (req.headers.cookie || '').split(';').map((value) => value.trim())
        const browserCookie = cookies.find(isVibeCookie)
        const desktopCookie = cookies.filter(Boolean).join(';')
        const key =
          desktop && !req.headers.origin && !req.headers['sec-fetch-site'] && desktopCookie && !browserCookie
            ? createHash('sha256').update(desktopCookie).digest('hex')
            : null
        const read = ['GET', 'HEAD'].includes(req.method)
        if (req.headers.host !== host || (!read && req.headers.origin !== 'http://' + host && !key)) {
          res.writeHead(403).end()
          return
        }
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
            '/vibe/api/design-session',
            '/vibe/api/development-session',
          ].includes(req.url)
        )
          return bind(req, res, session)
        if (session) headers.cookie = session
        const local = desktop ? !!key : process.env.VIBE_LOCAL_GIT === '1' && !!process.env.VIBE_GIT_HOME
        if (local) headers['x-vibe-local-git'] = '1'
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
            if (bind && req.url === '/vibe/api/me') reply.headers['x-vibe-sessions'] = '1'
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
