import { toolDisplay } from './graph-commands.mjs'
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Server runnerEnabled also covers old CLI deployments. Require a local
// confirmation for this account, repository set and desktop model.
export function approval(home, target, uid, system, selection) {
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const dir = join(home, 'graph-approvals')
  const file = join(dir, digest([target.origin, uid, system.id]))
  const key = digest([(system.repos ?? [system.repo]).map(r => r.bindingId).sort(), selection.provider, selection.model])
  return {
    valid: async () => (await readFile(file, 'utf8').catch(() => '')) === key,
    save: async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(file, key, { mode: 0o600 })
    },
  }
}

export function graphSessions(ctx) {
  const service = name => ctx.get(name)
  function selection() {
    const current = service('agentDefaultModel')?.currentSelection()
    if (!service('agents')?.create || !current?.provider || !current.model)
      throw Error('请在桌面端选择可用的默认模型')
    const { provider, model, reasoningEffort } = current
    return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
  }

  async function run({ cwd, text, signal, model, onEvent, begin, probe = false }) {
    signal.throwIfAborted()
    const current = selection()
    if (current.provider !== model.provider || current.model !== model.model)
      throw Error('桌面模型已变更，请重新确认')
    const sessionId = 'session-' + randomUUID()
    const presets = service('agentPresets')
    const preset = presets && (await presets.resolve()).id
    signal.throwIfAborted()
    const handle = await service('agents').create({
      sessionId, meta: preset ? { cwd, agentPreset: preset } : { cwd }, agentOptions: { ...model },
      setup: async agentCtx => {
        if (preset) await presets.mount(agentCtx, preset)
      },
    })
    const { agent } = handle
    const cancel = () => agent.cancel({ kind: 'user' })
    signal.addEventListener('abort', cancel, { once: true })
    const calls = new Map()
    let unguard, stopEvents
    try {
      signal.throwIfAborted()
      await agent.whenIdle()
      signal.throwIfAborted()
      const session = agent.session
      if (session.id !== sessionId || session.header.cwd !== cwd) throw Error('建库会话目录不匹配')
      unguard = service('tools').guard(exec => {
        if (exec.agent?.session?.id !== sessionId) return
        if (probe) return '模型检查不允许使用工具'
        onEvent?.('tool/start', exec.name)
        if (begin && exec.callId && !calls.has(exec.callId))
          calls.set(exec.callId, begin(toolDisplay(exec.name, exec.arguments)))
        if (/^(vibe_|schedule_|web_|plugin_manager|send_message|ask_user_question)/.test(exec.name))
          return '建库会话仅用于本地分析'
      })
      if (!probe) service('permissionPresets')?.set(session, 'workspace-write')
      const first = session.seq
      if (onEvent && ctx.on) stopEvents = ctx.on('session/event', (owner, event) => {
        if (owner !== session) return
        if (event.type === 'tool/result') {
          const result = event.data?.message
          const id = result?.toolCallId
          calls.get(id)?.(result?.isError || event.data?.error ? 'error' : 'ok')
          calls.delete(id)
        }
        onEvent(event.type)
      })
      agent.followup({
        id: randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text }],
      })
      await agent.whenIdle()
      signal.throwIfAborted()
      const children = service('subagents')
      while (await children?.waitForTreeWork?.(agent)) {
        signal.throwIfAborted()
        await agent.whenIdle()
      }
      signal.throwIfAborted()
      let answer = '', reason
      for (let i = first; i < session.seq; i++) {
        const event = session.eventAt(i)
        if (event.type === 'turn/start') { answer = ''; reason = undefined }
        if (event.type === 'assistant/message')
          answer = event.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('')
        if (event.type === 'turn/end') reason = event.data.reason?.kind
      }
      if (reason !== 'completed') throw Error('建库会话未完成')
      return answer.trim()
    } finally {
      for (const finish of calls.values()) finish('stopped')
      if (typeof stopEvents === 'function') stopEvents()
      signal.removeEventListener('abort', cancel)
      try { await handle.dispose() } finally { if (typeof unguard === 'function') unguard() }
    }
  }
  return { selection, run }
}
