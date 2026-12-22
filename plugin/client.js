window.__ModuleLoader__.load({
  id: '@vibe/workbench',
  factory(require) {
    const { createElement: h, useEffect, useState } = require('react')
    function apply(ctx) {
      const open = () => window.dispatchEvent(new Event('vibe-open'))
      const settings = () => window.dispatchEvent(new Event('vibe-settings'))
      async function configuration(body) {
        const response = await fetch(
          '/vibe/_desktop',
          body
            ? {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json', 'x-vibe-config': '1' },
                body: JSON.stringify(body),
              }
            : { cache: 'no-store' },
        )
        const result = await response.json()
        if (!response.ok) throw Error(result.error || '无法读取连接配置')
        return result
      }
      function Entry() {
        const [desktop, setDesktop] = useState(false)
        useEffect(() => {
          configuration()
            .then((c) => setDesktop(c.desktop))
            .catch(() => {})
        }, [])
        return h(
          'div',
          { style: { display: 'flex', alignItems: 'center', width: '100%' } },
          h('button', { onClick: open, style: { fontWeight: 600, padding: 10, flex: 1 } }, 'Vibe 工作台'),
          desktop &&
            h(
              'button',
              {
                onClick: settings,
                title: 'Vibe 服务设置',
                'aria-label': 'Vibe 服务设置',
                style: { padding: 9, cursor: 'pointer' },
              },
              h(
                'svg',
                {
                  viewBox: '0 0 24 24',
                  width: 17,
                  height: 17,
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: 1.7,
                  strokeLinecap: 'round',
                },
                h('path', { d: 'M3 7h4m6 0h8M3 17h8m6 0h4' }),
                h('circle', { cx: 10, cy: 7, r: 3 }),
                h('circle', { cx: 14, cy: 17, r: 3 }),
              ),
            ),
        )
      }
      function Setup({ config, close, connected }) {
        const [address, setAddress] = useState(config.address)
        const [error, setError] = useState(
          config.error || (config.invalid ? '原服务地址无效，请检查配置。' : ''),
        )
        const [busy, setBusy] = useState(false)
        const [focus, setFocus] = useState(false)
        const submit = async (event) => {
          event.preventDefault()
          if (busy || config.managed) return
          setBusy(true)
          setError('')
          try {
            await configuration({ address: address.trim(), previous: config.address })
            connected()
          } catch (e) {
            setError(e.message)
            setBusy(false)
          }
        }
        const muted = { color: '#61716c', fontSize: 14, lineHeight: 1.65 }
        const button = {
          fontSize: 14,
          fontWeight: 550,
          borderRadius: 8,
          height: 40,
          padding: '0 19px',
          cursor: busy ? 'wait' : 'pointer',
        }
        return h(
          'div',
          {
            style: {
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              display: 'grid',
              placeItems: 'center',
              background: 'radial-gradient(ellipse at 85% 0%,#dcf5e8,transparent 55%),#f4f8f6',
              pointerEvents: 'auto',
              color: '#182e27',
              fontFamily: 'system-ui,sans-serif',
            },
          },
          h(
            'form',
            {
              onSubmit: submit,
              role: 'dialog',
              'aria-modal': true,
              'aria-label': 'Vibe 服务设置',
              onKeyDown: (e) => {
                if (e.key === 'Escape' && !busy) close()
              },
              style: {
                width: 480,
                maxWidth: '90vw',
                boxSizing: 'border-box',
                border: '1px solid #dce8e1',
                borderRadius: 18,
                background: '#fff',
                boxShadow: '0 14px 48px #124e3010',
                padding: '34px 38px 32px',
                textAlign: 'left',
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  fontSize: 23,
                  fontWeight: 700,
                  letterSpacing: -1,
                },
              },
              h(
                'svg',
                { width: 30, height: 28, viewBox: '0 0 36 32' },
                h('path', { fill: '#3fc266', d: 'M1 3h10l12 26H13z' }),
                h('path', { fill: '#088450', d: 'M15 29 26 3h9L24 29z' }),
              ),
              'Vibe',
            ),
            h(
              'h2',
              { style: { fontSize: 24, lineHeight: 1.4, fontWeight: 650, margin: '28px 0 8px' } },
              config.address ? 'Vibe 服务设置' : '连接 Vibe 工作台',
            ),
            h(
              'p',
              { style: { ...muted, margin: '0 0 24px' } },
              config.managed
                ? '服务地址由环境变量 VIBE_SERVER_URL 指定，请联系管理员修改。'
                : config.address
                  ? '切换服务后需要重新登录。原服务的会话将无法继续提交。'
                  : '输入管理员提供的服务地址。连接后即可登录，下次打开将自动使用此地址。',
            ),
            h('label', { htmlFor: 'vibe-address', style: { fontSize: 14, fontWeight: 600 } }, '服务地址'),
            h('input', {
              id: 'vibe-address',
              autoFocus: true,
              spellCheck: false,
              autoComplete: 'off',
              placeholder: 'http://vibe.internal:8080 或 https://vibe.example.com',
              value: address,
              readOnly: config.managed || busy,
              'aria-invalid': !!error,
              'aria-describedby': 'vibe-hint',
              onFocus: () => setFocus(true),
              onBlur: () => setFocus(false),
              onChange: (e) => {
                setAddress(e.target.value)
                setError('')
              },
              style: {
                display: 'block',
                width: '100%',
                background: '#fff',
                fontSize: 15,
                height: 44,
                color: '#192c27',
                boxSizing: 'border-box',
                margin: '8px 0',
                padding: '0 12px',
                borderRadius: 8,
                outline: 'none',
                border: '1px solid ' + (error ? '#c74d38' : focus ? '#158653' : '#cedbd5'),
                boxShadow: focus && !error ? '0 0 0 3px #0b95531a' : 'none',
              },
            }),
            h(
              'p',
              {
                id: 'vibe-hint',
                role: error ? 'alert' : 'status',
                style: {
                  ...muted,
                  fontSize: 13,
                  color: error ? '#b13726' : /^http:/i.test(address.trim()) ? '#8c510b' : '#63766e',
                  margin: 0,
                  minHeight: 23,
                },
              },
              error || (busy ? '正在检查服务是否可用…' : /^http:/i.test(address.trim())
                ? 'HTTP 会明文传输登录信息和业务数据，请仅在可信内网使用。'
                : '支持 HTTP 和 HTTPS，可直接粘贴工作台登录页地址。'),
            ),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 26 } },
              h(
                'button',
                {
                  type: 'button',
                  disabled: busy,
                  onClick: close,
                  style: { ...button, color: '#354541', border: '1px solid #dbe3e0', background: '#fff' },
                },
                config.address ? '返回 DSH' : '稍后设置',
              ),
              !config.managed &&
                h(
                  'button',
                  {
                    disabled: busy || !address.trim(),
                    type: 'submit',
                    style: {
                      ...button,
                      background: !address.trim() || busy ? '#d6e9df' : '#087345',
                      color: !address.trim() || busy ? '#426955' : '#fff',
                    },
                  },
                  busy ? '连接中…' : '保存并连接',
                ),
            ),
          ),
        )
      }
      async function openSession(task, beforeSend = async () => {}) {
        const workspace = await ctx.workspaces.create({ path: task.root })
        const id = await ctx.sessions.create({ workspaceId: workspace.workspaceId, sessionId: task.id })
        if (id !== task.id) throw Error('DSH 会话不匹配')
        await ctx.sessions.refresh()
        const summary = ctx.sessions.list.getSnapshot().byId[id]
        // DSH reports its actual cwd in the Host-authoritative catalog.
        if (summary?.cwd !== task.root) throw Error('DSH 工作目录不匹配，请选择正确的工作区')
        const navigation = ctx.get('uiWorkspace')
        if (!navigation?.openSession && !ctx.sessions.open) throw Error('DSH 无法打开会话')
        if (ctx.sessions.open) ctx.sessions.open(id)
        else navigation.openSession(id)
        // Opening a view is asynchronous. Explicitly retain the target before prompting.
        const send = async (binding) => {
          if (binding?.session?.sessionId !== id) throw Error('DSH 会话不匹配')
          await beforeSend()
          const result = await binding.session.prompt([{ type: 'text', text: task.prompt }], 'queue')
          if (!result.ok) throw Error('DSH 无法发送任务，请核对模型设置')
        }
        if (ctx.sessions.using)
          await ctx.sessions.using(id, { source: 'vibeWorkbench' }, async reference => send(await reference.ready))
        else await send(ctx.sessions.binding(id))
      }
      async function bridgeRequest(body) {
        const response = await fetch('/vibe/_session-bridge', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-vibe-bridge': '1' },
          body: JSON.stringify(body),
        })
        if (!response.ok) throw Error('Vibe 会话请求失效')
        return response.json()
      }
      function Overlay() {
        const [show, set] = useState(false)
        const [setup, configure] = useState(null)
        const close = () => {
          configure(null)
          set(false)
        }
        const connected = () => {
          configure(null)
          set(true)
        }
        useEffect(() => {
          let seq = 0
          const load = async (mode) => {
            const run = ++seq
            try {
              const config = await configuration()
              if (run !== seq) return
              if (config.desktop && (mode === 'settings' || !config.address)) {
                set(false)
                configure(config)
                return
              }
              if (mode === 'initial') return
              if (config.desktop) {
                const health = await fetch('/vibe/api/health', { signal: AbortSignal.timeout(8000) }).catch(
                  () => null,
                )
                if (run !== seq) return
                if (!health?.ok) {
                  configure({ ...config, error: '无法连接当前服务，请检查网络或地址。' })
                  return
                }
              }
              connected()
            } catch {
              if (mode !== 'initial' && run === seq) set(true)
            }
          }
          const start = () => load('open')
          const change = () => load('settings')
          load(new URLSearchParams(location.search).get('vibe') === '1' ? 'open' : 'initial')
          addEventListener('vibe-settings', change)
          const receive = async (e) => {
            if (
              e.origin !== location.origin ||
              e.source !== document.getElementById('vibe-surface')?.contentWindow
            )
              return
            if (e.data?.type === 'vibe-requirement' && e.ports[0]) {
              const reply = (data) => e.ports[0].postMessage(data)
              try {
                await openSession(e.data)
                reply({ ok: true })
                set(false)
              } catch (error) {
                reply({ error: error.message })
              }
              return
            }
            if (
              e.origin === location.origin &&
              e.data === 'vibe-close' &&
              e.source === document.getElementById('vibe-surface')?.contentWindow
            )
              set(false)
          }
          let disposed = false
          let polling = false
          const processed = new Set()
          const poll = async () => {
            if (disposed || polling || !ctx.sessions.retainInfo) return
            const sourceId = ctx.sessions.list.getSnapshot().ids.find(id =>
              ctx.sessions.retainInfo(id).getSnapshot().retainedBy.mainView > 0
            )
            if (!sourceId) return
            polling = true
            try {
              const request = await bridgeRequest({ action: 'poll', sourceId })
              if (!request.handle || disposed || processed.has(request.handle)) return
              processed.add(request.handle)
              if (processed.size > 100) processed.delete(processed.values().next().value)
              const identity = { sourceId, handle: request.handle, claim: crypto.randomUUID() }
              try {
                const task = await bridgeRequest({ ...identity, action: 'claim' })
                if (disposed || !(ctx.sessions.retainInfo(sourceId).getSnapshot().retainedBy.mainView > 0))
                  throw Error('原对话已切换')
                await openSession(task, () => bridgeRequest({ ...identity, action: 'claim' }))
                await bridgeRequest({ ...identity, action: 'finish', ok: true })
                set(false)
              } catch {
                await bridgeRequest({ ...identity, action: 'finish', ok: false })
              }
            } catch {
              // Logged-out or unsupported clients cannot claim a business session.
            } finally {
              polling = false
            }
          }
          const timer = setInterval(poll, 1000)
          addEventListener('vibe-open', start)
          addEventListener('message', receive)
          return () => {
            seq++
            disposed = true
            clearInterval(timer)
            removeEventListener('vibe-settings', change)
            removeEventListener('vibe-open', start)
            removeEventListener('message', receive)
          }
        }, [])
        if (setup) return h(Setup, { config: setup, close, connected })
        return show
          ? h('iframe', {
              title: 'Vibe',
              id: 'vibe-surface',
              src: '/vibe/',
              style: {
                position: 'fixed',
                inset: 0,
                width: '100%',
                height: '100%',
                border: 0,
                zIndex: 9999,
                // Exclude the iframe from DSH's draggable title bar so Electron
                // delivers hover and clicks to the workbench navigation.
                WebkitAppRegion: 'no-drag',
                pointerEvents: 'auto',
                background: '#f6f7fa',
              },
            })
          : null
      }
      for (const [slot, component] of [
        ['sidebar.footer.action', Entry],
        ['shell.overlay', Overlay],
      ]) {
        ctx.slots.inject(slot, () =>
          ctx.slots.register({ name: slot, id: 'vibe-workbench', order: 38 }, component),
        )
      }
    }
    return { inject: ['slots', 'sessions', 'workspaces'], apply }
  },
})
