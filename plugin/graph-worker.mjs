import { graphDiagnostics, GraphGitError } from './graph-diagnostics.mjs'
import { approval } from './graph-session.mjs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildGraph, graphRuntime, readGraphWorkerConfig } from './graph-build.mjs'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const clock = 60_000

export function createGraphWorker({ home, graphAgent, getTarget, sessions, fetchApi = fetch, build = buildGraph }) {
  const diagnostics = graphDiagnostics()
  let active = null
  let running = false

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
    if (!result.ok) throw Object.assign(new Error('当前无法执行建库任务'), { status: result.status })
    return result.json()
  }

  const workPath = (target, uid, sid) =>
    join(
      home,
      'graph-worker',
      createHash('sha256').update(target.origin).digest('hex').slice(0, 24),
      String(uid),
      String(sid),
    )

  async function execute(target, key, cookie, sid, directory, config, job, model) {
    const controller = new AbortController()
    active = { target, key, cookie, controller }
    const signal = controller.signal
    const base = { sid, lease: job.lease }
    const step = async (name, payload) => {
      const attempts = ['progress', 'upload'].includes(name) ? 3 : 1
      for (let attempt = 1; ; attempt++) {
        try {
          return await api(
            target,
            cookie,
            'graph-agent/jobs/' + job.id + '/' + name,
            { ...base, ...payload },
            signal,
          )
        } catch (error) {
          if (attempt >= attempts || signal.aborted || (error.status && error.status < 500)) throw error
          await delay(1000 * attempt, undefined, { signal })
        }
      }
    }
    let stage = 'sync'
    let renewing = false
    let committed = false
    const stillAuthorized = () => getTarget()?.origin === target.origin && sessions.get(key) === cookie
    const timer = setInterval(async () => {
      if (!stillAuthorized()) return controller.abort()
      if (renewing || committed) return
      renewing = true
      try {
        await step('progress', { stage })
      } catch (error) {
        if ([401, 403, 404, 409, 410].includes(error.status)) controller.abort()
      } finally {
        renewing = false
      }
    }, clock)
    try {
      const runtime = await graphRuntime(config)
      signal.throwIfAborted()
      await build({
        directory: join(directory, job.repos?.length > 1 ? 'joint-' + createHash('sha256').update(job.repos.map(r => r.bindingId).sort().join()).digest('hex') : job.repo.bindingId),
        job,
        runner: {
          command: runtime.command, args: config.args, version: config.version,
          ...(config.builtin ? { native: true, model } : {}),
        },
        graphAgent,
        signal: AbortSignal.any([signal, AbortSignal.timeout(90 * 60_000)]),
        progress: async (next) => {
          if (!stillAuthorized()) throw new Error('登录或服务已更改')
          stage = next
          await step('progress', { stage })
        },
        publish: async (payload) => {
          if (!stillAuthorized()) throw new Error('登录或服务已更改')
          if (!payload.unchanged) await step('upload', payload)
          const result = await step('complete', { unchanged: !!payload.unchanged })
          committed = true
          return result
        },
      })
    } catch (error) {
      if (stillAuthorized() && !committed && !signal.aborted) {
        if (error.cause instanceof GraphGitError)
          await diagnostics.save(directory, job.id, error.cause).catch(() => {})
        await step('fail', { reason: error.reason ?? 'unknown' }).catch(() => {})
      }
    } finally {
      clearInterval(timer)
      active = null
    }
  }

  async function kick() {
    if (running) return
    const target = getTarget()
    if (!target || !sessions.size) return
    running = true
    try {
      const config = await readGraphWorkerConfig(home)
      if (!config) return
      for (const [key, cookie] of sessions) {
        const member = await api(target, cookie, 'me').catch(() => null)
        if (!member || sessions.get(key) !== cookie || getTarget()?.origin !== target.origin) continue
        for (const system of member.systems) {
          const sid = system.id
          if (
            !system.enabled ||
            !system.graphOwner ||
            (config.builtin && !system.graphRunner) ||
            (config.systems && !config.systems.includes(sid))
          )
            continue
          const directory = workPath(target, member.user.id, sid)
          const bindingId = system.repo?.bindingId
          if (!uuid.test(bindingId)) continue
          const payload = { sid }
          try {
            const model = config.builtin ? graphAgent.selection() : null
            if (model && !(await approval(home, target, member.user.id, system, model).valid())) continue
            await api(target, cookie, 'graph-agent/heartbeat', payload)
            const { job } = await api(target, cookie, 'graph-agent/claim', { ...payload, multiRepository: true })
            if (
              job &&
              Number.isSafeInteger(job.id) &&
              uuid.test(job.lease) &&
              job.repo?.bindingId === bindingId &&
              JSON.stringify(job.repos?.map(r => r.bindingId) ?? [bindingId]) === JSON.stringify(system.repos?.map(r => r.bindingId) ?? [bindingId])
            )
              await execute(target, key, cookie, sid, directory, config, job, model)
          } catch {
            // Lease expiry and fresh login recover interrupted work.
          }
        }
      }
    } catch {
      // An invalid or absent optional local runner configuration cannot affect DSH.
    } finally {
      running = false
    }
  }

  return {
    kick,
    annotate(target, uid, sid, data) {
      return diagnostics.annotate(workPath(target, uid, sid), data)
    },
    invalidate() {
      if (
        active &&
        (getTarget()?.origin !== active.target.origin || sessions.get(active.key) !== active.cookie)
      )
        active.controller.abort()
    },
    stop() {
      active?.controller.abort()
    },
  }
}
