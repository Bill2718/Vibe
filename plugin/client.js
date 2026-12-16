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
          const receive = (e) => {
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
    return { inject: ['slots'], apply }
  },
})
