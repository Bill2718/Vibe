import { graphSessions } from './graph-session.mjs'
import { handleGraphEnvironment } from './graph-environment.mjs'
import { handleDelivery } from './delivery.mjs'
import { handleGit } from './local-git.mjs'
import { createGraphWorker } from './graph-worker.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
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
  ...new Set([
    ...(native ? (desktop ? ['tools', 'llm'] : ['tools']) : []),
    ...(analysis
      ? desktop
        ? ['webServer', 'skills', 'llm', 'tools']
        : ['webServer', 'skills']
      : ['webServer']),
  ]),
]

export async function apply(ctx) {
  const home = join(process.env.VIBE_HOME || process.cwd(), '.vibe')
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
  const config = connection(home, desktop, () => {
    sessions.clear()
    graphWorker?.invalidate()
  })
  const graphAgent = desktop ? graphSessions(ctx) : null
  const graphWorker = desktop ? createGraphWorker({ home, graphAgent, getTarget: () => config.target, sessions }) : null
  if (graphWorker) ctx.effect(() => {
    const timer = setInterval(graphWorker.kick, 60_000)
    timer.unref()
    return () => {
      clearInterval(timer)
      graphWorker.stop()
    }
  })
  const bind =
    native &&
    (await import('./session.mjs')).installSessions(
      ctx,
      () => config.target?.origin,
      home,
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
        if (req.url === '/vibe/_graph-progress.css' && req.method === 'GET')
          return res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-cache' })
            .end(readFileSync(new URL('./graph-progress.css', import.meta.url)))
        if (req.url === '/vibe/_graph-progress') {
          const jobs = key && req.method === 'GET' ? graphWorker.snapshot(key) : []
          return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            .end(JSON.stringify({ jobs }))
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
            '/vibe/api/design-session',
            '/vibe/api/development-session',
            '/vibe/api/testing-session',
            '/vibe/api/testing-session/report',
          ].includes(req.url)
        )
          return bind(req, res, session)
        if (session) headers.cookie = session
        const local = desktop ? !!key : process.env.VIBE_LOCAL_GIT === '1' && !!process.env.VIBE_GIT_HOME
        if (local) headers['x-vibe-local-git'] = '1'
        const directory = /^\/vibe\/api\/systems\/([1-9]\d*)\/local\/graph-directory$/.exec(req.url)
        if (directory) {
          if (desktop && key && session) return graphWorker.directory(req, res, key, Number(directory[1]))
          return res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: '请从 DSH 桌面端配置本地目录' }))
        }
        const environment = /^\/vibe\/api\/systems\/([1-9]\d*)\/local\/graph-environment$/.exec(req.url)
        if (environment && desktop && key) return handleGraphEnvironment(req, res, {
          home, graphAgent, target, session, sid: Number(environment[1]), kick: graphWorker.kick,
          checking: (system, preflight) => graphWorker.checking(key, session, system, preflight),
        })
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
              graphWorker?.invalidate()
              void graphWorker?.kick()
              delete reply.headers['set-cookie']
            }
            const action = /^\/vibe\/api\/systems\/(\d+)\/graph\/(initialize|update|rebuild|owner|cancel)$/.exec(req.url)
            if (graphWorker && key && session && reply.statusCode === 200 && req.method === 'POST' && action) {
              if (action[2] === 'cancel') graphWorker.cancelled(key, Number(action[1]))
              else {
                void graphWorker.kick()
                if (['initialize', 'rebuild'].includes(action[2]) && !reply.headers['content-encoding']) {
                  void sendGraphStatus(reply, res, job => graphWorker.queued(key, session, Number(action[1]), job))
                  return
                }
              }
            }
            // Report the local handler's decision even if a gateway strips the upstream request header.
            if (desktop && req.url === '/vibe/api/me')
              reply.headers['x-vibe-desktop-session'] = key && session ? 'ready' : 'missing'
            if (bind && req.url === '/vibe/api/me') reply.headers['x-vibe-sessions'] = '1'
            if (bind && desktop && req.url === '/vibe/api/me') reply.headers['x-vibe-development'] = '1'
            // The upstream authenticates X-Vibe-User before returning graph status.
            // Only augment successful local desktop reads, never the server's records.
            const graph = /^\/vibe\/api\/systems\/([1-9]\d*)\/graph(?:\/jobs(?:\/\d+)?)?$/.exec(req.url)
            const uid = headers['x-vibe-user']
            if (graph && graphWorker && key && session && /^[1-9]\d*$/.test(uid) &&
                req.method === 'GET' && reply.statusCode === 200 && !reply.headers['content-encoding']) {
              void sendGraphStatus(reply, res, data => graphWorker.annotate(target, uid, graph[1], data, key, session))
              return
            }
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

async function sendGraphStatus(reply, res, annotate) {
  try {
    const chunks = []
    for await (const chunk of reply) chunks.push(chunk)
    let body = Buffer.concat(chunks)
    try {
      const data = JSON.parse(body)
      await annotate(data)
      body = Buffer.from(JSON.stringify(data))
    } catch {
      // Preserve the original status when a local diagnostic is unavailable.
    }
    const headers = { ...reply.headers, 'cache-control': 'no-store', 'content-length': body.length }
    delete headers['transfer-encoding']
    delete headers.etag
    res.writeHead(200, headers).end(body)
  } catch {
    res.destroy()
  }
}
