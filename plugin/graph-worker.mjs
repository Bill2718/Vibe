import { handleDirectory, syncDirectory } from './graph-sync.mjs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Poll for explicit user requests only. Reading the files requires a claimed job.
export function createGraphWorker({ home, getTarget, sessions, fetchApi = fetch }) {
  const controller = new AbortController()
  let running = false
  let requested = false

  async function api(target, cookie, path, body, signal) {
    const headers = { cookie }
    if (body !== undefined) {
      headers.origin = target.origin
      headers['x-vibe'] = '1'
      headers['content-type'] = 'application/json'
    }
    const timeout = AbortSignal.timeout(45_000)
    const result = await fetchApi(new URL('/vibe/api/' + path, target), {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    })
    if (!result.ok) throw Object.assign(new Error('当前无法同步知识库'), { status: result.status })
    return result.json()
  }

  function requester(target, key, cookie) {
    return async (path, body) => {
      if (sessions.get(key) !== cookie || getTarget()?.origin !== target.origin) throw Error('登录已变更')
      return api(target, cookie, path, body, controller.signal)
    }
  }

  async function kick() {
    if (running) { requested = true; return }
    const target = getTarget()
    if (!target || !sessions.size || controller.signal.aborted || !existsSync(join(home, 'graph-directories'))) return
    running = true
    try {
      for (const [key, cookie] of sessions) {
        const request = requester(target, key, cookie)
        const member = await request('me').catch(() => null)
        for (const system of member?.systems ?? []) {
          if (!system.enabled || !system.graphOwner || !system.graphDirectoryBinding) continue
          // One unavailable system must not block the remaining directories.
          await syncDirectory(home, target.origin, member.user.id, system, request).catch(() => {})
        }
      }
    } finally {
      running = false
      if (requested) { requested = false; void kick() }
    }
  }

  return {
    kick,
    directory(req, res, key, sid) {
      const target = getTarget(), cookie = sessions.get(key)
      return handleDirectory(req, res, {
        home, sid, origin: target.origin, kick,
        request: cookie && requester(target, key, cookie),
      })
    },
    stop() { controller.abort() },
  }
}
