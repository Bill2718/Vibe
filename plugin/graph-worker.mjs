import { handleDirectory, syncDirectory } from './graph-sync.mjs'
import { BatchError } from './graph-batches.mjs'
import { trackBuild, buildDeadline } from './graph-progress.mjs'
import { graphDiagnostics, GraphGitError } from './graph-diagnostics.mjs'
import { approval } from './graph-session.mjs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { buildGraph, graphRuntime, readGraphWorkerConfig } from './graph-build.mjs'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const reportInterval = 5000

// This is a public system-member snapshot. Never spread local diagnostics into it.
export function graphSummary(data, now = Date.now()) {
  const { stage, batch, git, commands, tasks = [] } = data
  const seconds = ms => Math.max(0, Math.floor(ms / 1000))
  const estimate = stage === 'analysis' && batch ? batch.eta : git?.eta
  return {
    phase: stage, elapsed: Math.max(0, now - data.start), idle: seconds(now - data.progressAt),
    tools: data.tools, replies: data.replies, files: data.files,
    running: commands.filter(c => c.tool && !c.task && !c.end).length,
    tasks: tasks.filter(t => !t.end).length,
    timeout: data.deadline && seconds(data.deadline - now),
    eta: estimate > now ? seconds(estimate - now) : undefined,
    git: git && { percent: git.percent, count: git.count, total: git.total },
    batch: batch && { total: batch.total, files: batch.files, done: batch.done, batches: batch.batches, reused: batch.reused },
  }
}

