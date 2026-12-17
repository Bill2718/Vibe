import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { loadBinding, readLocalGraph, saveBinding } from './graph-directory.mjs'

const localErrors = new Set(['missing', 'invalid', 'unstable', 'mismatch', 'partial', 'unsafe'])

// This route terminates in the desktop process. Never proxy directory paths to Vibe.
export async function handleDirectory(req, res, { home, sid, origin, request, kick }) {
  const send = (status, value) => res.writeHead(status, {
    'content-type': 'application/json', 'cache-control': 'no-store',
  }).end(JSON.stringify(value))
  if (!request || req.method !== 'POST' || req.headers['x-vibe'] !== '1')
    return send(403, { error: '请在管理员 DSH 桌面端操作' })
  try {
    let text = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      text += part
      if (text.length > 16384) return send(413, { error: '目录路径过长' })
    }
    const { action, directory, modeRevision } = JSON.parse(text)
    if (!['read', 'check', 'save'].includes(action)) return send(400, { error: '未知目录操作' })
    const { user, systems } = await request('me')
    const system = systems.find(item => item.id === sid)
    if (!system?.enabled || !system.graphOwner || !system.roles.some(role => role !== 'req'))
      return send(403, { error: '仅指定知识库管理员可以配置目录' })
    const scope = [home, origin, user.id, sid]
    if (action === 'read') {
      const path = await loadBinding(...scope, system.graphDirectoryBinding)
      return send(200, { directory: path, bound: !!path })
    }
    const local = await readLocalGraph(directory)
    if (action === 'save') {
      const binding = randomUUID()
      await saveBinding(...scope, binding, local.directory)
      await request('systems/' + sid + '/graph/mode', { mode: 'local', binding, modeRevision })
      void kick()
    }
    return send(200, {
      directory: local.directory, bound: action === 'save',
      domains: local.graph.nodes.filter(node => node.type === 'domain').length,
      flows: local.graph.nodes.filter(node => node.type === 'flow').length,
    })
  } catch (error) {
    if (localErrors.has(error.code)) return send(422, { error: error.message })
    return send(error.status || 500, { error: error.status === 409 ? '配置已变化或有任务正在执行，请刷新后重试'
      : error.status === 403 ? '管理员授权已失效' : '无法配置本地目录，请检查桌面权限、登录和服务连接' })
  }
}

export async function syncDirectory(home, origin, uid, system, request) {
  const sid = system.id, binding = system.graphDirectoryBinding
  const directory = await loadBinding(home, origin, uid, sid, binding)
  if (!directory) return
  const { job } = await request('graph-agent/claim', { sid, binding })
  if (!job) return
  const step = async (name, body) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request('graph-agent/jobs/' + job.id + '/' + name, { sid, binding, lease: job.lease, ...body })
      } catch (error) {
        if (attempt >= 2 || error.status < 500) throw error
        await wait(1000 * (attempt + 1))
      }
    }
  }
  try {
    await step('progress', { stage: 'validate' })
    const { digest, graph, sha } = await readLocalGraph(directory)
    const unchanged = job.digest === digest
    if (!unchanged) {
      await step('progress', { stage: 'upload' })
      await step('upload', { graph, sha, digest })
    }
    await step('complete', { unchanged, digest })
  } catch (error) {
    const reason = localErrors.has(error.code) ? error.code : error.status === 422 ? 'validation' : 'unknown'
    await step('fail', { reason })
  }
}
