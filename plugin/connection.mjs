import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function serviceUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  const url = URL.parse(raw)
  if (
    !url ||
    raw.length > 512 ||
    !/^https?:\/\/[^/?#@\\\s]+(?:\/vibe)?\/?$/i.test(raw) ||
    !['/', '/vibe', '/vibe/'].includes(url.pathname) ||
    url.port === '0'
  )
    throw Error('请输入完整的 HTTP 或 HTTPS 服务地址，例如 http://vibe.internal:8080')
  return new URL(url.origin)
}

// Probe only the public Vibe endpoints, never forwarding DSH or Vibe credentials.
export async function verifyService(target) {
  const signal = AbortSignal.timeout(8000)
  async function read(path, type, max) {
    const reply = await fetch(new URL(path, target), { redirect: 'error', signal, credentials: 'omit' })
    if (!reply.ok || !reply.headers.get('content-type')?.includes(type)) {
      await reply.body?.cancel()
      return ''
    }
    const chunks = []
    let size = 0
    for await (const chunk of reply.body) {
      size += chunk.length
      if (size > max) return ''
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  let ok = false, compatible = false
  try {
    const health = await read('/vibe/api/health', 'application/json', 4096)
    compatible = !!health && JSON.parse(health).workbenchProtocol === 5
    ok =
      !!health &&
      JSON.parse(health).ok === true &&
      (await read('/vibe/', 'text/html', 128 * 1024)).includes('<title>Vibe 研发管理</title>')
  } catch (error) {
    if (error instanceof SyntaxError) throw Error('未识别到 Vibe 服务，请核对地址。')
    throw Error(signal.aborted ? '连接超时，请检查网络后重试。' : '无法连接，请检查服务地址、网络和证书。')
  }
  if (!ok) throw Error('未识别到 Vibe 服务，请核对地址。')
  if (!compatible) throw Error('插件与服务版本不兼容，请先升级到配套的 Vibe 0.5 服务。')
}

export function connection(home, desktop, onChange) {
  const file = join(home, 'server-url')
  let value = process.env.VIBE_SERVER_URL?.trim()
  const managed = !!value
  if (!desktop) value ||= 'http://127.0.0.1:' + Number(process.env.VIBE_PORT || 4671)
  else if (!value) {
    try {
      value = readFileSync(file, 'utf8').trim()
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  let target = null
  if (value) {
    try {
      target = serviceUrl(value)
    } catch (e) {
      if (!desktop) throw e
    }
  }
  let saving = false
  const info = () => ({ desktop, managed, address: target?.origin ?? '', invalid: !!value && !target })
  return {
    get target() {
      return target
    },
    async handle(req, res, key) {
      const send = (status, body) =>
        res
          .writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          .end(JSON.stringify(body))
      if (req.method === 'GET') return send(200, desktop ? info() : { desktop: false })
      if (!desktop) return send(403, { error: '请在 DSH 桌面客户端中设置服务地址。' })
      if (managed) return send(403, { error: '服务地址由环境变量 VIBE_SERVER_URL 指定，请联系管理员修改。' })
      if (!key) return send(403, { error: '未识别到 DSH 桌面会话，请完全退出 DSH 后重新打开。' })
      if (req.method !== 'POST' || req.headers['x-vibe-config'] !== '1' ||
          !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
        return send(403, { error: '服务设置请求格式错误，请更新插件后重试。' })
      if (saving) return send(409, { error: '正在验证连接，请稍候。' })
      saving = true
      try {
        let data = ''
        for await (const chunk of req) {
          data += chunk
          if (data.length > 2048) return send(400, { error: '地址过长。' })
        }
        const { address, previous } = JSON.parse(data)
        if (previous !== info().address) return send(409, { error: '地址已变化，请重新打开设置。' })
        const next = serviceUrl(address)
        await verifyService(next)
        if (next.origin !== target?.origin) {
          const tmp = file + '-' + randomUUID()
          try {
            mkdirSync(home, { recursive: true, mode: 0o700 })
            writeFileSync(tmp, next.origin + '\n', { flag: 'wx', mode: 0o600 })
            renameSync(tmp, file)
          } catch {
            try {
              unlinkSync(tmp)
            } catch {}
            return send(500, { error: '无法保存地址，请检查 DSH 配置目录的写入权限。' })
          }
          target = next
          onChange()
        }
        send(200, info())
      } catch (e) {
        send(400, { error: e instanceof SyntaxError ? '请重新填写地址。' : e.message })
      } finally {
        saving = false
      }
    },
  }
}
