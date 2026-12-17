window.__ModuleLoader__.load({
  id: '@vibe/workbench',
  factory(require) {
    const { createElement: h, useEffect, useState } = require('react')
    function apply(ctx) {
      const open = () => window.dispatchEvent(new Event('vibe-open'))
      const Entry = () =>
        h('button', { onClick: open, style: { fontWeight: 600, padding: 10, width: '100%' } }, 'Vibe 工作台')
      function Overlay() {
        const [show, set] = useState(() => new URLSearchParams(location.search).get('vibe') === '1')
        useEffect(() => {
          const start = () => set(true)
          const receive = async (e) => {
            if (
              e.origin !== location.origin ||
              e.source !== document.getElementById('vibe-surface')?.contentWindow
            )
              return
            if (e.data?.type === 'vibe-requirement' && e.ports[0]) {
              const reply = (data) => e.ports[0].postMessage(data)
              try {
                const workspace = await ctx.workspaces.create({ path: e.data.root })
                const id = await ctx.sessions.create({
                  workspaceId: workspace.workspaceId,
                  sessionId: e.data.id,
                })
                if (id !== e.data.id) throw Error('DSH 会话不匹配')
                if (ctx.sessions.open) ctx.sessions.open(id)
                else ctx.get('uiWorkspace').openSession(id)
                const result = await ctx.sessions
                  .binding(id)
                  .session.prompt([{ type: 'text', text: e.data.prompt }], 'queue')
                if (!result.ok) throw Error('DSH 无法发送任务，请核对模型设置')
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
          addEventListener('vibe-open', start)
          addEventListener('message', receive)
          return () => {
            removeEventListener('vibe-open', start)
            removeEventListener('message', receive)
          }
        }, [])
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
