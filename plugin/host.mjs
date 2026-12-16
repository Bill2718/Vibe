import { request } from 'node:http'
export const name = 'vibe-workbench'
export const inject = ['webServer']
export function apply(ctx) {
  const port = Number(process.env.VIBE_PORT || 4671)
  const host = '127.0.0.1:' + (process.env.VIBE_WEB_PORT || 4670)
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/vibe',
      handler(req, res) {
        if (req.headers.host !== host || (req.method !== 'GET' && req.headers.origin !== 'http://' + host)) {
          res.writeHead(403).end()
          return
        }
        const upstream = request(
          {
            host: '127.0.0.1',
            port,
            method: req.method,
            path: req.url,
            headers: {
              host: '127.0.0.1:' + port,
              'content-type': req.headers['content-type'] || '',
              cookie: req.headers.cookie || '',
              'x-vibe-user': req.headers['x-vibe-user'] || '',
              'x-vibe': req.headers['x-vibe'] || '',
              origin: 'http://' + host,
            },
          },
          (reply) => {
            res.writeHead(reply.statusCode, reply.headers)
            reply.pipe(res)
          },
        )
        upstream.on('error', () => {
          if (!res.headersSent) res.writeHead(502)
          res.end('Vibe 服务暂不可用')
        })
        req.pipe(upstream)
      },
    }),
  )
}
