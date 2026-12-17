window.__ModuleLoader__.load({
  id: '@vibe/workbench',
  factory(require) {
    const { createElement: h, useEffect, useState, useRef, Fragment } = require('react')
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
      const duration = ms => {
        const n = Math.max(0, Math.floor(ms / 1000))
        return [Math.floor(n / 3600) || null, Math.floor(n / 60) % 60, n % 60]
          .filter(x => x !== null).map(x => String(x).padStart(2, '0')).join(':')
      }
      const ago = ms => ms < 2000 ? '刚刚' : ms < 60000 ? Math.floor(ms / 1000) + ' 秒前' : Math.floor(ms / 60000) + ' 分钟前'
      const clock = stamp => new Date(stamp).toLocaleTimeString('zh-CN', { hour12: false })
      function WorkEstimate({ job, now, warning }) {
        if (job.trigger === 'probe' || job.status === 'queued') return null
        const active = job.steps.findIndex(step => step.id === job.stage)
        const completed = job.steps.filter(s => s.end && (s.id !== job.stage || job.status === 'succeeded')).length
        const b = job.batch
        const batch = job.stage === 'analysis' && b
        const git = job.git && ['sync','checkout'].includes(job.stage) && job.git
        const current = job.steps[active]
        const remaining = job.history?.[job.stage] - (now - current.start)
        const range = ms => {
          if (!(ms > 0) || warning) return '正在估算'
          const mins = ms / 60000
          return mins < 0.75 ? '约 1 分钟内' : '约 ' + Math.max(1, Math.floor(mins * .75)) + '–' + Math.ceil(mins * 1.4) + ' 分钟'
        }
        const eta = batch && b.done < b.batches ? ['本轮分批剩余', b.eta - now]
          : git ? [git.label + '剩余', git.eta - now]
          : ['本阶段剩余', remaining]
        const later = job.steps.slice(active + 1).map(s => job.history?.[s.id])
        const overall = job.history && later.every(Number.isFinite) && remaining > 0 &&
          (!batch || b.done === b.batches || b.eta > now) &&
          Math.max(remaining, batch && b.eta > now ? b.eta - now : 0) + later.reduce((a,c) => a + c, 0)
        const title = batch ? b.done === b.batches ? (job.end ? '批次已完成' : '批次已完成 · 正在汇总') : '已校验 ' + b.done + ' / ' + b.batches + ' 批'
          : '已完成 ' + completed + ' / ' + job.steps.length + ' 个阶段'
        const summary = b ? b.files + ' / ' + b.total + ' 个文件 · ' + Math.floor(100 * b.files / b.total) + '%' + (b.reused ? ' · 复用 ' + b.reused + ' 批' : '')
          : job.files != null ? '扫描到 ' + job.files + ' 个文件' : ''
        return h('section', { className:'vg-estimate', 'aria-label':'实测进度和时间估算' },
          h('div', {className:'vg-row'}, h('strong', null, title),
            h('span', null, summary),
            !job.end && h('b', null, eta[0] + ' · ' + range(eta[1]))),
          batch ? h('progress', { max:b.total, value:b.files, 'aria-label':'批次文件覆盖率' })
            : h('div', { className:'vg-segments', 'aria-hidden':true }, job.steps.map((s,i) =>
              h('i',{key:s.id, className:s.end && (s !== current || job.status === 'succeeded') ? 'done' : i === active ? 'here' : ''}))),
          !job.end && h('div', {className:'vg-row'}, h('small', null,
            overall > 0 ? '预计总剩余 · ' + range(overall) + '（参考上次同模式建库）'
              : batch && b.size ? '本批 ' + b.size + ' 个文件 · 还剩 ' + (b.total - b.files) + ' 个待校验'
              : '总剩余时间暂无足够样本'),
            job.deadline && h('small', {title:'有新进展时自动续时，总上限 ' + Math.round((job.cap-job.start)/60000) + ' 分钟'},
              (job.deadline === job.cap ? '总时限' : '无进展超时') + ' · ' + duration(job.deadline - now))))
      }
      function CommandPanel({ job, now, state, headline }) {
        const [copy, setCopy] = useState('')
        const [manual, setManual] = useState('')
        const rows = job.commands || []
        const active = rows.filter(r => !r.end)
        const running = active.find(r => r.tool && !r.task) || active[0]
        const tasks = job.tasks || []
        const concurrent = active.filter(r => r !== running && r.tool && !r.task)
        const failed = job.status === 'failed'
        const error = (failed || job.queueError) && rows.find(row => row.stage === job.stage && row.outcome === 'error')
        const row = running || error || rows[0]
        const label = running ? '正在执行' : error ? '失败命令' : '最近执行'
        const describe = r => [
          r.owner != null && (r.owner ? '子任务 ' + r.owner : '主任务'),
          clock(r.time), r.end && r.end - r.time < 1000 ? '< 1 秒' : duration((r.end || now) - r.time),
          ({ ok: '成功', error: '失败', stopped: '已停止', unknown: '结束状态未知' })[r.outcome] || '执行中',
          r.code != null && (/^POST /.test(r.text) ? 'HTTP ' : '退出码 ') + r.code,
        ].filter(Boolean).join(' · ')
        const hint = !row ? '尚无外部命令记录' : failed && !error ? '当前步骤未记录到命令失败' : ''
        const diagnostics = [
          '建库 ' + (job.id > 0 ? '#' + job.id : '检查') + ' · ' + state + ' · ' + headline,
          job.message, job.queueError, job.batch && ('已校验 ' + job.batch.done + '/' + job.batch.batches + ' 批 · ' + job.batch.files + '/' + job.batch.total + ' 个文件'), hint, job.events[0]?.text, '执行记录（已脱敏）',
          ...rows.map(r => describe(r) + '  ' + r.text),
          ...tasks.filter(t => !rows.some(r => r.seq === t.seq)).map(t => describe(t) + '  ' + t.text),
        ].filter((v,i,a) => v && a.indexOf(v) === i).join('\n')
        const write = async (value, name) => {
          try {
            await navigator.clipboard.writeText(value)
            setCopy(name)
          } catch { setManual(value); setCopy('manual') }
        }
        useEffect(() => {
          if (!copy || copy === 'manual') return
          const timer = setTimeout(() => setCopy(''), 1800)
          return () => clearTimeout(timer)
        }, [copy])
        const entry = r => h('div', { key: r.seq || r.time, className: 'vg-invoke' },
          h('span', null, describe(r)), h('code', null, r.text))
        if (!row && !failed && now - job.last < 90000) return null
        return h('section', { className: 'vg-command', 'aria-label': '执行诊断' },
          h('div', { className: 'vg-row' },
            h('strong', null, row ? label + ' · 已脱敏' : '执行诊断'),
            row && h('span', null, describe(row)),
            row && h('button', { onClick: () => write(row.command || row.text, 'cmd') }, copy === 'cmd' ? '已复制' : row.tool && !row.command ? '复制调用' : '复制命令'),
            h('button', { onClick: () => write(diagnostics, 'all') }, copy === 'all' ? '已复制' : '复制诊断')),
          hint && h('div', null, hint),
          row && h('code', null, row.text),
          concurrent.length > 0 && h('div', { className:'vg-parallel' }, concurrent.map(entry)),
          tasks.length > 0 && h('details', { className:'vg-tasks' },
            h('summary', null, '子任务与后台作业 · ' + tasks.filter(t => !t.end).length + ' 运行中 · ' +
              tasks.filter(t => t.outcome === 'ok').length + ' 已完成 · ' + tasks.filter(t => t.outcome === 'error').length + ' 失败' +
              (tasks.some(t => t.outcome === 'stopped') ? ' · ' + tasks.filter(t => t.outcome === 'stopped').length + ' 已停止' : '') +
              (tasks.some(t => t.outcome === 'unknown') ? ' · ' + tasks.filter(t => t.outcome === 'unknown').length + ' 未知' : '')),
            h('div', null, tasks.map(entry))),
          copy === 'manual' && h('textarea', { readOnly: true, value: manual, 'aria-label': '请手动复制诊断', onFocus: e => e.target.select() }),
          rows.length > 1 && h('details', null, h('summary', null, '查看最近 ' + rows.length + ' 条执行记录'),
            h('div', null, rows.map((r, i) => h('div', { key: i }, describe(r), h('code', null, r.text))))))
      }
      function GraphProgress() {
        const [jobs, update] = useState([])
        const [selected, select] = useState(null)
        const [offline, disconnect] = useState(false)
        const [now, tick] = useState(Date.now)
        const [expanded, expand] = useState(false)
        const dialog = useRef(null)
        useEffect(() => {
          let stopped = false, timer
          const poll = async () => {
            let interval = 2500
            try {
              const response = await fetch('/vibe/_graph-progress', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
              if (!response.ok) throw Error()
              const { jobs } = await response.json()
              if (stopped) return
              update(jobs)
              if (!jobs.length) { expand(false); select(null) }
              if (jobs.some(item => !item.end)) interval = 1000
              disconnect(false)
            } catch {
              if (!stopped) disconnect(true)
            }
            if (!stopped) timer = setTimeout(poll, interval)
          }
          poll()
          const ticker = setInterval(() => tick(Date.now()), 1000)
          return () => { stopped = true; clearInterval(ticker); clearTimeout(timer) }
        }, [])
        useEffect(() => {
          if (expanded && dialog.current) {
            dialog.current.showModal()
            dialog.current.scrollTop = 0
          }
          else dialog.current?.close()
        }, [expanded])
        const latest = jobs.find(item => item.status === 'running') || jobs.find(item => !item.end) || jobs[0]
        const job = (expanded && jobs.find(item => item.id === selected)) || latest
        if (!job) return null
        const { steps, status, start, end, last, contact, git } = job
        const active = steps.find(step => step.id === job.stage)
        const waiting = status === 'queued'
        const lost = !end && !waiting && (job.disconnected || now - contact > 105000)
        const stall = now - (waiting ? last : job.progressAt || last)
        const quiet = !end && (now - last >= 90000 || stall >= 180000)
        const queueError = waiting && !job.remote && job.queueError
        const warning = offline || lost || quiet || !!queueError
        const failed = status === 'failed'
        const color = failed ? '#b63432' : warning ? '#985607' : status === 'stopped' ? '#626d7a' : '#007b60'
        const state = offline ? '连接中断' : lost ? '服务连接异常' : queueError ? '等待重试' : quiet ? (stall >= 600000 ? '疑似卡住' : stall >= 180000 ? '进展缓慢' : '等待进展') :
          ({ running: '进行中', succeeded: '已完成', failed: '失败', stopped: '已停止', queued: job.remote ? '其他执行端' : '排队中' })[status]
        const headline = waiting ? (job.remote ? '服务端已开始执行' : '等待领取任务') : end && (!failed || !active.start) ? job.message : active.label
        const lastEvent = job.events[0]
        const notice = offline ? '无法获取插件状态，正在重连。下方保留上次收到的数据。'
          : lost ? '服务端暂未确认任务状态，请检查网络和登录。'
          : queueError || (quiet ? (waiting ? (job.remote ? '请在执行建库的桌面端查看详细进度。' : '任务尚未领取，请检查管理员登录、模型确认和其他建库任务。')
            : '最近一次有效进展在 ' + ago(stall) + '。请检查网络、工具授权或模型响应。')
          : failed ? job.message : '')
        const mode = { probe: '建库检查', initialize: '首次建库', rebuild: '全量重建', update: '手动更新', scheduled: '定时更新' }[job.trigger]
        const block = (cls, ...children) => h('div', { className: 'vg-' + cls }, ...children)
        const badge = h('span', { className: 'vg-badge' }, h('i'), state)
        const elapsed = duration((end || now) - start)
        const work = !waiting && !end
        const currentGit = work && git && ['sync', 'checkout'].includes(job.stage)
        return h('div', { className: 'vg-root', style: { '--vg-accent': color } },
          h('button', { className: 'vg-launch', onClick: () => { select(null); expand(true) },
            'aria-label': '查看建库进度', 'aria-expanded': expanded },
            h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' },
              h('path', { d: 'M3 13h4l3-9 4 16 3-10 2 3h2' })),
            h('strong', null, '建库进度'), h('span', null, warning || end ? state : currentGit ? git.label : headline),
            h('b', null, currentGit && !warning ? git.percent + '%' : work && job.batch && job.stage === 'analysis' ? job.batch.done + '/' + job.batch.batches + ' 批' : elapsed), '›'),
          h('dialog', { ref: dialog, 'aria-label': '建库进度', onClose: () => expand(false),
            onClick: e => { if (e.target === dialog.current) expand(false) } },
            block('sheet',
              h('header', null, h('strong', null, '建库进度'),
                jobs.length > 1 && h('select', { value: job.id, 'aria-label': '切换任务', onChange: e => select(Number(e.target.value)) },
                  jobs.map(item => h('option', { key: item.id, value: item.id }, (item.id > 0 ? '#' + item.id : '检查') + ' · ' + item.name))),
                h('button', { onClick: () => expand(false), title: '收起进度，任务继续执行', 'aria-label': '收起进度' }, '×')),
              block('body',
                block('summary', block('intro', block('meta', job.name + '  /  ' + (mode || '建库') + (job.id > 0 ? '  #' + job.id : '')),
                    block('title', h('h2', null, headline), badge)),
                  block('elapsed', h('small', null, end ? '总耗时' : '已用时间'), h('strong', null, elapsed))),
                notice && h('div', { className: 'vg-notice', role: 'status' }, notice),
                h(WorkEstimate, { job, now, warning }),
                h(CommandPanel, { key: job.id + '-' + start, job, now, state, headline }),
                block('grid',
                  block('phases', h('h3', null, '建库流程'),
                    h('ol', null, steps.map((step, index) => {
                      const here = step === active && !waiting && step.start != null
                      const done = step.end && (!here || status === 'succeeded')
                      const skipped = !step.start && (status === 'succeeded' || steps.indexOf(active) > index)
                      const state = done ? 'done' : here ? 'here' : 'idle'
                      return h('li', { key: step.id, className: 'vg-' + state, 'aria-current': here ? 'step' : undefined },
                        h('i', null, done ? '✓' : index + 1), h('span', null, step.label),
                        h('time', null, step.start ? (step.end && step.end - step.start < 1000 ? '< 1 秒' : duration((step.end || now) - step.start)) : skipped ? '跳过' : end ? '未执行' : '待处理'))
                    }))),
                  block('activity',
                    block('row', h('h3', null, '最近活动'), h('small', null, end ? clock(end) + ' 结束' : ago(now - last))),
                    currentGit ? block('meter', block('row', (job.repos > 1 && job.stage === 'sync' ? '仓库 ' + job.repo + '/' + job.repos + ' · ' : '') + git.label + ' · ' + git.count + ' / ' + git.total, h('b', null, git.percent + '%')),
                      h('progress', { value: git.percent, max: 100, 'aria-label': git.label }),
                      git.speed && h('small', null, '已接收 ' + git.size + ' · ' + git.speed))
                      : block('counts', block('metric', '仓库', h('b', null, job.repo ? job.repo + ' / ' + job.repos : job.repos)),
                        block('metric', '模型回复', h('b', null, job.replies)), block('metric', '工具返回', h('b', null, job.tools))),
                    block('events', ...job.events.map((event, i) =>
                      h('div', { key: event.time + '-' + i }, h('time', null, clock(event.time)), h('span', null, event.text)))),
                    job.model && block('model', '模型 · ' + job.model))),
                block('footer', h('span', null, end ? '开始于 ' + clock(start) : '服务端最后响应 ' + clock(contact)),
                  h('span', null, work ? '收起后继续执行' : waiting ? (job.remote ? '本机未领取此任务' : '等待桌面端执行') : '本次登录的建库记录'))))))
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
            seq++
            removeEventListener('vibe-settings', change)
            removeEventListener('vibe-open', start)
            removeEventListener('message', receive)
          }
        }, [])
        if (setup) return h(Setup, { config: setup, close, connected })
        return show
          ? h(Fragment, null,
            h('link', { rel: 'stylesheet', href: '/vibe/_graph-progress.css' }),
            h(GraphProgress),
            h('iframe', {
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
            }))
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
