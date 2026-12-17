import { toolName, toolCommand } from './graph-commands.mjs'

// Scope by creator and activation, not cwd. Concurrent runs can have identical call IDs.
export function observeTools(ctx, root, begin, onEvent) {
  const owners = new Map()
  const disposers = []
  let serial = 0
  const next = () => begin?.nextTask?.() ?? ++serial
  const owner = task => ({ task, calls: new Map(), jobs: new Map() })
  owners.set(root.id, owner(0))
  function start(parent, data) {
    if (!begin || !data?.name) return
    const id = data.callId
    if (id != null && parent.calls.has(id)) return
    let args = data.arguments
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { args = null }
    }
    const name = toolName(data.name)
    const command = toolCommand(name, args)
    const text = command ? name + ' · ' + command : 'DSH · ' + name + '（未提供命令）'
    const finish = begin(text, { tool: name, command, owner: parent.task })
    parent.calls.set(id ?? Symbol(), { finish, name, command })
    onEvent?.('tool/start', name)
  }
  function close(parent, outcome) {
    for (const call of parent.calls.values()) call.finish(outcome)
    for (const end of parent.jobs.values()) end(outcome)
    parent.end?.(outcome)
  }
  function listen(type, fn) {
    if (ctx.on) disposers.push(ctx.on(type, fn))
  }
  listen('subagent/start', info => {
    const parent = owners.get(info?.parentSessionId)
    if (!parent || !info.id || owners.has(info.id)) return
    const child = owner(next())
    child.run = info.runId
    child.end = begin?.('子任务 ' + child.task, { task: child.task, kind:'agent', owner: parent.task })
    owners.set(info.id, child)
  })
  listen('subagent/end', info => {
    const child = owners.get(info?.id)
    if (!child?.task || child.run !== info.runId) return
    const outcome = info.stopReason === 'completed' ? 'ok' : info.stopReason === 'aborted' ? 'stopped' : 'error'
    child.end?.(outcome)
    child.end = null
    close(child, 'unknown')
    owners.delete(info.id)
  })
  listen('session/event', (session, event) => {
    const parent = owners.get(session?.id)
    if (!parent) return
    const data = event.data || {}
    if (event.type === 'tool/call') start(parent, data)
    if (event.type === 'tool/result') {
      const id = data.message?.toolCallId
      const call = parent.calls.get(id)
      const code = data.meta?.exitCode
      call?.finish(data.message?.isError || data.error || (Number.isInteger(code) && code !== 0) ? 'error' : 'ok', code)
      parent.calls.delete(id)
    }
    if (begin && data.owner === session.id && data.jobId) {
      if (event.type === 'job/registered' && !parent.jobs.has(data.jobId)) {
        const call = parent.calls.get(data.toolCall?.callId) ?? parent.calls.get(data.toolCall?.rootCallId)
        const name = call?.name || toolName(data.kind)
        const task = next()
        const end = begin('后台作业 ' + task + ' · ' + name + (call?.command ? ' · ' + call.command : ''),
          { task, kind:'job', owner: parent.task, tool: name, command: call?.command })
        parent.jobs.set(data.jobId, end)
      }
      if (event.type === 'job/settled') {
        parent.jobs.get(data.jobId)?.(data.status === 'completed' ? 'ok' : data.status === 'killed' ? 'stopped' : 'error')
        parent.jobs.delete(data.jobId)
      }
    }
    onEvent?.(event.type)
  })
  return {
    guard(exec) {
      const parent = owners.get(exec.agent?.session?.id)
      if (parent) start(parent, exec)
    },
    dispose(aborted) {
      for (const dispose of disposers) if (typeof dispose === 'function') dispose()
      for (const parent of owners.values()) close(parent, aborted ? 'stopped' : 'unknown')
      owners.clear()
    },
  }
}