export function createGraphWorker({ home, graphAgent, getTarget, sessions, fetchApi = fetch, build = buildGraph }) {
  const diagnostics = graphDiagnostics()
  const history = new Map()
  function remember(key, cookie, tracker) {
    if (sessions.get(key) !== cookie) return
    const jobs = history.get(key)?.cookie === cookie ? history.get(key).jobs : []
    const keep = jobs.filter(j => j.id !== tracker.data.id && !(j.sid === tracker.data.sid && j.trigger === 'probe'))
    history.set(key, { cookie, jobs: [tracker.data, ...keep].slice(0, 10) })
  }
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

  async function execute(target, key, cookie, system, directory, config, job, model) {
    const sid = system.id
    const tracker = trackBuild({ system, job, model })
    remember(key, cookie, tracker)
    const controller = new AbortController()
    active = { target, key, cookie, controller, sid, tracker }
    const signal = controller.signal
    const base = { sid, lease: job.lease }
    const step = async (name, payload) => {
      const attempts = ['progress', 'upload'].includes(name) ? 3 : 1
      for (let attempt = 1; ; attempt++) {
        try {
          const request = () => api(
            target,
            cookie,
            'graph-agent/jobs/' + job.id + '/' + name,
            name === 'progress' ? { ...base, stage, summary: graphSummary(tracker.data) } : { ...base, ...payload },
            signal,
          )
          const response = ['upload', 'complete'].includes(name)
            ? await tracker.trace('POST /vibe/api/graph-agent/jobs/' + job.id + '/' + name, request)
            : await request()
          tracker.contact(true)
          return response
        } catch (error) {
          tracker.contact(false)
          if (attempt >= attempts || signal.aborted || (error.status && error.status < 500)) throw error
          await delay(1000 * attempt, undefined, { signal })
        }
      }
    }
    let stage = 'sync'
    let renewing = false
    let committed = false
    const stillAuthorized = () => getTarget()?.origin === target.origin && sessions.get(key) === cookie
    const watchdog = buildDeadline(tracker.data)
    const deadline = watchdog.signal
    const monitor = setInterval(() => watchdog.check(), 5000)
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
    }, reportInterval)
    try {
      const runtime = await graphRuntime(config, undefined, tracker)
      signal.throwIfAborted()
      await build({
        directory: join(directory, job.repos?.length > 1 ? 'joint-' + createHash('sha256').update(job.repos.map(r => r.bindingId).sort().join()).digest('hex') : job.repo.bindingId),
        job,
        runner: {
          command: runtime.command, args: config.args, version: config.version,
          ...(config.builtin ? { native: true, model, inventory: runtime.inventory } : {}),
        },
        graphAgent, tracker,
        signal: AbortSignal.any([signal, deadline]),
        progress: async (next) => {
          if (!stillAuthorized()) throw new Error('登录或服务已更改')
          tracker.stage(next)
          watchdog.check()
          stage = next
          await tracker.trace('POST /vibe/api/graph-agent/jobs/' + job.id + '/progress', () => step('progress', { stage }))
        },
        publish: async (payload) => {
          if (!stillAuthorized()) throw new Error('登录或服务已更改')
          deadline.throwIfAborted()
          if (!payload.unchanged) {
            tracker.activity('上传业务图谱，共 ' + payload.graph.nodes.length + ' 个节点')
            await step('upload', payload)
            tracker.activity('服务端校验通过，正在发布')
          }
          deadline.throwIfAborted()
          const result = await step('complete', { unchanged: !!payload.unchanged })
          committed = true
          tracker.finish('succeeded', payload.unchanged ? '代码无变化，沿用已有版本' : '已发布 V' + result.version)
          return result
        },
      })
    } catch (error) {
      const detail = deadline.aborted ? (tracker.data.deadline === tracker.data.cap ? '已到建库总时限' : '长时间没有有效进展，建库已超时') + '，请重新发起以复用有效断点'
        : error.cause instanceof BatchError ? error.cause.message
        : error.cause instanceof GraphGitError ? error.cause.message.split(' · 命令 ')[0]
        : error.cause?.name === 'TimeoutError' ? '建库超时，请检查当前步骤后重试'
        : error.reason === 'model' ? '分析未完成，请检查桌面模型、工具权限和 UA 产物'
        : error.reason === 'validation' ? '图谱校验未通过，请检查分析结果和仓库版本'
        : tracker.data.stage === 'prepare' ? '环境准备失败，请重新检查本机 Node.js 和 UA'
        : '建库未完成，请检查连接及系统知识库更新记录'
      tracker.finish(signal.aborted ? 'stopped' : 'failed', signal.aborted ? '已停止，任务被取消或执行授权失效' : detail)
      if (stillAuthorized() && !committed && !signal.aborted) {
        if (error.cause instanceof GraphGitError)
          await diagnostics.save(directory, job.id, error.cause).catch(() => {})
        await step('fail', { reason: error.reason ?? 'unknown' }).catch(() => {})
      }
    } finally {
      clearInterval(monitor)
      clearInterval(timer)
      active = null
    }
  }

  // A repository analysis can run for hours. Continue polling directory jobs meanwhile.
  let pollingLocal = false
  async function kick() {
    if (running && pollingLocal) return
    const target = getTarget()
    if (!target || !sessions.size) return
    const repository = !running
    if (repository) running = true
    else pollingLocal = true
    try {
      const config = repository && await readGraphWorkerConfig(home).catch(() => null)
      if (!config && !existsSync(join(home, 'graph-directories'))) return
      for (const [key, cookie] of sessions) {
        const member = await api(target, cookie, 'me').catch(() => null)
        if (!member || sessions.get(key) !== cookie || getTarget()?.origin !== target.origin) continue
        const request = (path, body) => {
          if (sessions.get(key) !== cookie || getTarget()?.origin !== target.origin) throw Error('登录已变更')
          return api(target, cookie, path, body)
        }
        for (const system of member.systems) {
          if (system.enabled && system.graphOwner && system.graphMode === 'local')
            await syncDirectory(home, target.origin, member.user.id, system, request).catch(() => {})
        }
        if (!config) continue
        for (const system of member.systems) {
          const sid = system.id
          if (
            !system.enabled ||
            !system.graphOwner ||
            system.graphMode === 'local' ||
            (config.builtin && !system.graphRunner) ||
            (config.systems && !config.systems.includes(sid))
          )
            continue
          const directory = workPath(target, member.user.id, sid)
          const bindingId = system.repo?.bindingId
          if (!uuid.test(bindingId)) continue
          const payload = { sid }
          const pending = history.get(key)?.cookie === cookie && history.get(key).jobs.find(
            item => item.sid === sid && item.status === 'queued' && !item.remote)
          const request = async (name, body) => {
            if (!pending) return api(target, cookie, 'graph-agent/' + name, body)
            const row = { text: 'POST /vibe/api/graph-agent/' + name, time: Date.now(), stage: 'prepare' }
            pending.commands.unshift(row)
            pending.commands.length = Math.min(30, pending.commands.length)
            try {
              const result = await api(target, cookie, 'graph-agent/' + name, body)
              row.outcome = 'ok'
              return result
            } catch (error) {
              row.outcome = 'error'
              row.code = error.status
              throw error
            } finally { row.end = Date.now() }
          }
          try {
            const model = config.builtin ? graphAgent.selection() : null
            if (model && !(await approval(home, target, member.user.id, system, model).valid())) continue
            await request('heartbeat', payload)
            const { job } = await request('claim', { ...payload, multiRepository: true })
            if (pending) delete pending.queueError
            if (
              job &&
              Number.isSafeInteger(job.id) &&
              uuid.test(job.lease) &&
              job.repo?.bindingId === bindingId &&
              JSON.stringify(job.repos?.map(r => r.bindingId) ?? [bindingId]) === JSON.stringify(system.repos?.map(r => r.bindingId) ?? [bindingId])
            )
              await execute(target, key, cookie, system, directory, config, job, model)
          } catch {
            if (pending) pending.queueError = pending.commands[0]?.outcome === 'error'
              ? '领取任务失败，请检查服务连接和登录。插件将自动重试。'
              : '尚未领取任务，请检查桌面模型及授权。'
          }
        }
      }
    } catch {
      // An invalid or absent optional local runner configuration cannot affect DSH.
    } finally {
      if (repository) running = false
      else pollingLocal = false
    }
  }

  return {
    kick,
    directory(req, res, key, sid) {
      const target = getTarget(), cookie = sessions.get(key)
      return handleDirectory(req, res, {
        home, sid, origin: target.origin, kick,
        request: cookie && ((path, body) => {
          if (sessions.get(key) !== cookie || getTarget()?.origin !== target.origin) throw Error('登录已变更')
          return api(target, cookie, path, body)
        }),
      })
    },
    snapshot(key) {
      const item = history.get(key)
      return item && item.cookie === sessions.get(key) ? item.jobs : []
    },
    checking(key, cookie, system, preflight) {
      const tracker = trackBuild({ system, job: { id: -system.id, trigger: 'probe', repos: system.repos } })
      tracker.data.steps[0].label = preflight ? '检查建库环境' : '检查桌面模型'
      tracker.activity(preflight ? '正在检查运行环境和远程分支' : '正在验证原生会话，尚未下载源码')
      remember(key, cookie, tracker)
      return tracker
    },
    queued(key, cookie, sid, job) {
      if (job.status !== 'queued' || !Number.isSafeInteger(job.id)) return
      if (history.get(key)?.jobs.some(item => item.id === job.id)) return
      const tracker = trackBuild({ system: { id: sid }, job })
      tracker.data.status = 'queued'
      tracker.data.steps[0].start = undefined
      tracker.data.events = []
      tracker.activity('任务已提交，等待桌面端领取')
      remember(key, cookie, tracker)
    },
    cancelled(key, sid) {
      const pending = history.get(key)?.jobs.find(job => job.sid === sid && job.status === 'queued')
      if (pending) Object.assign(pending, { status: 'stopped', end: Date.now(), message: '已取消排队' })
      if (active?.key === key && active.sid === sid) {
        active.tracker.finish('stopped', '任务已取消')
        active.controller.abort()
      }
    },
    async annotate(target, uid, sid, data, key, cookie) {
      if (data.mode === 'local' || data.job?.mode === 'local') return
      await diagnostics.annotate(workPath(target, uid, sid), data)
      const job = data.job
      if (!job || sessions.get(key) !== cookie || String(data.ownerId) !== String(uid)) return
      if (job.status === 'queued') this.queued(key, cookie, Number(sid), job)
      // A queued task may have been picked up or cancelled on another desktop.
      const pending = this.snapshot(key).find(item => item.id === job.id && item.status === 'queued')
      if (!pending) return
      pending.contact = Date.now()
      if (job.status === 'running') {
        pending.remote = true
        pending.events = [{ time: pending.contact, text: '服务端进度 · ' + job.stage }]
      } else if (['succeeded', 'failed', 'cancelled'].includes(job.status)) {
        pending.end = pending.contact
        pending.status = job.status === 'cancelled' ? 'stopped' : job.status
        pending.message = job.stage
        pending.events.unshift({ time: pending.end, text: job.stage })
      }
    },
    invalidate() {
      for (const [key, item] of history) if (sessions.get(key) !== item.cookie) history.delete(key)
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
