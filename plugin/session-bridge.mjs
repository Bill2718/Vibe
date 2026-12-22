import { randomUUID } from 'node:crypto'

// Only the authenticated desktop client can claim a prepared task. No network
// request can insert a task or provide its working directory or initial prompt.
export function createSessionBridge(sessions, endpoint, { ttl = 60_000 } = {}) {
  const pending = new Map()
  function finish(task, error) {
    if (!pending.delete(task.handle)) return
    clearTimeout(task.timer)
    if (error) Promise.resolve().then(task.cleanup).finally(() => task.reject(Error(error))).catch(() => {})
    else task.resolve(task.id)
  }
  function revoke(key) {
    for (const task of pending.values()) if (task.key === key) finish(task, 'Vibe 登录已变化，请重新启动任务')
  }
  function clear() {
    for (const task of pending.values()) finish(task, 'Vibe 连接已切换，请重新启动任务')
  }
  function open(input, cleanup) {
    return new Promise((resolve, reject) => {
      const keys = [...sessions].filter(([, cookie]) => cookie === input.cookie)
      if (keys.length !== 1 || endpoint() !== input.origin ||
          !input.sourceId || input.sourceId === input.id ||
          [...pending.values()].some(t => t.sourceId === input.sourceId)) {
        Promise.resolve().then(cleanup).finally(() => reject(Error('无法确认当前桌面会话，请从工作台重新进入'))).catch(() => {})
        return
      }
      const task = { ...input, key: keys[0][0], handle: randomUUID(), cleanup, resolve, reject }
      task.timer = setTimeout(() => finish(task, '桌面未能启动任务，请重试'), ttl)
      task.timer.unref?.()
      pending.set(task.handle, task)
    })
  }
  async function handle(req, res, key) {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    try {
      if (req.method !== 'POST' || req.headers['x-vibe-bridge'] !== '1' ||
          !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') || !key || !sessions.has(key))
        return res.writeHead(403).end(JSON.stringify({ error: '请登录 Vibe 工作台' }))
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 2048) throw Error('请求过长')
      }
      const input = JSON.parse(raw)
      const owns = task => task.key === key && task.cookie === sessions.get(key) && task.origin === endpoint()
      if (input.action === 'poll') {
        const task = [...pending.values()].find(t => owns(t) && input.sourceId === t.sourceId && !t.claimed)
        return res.end(JSON.stringify(task ? { handle: task.handle, sourceId: task.sourceId } : {}))
      }
      const task = pending.get(input.handle)
      if (!task || !owns(task) || input.sourceId !== task.sourceId)
        return res.writeHead(409).end(JSON.stringify({ error: '任务已过期，请重试' }))
      if (input.action === 'claim') {
        if (typeof input.claim !== 'string' || !/^[0-9a-f-]{36}$/.test(input.claim) ||
            (task.claimed && task.claimed !== input.claim))
          return res.writeHead(409).end(JSON.stringify({ error: '任务已被认领' }))
        task.claimed = input.claim
        return res.end(JSON.stringify({ id: task.id, root: task.root, prompt: task.prompt }))
      }
      if (input.action === 'finish' && task.claimed && task.claimed === input.claim) {
        finish(task, input.ok === true ? null : 'DSH 无法启动任务，请在正确工作区重试')
        return res.end(JSON.stringify({ ok: true }))
      }
      throw Error('无效的任务操作')
    } catch {
      res.writeHead(400).end(JSON.stringify({ error: '无效的任务请求' }))
    }
  }
  return { open, handle, clear, revoke }
}
