import { $, all, api, button, can, date, esc, modal, option, route, state } from './ui.js'

const states = {
  queued: '等待执行',
  running: '更新中',
  succeeded: '已完成',
  failed: '更新失败',
  cancelled: '已取消',
}
const triggers = {
  initialize: '初始化',
  update: '手动更新',
  rebuild: '重建',
  scheduled: '零点更新',
}
const formatTime = (value) => (value ? date(value, true) : '—')
const fact = (name, value) =>
  '<div class="line"><span>' + name + '</span><div>' + esc(value ?? '—') + '</div></div>'
const action = (label, key, cls = 'soft') =>
  '<button type="button" class="' + cls + '" data-graph-action="' + key + '">' + label + '</button>'

export async function mountSystemGraph(panel, { compact = false, setup = false } = {}) {
  if (!panel) return
  const path = route('graph')
  const admin = can('admin')
  const desktop = state.localGit
  const user = state.user.id
  clearTimeout(panel.graphRefresh)
  const reload = () => mountSystemGraph(panel, { compact, setup })
  let graph
  try {
    graph = await api(path)
  } catch (error) {
    if (!panel.isConnected) return
    panel.innerHTML = '<p class="error">' + esc(error.message) + '</p>' + action('重试', 'reload')
    $('[data-graph-action="reload"]', panel).onclick = reload
    return
  }
  if (!panel.isConnected) return
  const { enabled, ownerId, ownerName, online, version, stats, job, versions, hasRepo } = graph
  const owner = ownerId === user && state.system.sourceAccess
  if (state.system && route('graph') === path) state.system.graphVersion = enabled ? version : null
  if (setup && !admin && ownerId !== user) {
    panel.remove()
    return
  }
  const hint = ownerId === user && enabled && !hasRepo
    ? '<p class="muted">请先由系统管理员绑定代码仓库。</p>'
    : ownerId === user && enabled && !state.system.sourceAccess
    ? '<p class="muted">请联系系统管理员授予本系统源码访问权，再执行建库。</p>'
    : owner && enabled && !desktop
      ? '<p class="muted">请在 DSH 桌面版的 Vibe 工作台中执行建库。</p>'
      : ''
  const busy = ['queued', 'running'].includes(job?.status)
  const label = !ownerId ? '未创建' : !enabled ? '已停用' : version ? '可用 · V' + version : '待初始化'
  const progress =
    job?.status === 'queued' && !online
      ? '等待知识库管理员登录 DSH，随后自动执行。'
      : job?.status === 'failed' && version
        ? '更新失败，继续使用 V' + version + '。'
        : job?.stage || states[job?.status] || ''
  const update = ownerId && enabled && version ? action('立即更新', 'update', 'primary') : ''
  const resume = !!version || busy
  const initialize = owner && desktop && hasRepo && enabled && resume && graph.runnerEnabled === false && !online
    ? action('确认建库模型', 'initialize', 'primary')
    : owner && desktop && hasRepo && enabled && !version && !busy
    ? action('下载代码并初始化', 'initialize', 'primary')
    : ''
  const begin = enabled && version && can('req')
    ? button(state.nativeSessions ? 'AI 新建需求' : '新建需求', 'startFirstRequirement', '', 'primary')
    : ''
  const setupStatus = (job?.stage || '')
  const downloading = /同步|下载|准备/.test(setupStatus)
  const uploading = /上传|候选|发布/.test(setupStatus)
  const started = job?.status === 'running'
  const checklist = [
    ['系统信息', true],
    ['成员与角色', (!admin && !!state.system.roles.length) || (state.settings?.users || []).some((user) => user.enabled && user.roles?.length)],
    ['绑定代码仓库', hasRepo],
    ['指定知识库管理员', !!ownerId],
    ['下载代码', version || (started && !downloading), started && downloading],
    ['生成业务知识', version || (started && uploading), started && !downloading && !uploading],
    ['上传并发布', version, started && uploading],
  ]
  panel.innerHTML = setup
    ? '<div class="between"><h2>系统初始化</h2><strong>' + esc(label) + '</strong></div>' +
      '<ol class="setup-checklist">' +
      checklist.map(([name, done, running]) =>
        '<li><b>' + name + '</b><span>' + (done ? '已完成' : running ? '执行中' : '待处理') + '</span></li>',
      ).join('') +
      '</ol>' +
      (progress ? '<p class="muted">' + esc(progress) + '</p>' : '') +
      '<div class="tools">' +
      (admin ? button('配置成员与角色', 'tab', 'members') : '') +
      (!hasRepo && admin ? button('绑定代码仓库', 'tab', 'git', 'primary') : '') +
      (hasRepo && !ownerId && admin ? action('指定知识库管理员', 'create', 'primary') : '') +
      (ownerId ? button('查看系统知识库', 'tab', 'graph') : '') +
      initialize + begin + '</div>' + hint
    : compact
    ? '<div class="between"><strong>系统知识库 · ' +
      esc(label) +
      '</strong>' +
      update +
      '</div>' +
      (progress ? '<p class="muted">' + esc(progress) + '</p>' : '')
    : '<div class="between"><h2>系统知识库</h2><strong>' +
      esc(label) +
      '</strong></div>' +
      (ownerId
        ? fact('知识库管理员', ownerName) +
          fact('管理员建库服务', online ? '在线' : '离线') +
          (state.system.repos?.length > 1 ? fact('联合建库', state.system.repos.length + ' 个仓库') +
            state.system.repos.map((r, i) => fact('仓库 ' + (i + 1), (r.name || r.source) + ' · ' + r.branch + ' · ' +
              (graph.commits?.find(c => c.bindingId === r.bindingId)?.sha.slice(0, 12) || '待建库'))).join('') : '') +
          fact('最近检查', formatTime(graph.checkedAt)) +
          fact('最近发布', formatTime(graph.updatedAt)) +
          fact('自动更新', '每天 00:00（北京时间）') +
          (stats
            ? fact(
                '业务覆盖',
                [stats.domains + ' 个领域', stats.flows + ' 条流程', stats.rules + ' 条规则'].join(' · '),
              )
            : '') +
          (progress ? '<p class="muted">' + esc(progress) + '</p>' : '') +
          (owner && desktop && hasRepo && !online && enabled
            ? '<p class="muted">请在 DSH 确认建库模型。若持续离线，请检查插件版本和本机模型登录状态。</p>'
            : '') +
          hint
        : '<p class="muted">' +
          (hasRepo ? '创建后由知识库管理员在 DSH 中初始化。' : '请先绑定代码仓库。') +
          '</p>') +
      '<div class="tools">' +
      (!ownerId && admin && hasRepo ? action('创建知识库', 'create', 'primary') : '') +
      (ownerId && admin ? action('移交管理员', 'owner') + action(enabled ? '停用' : '启用', 'enabled') : '') +
      initialize + begin +
      (owner && desktop && hasRepo && enabled && version && !busy ? action('全量重建', 'rebuild') : '') +
      (owner && busy ? action('取消任务', 'cancel') : '') +
      (owner && enabled && versions?.some((entry) => entry !== version)
        ? action('回滚版本', 'rollback')
        : '') +
      update +
      (ownerId ? action('更新记录', 'jobs') : '') +
      action('刷新状态', 'reload') +
      '</div><div data-graph-jobs></div>'
  panel.insertAdjacentHTML('beforeend', '<p data-graph-message role="status" hidden></p>')
  const show = (content, error = false) => {
    const message = $('[data-graph-message]', panel)
    if (!message) return
    message.className = error ? 'error' : 'muted'
    message.hidden = !content
    message.textContent = content
  }
  const actions = {
    reload,
    create: () => chooseOwner('创建系统知识库', path),
    owner: () => chooseOwner('移交知识库管理员', path + '/owner'),
    enabled: () => change('enabled', { enabled: !enabled }),
    update: () => change('update'),
    initialize: async () => {
      const environmentPath = path.replace(/graph$/, 'local/graph-environment')
      const { ready, checks, engine, bindingId, bindingIds } = await api(environmentPath)
      if (!panel.isConnected) return
      const details = '<ul>' + checks.map(({ name, ok, detail }) =>
        '<li><strong>' + esc(name) + '</strong> ' +
        esc(ok ? '通过' : '待处理') + (detail ? ' · ' + esc(detail) : '') + '</li>',
      ).join('') + '</ul>'
      if (!ready) {
        modal('检查建库环境', details, null, null)
        return
      }
      modal(
        resume ? '确认建库模型' : '下载代码并初始化',
        details + '<p>本机将使用 ' + esc(engine || '已配置的建库模型') +
        ' 分析仓库源码。请确认该模型获准处理本系统源码。后续更新将在你登录 DSH 时自动执行。</p>',
        resume ? '确认并继续' : '确认并初始化',
        async () => {
          await api(environmentPath, { bindingId, bindingIds })
          if (resume) return '已启用自动建库'
          await api(path + '/initialize', {})
          return '已提交初始化任务'
        },
      )
    },
    rebuild: () => change('rebuild'),
    cancel: () => change('cancel'),
    rollback: () =>
      modal(
        '回滚知识版本',
        '<label>目标版本<select name="version">' +
          versions
            .filter((item) => item !== version)
            .map((item) => option(item, 'V' + item))
            .join('') +
          '</select></label>',
        '回滚',
        async (value) => {
          await api(path + '/rollback', { version: Number(value.version) })
          void reload()
          return null
        },
      ),
    jobs: async () => {
      const { jobs } = await api(path + '/jobs')
      if (!panel.isConnected) return
      $('[data-graph-jobs]', panel).innerHTML = jobs.length
        ? '<ul class="graph-history">' +
          jobs
            .map(
              (entry) =>
                '<li>' +
                esc(
                  [formatTime(entry.createdAt), triggers[entry.trigger], states[entry.status], entry.stage]
                    .filter(Boolean)
                    .join(' · '),
                ) +
                '</li>',
            )
            .join('') +
          '</ul>'
        : '<p class="muted">暂无更新记录</p>'
    },
  }
  async function change(key, body = {}) {
    await api(path + '/' + key, body)
    await reload()
  }
  function chooseOwner(title, endpoint) {
    const users =
      state.settings?.users?.filter((item) => item.enabled && item.sourceAccess && item.roles) || []
    if (!users.length) throw Error('请先在成员与角色中为候选管理员授权源码访问。')
    modal(
      title,
      '<label>知识库管理员<select name="ownerId">' +
        users.map((item) => option(item.id, item.name, ownerId)).join('') +
        '</select></label>',
      '保存',
      async ({ ownerId: value }) => {
        await api(endpoint, { ownerId: Number(value) })
        void reload()
        return null
      },
    )
  }
  if (busy)
    panel.graphRefresh = setTimeout(() => {
      if (panel.isConnected && !document.hidden && !$('[data-graph-action]:disabled', panel)) void reload()
      else if (panel.isConnected)
        panel.graphRefresh = setTimeout(() => {
          if (panel.isConnected) void reload()
        }, 30000)
    }, 15000)
  for (const control of all('[data-graph-action]', panel)) {
    control.onclick = async () => {
      control.disabled = true
      show('')
      try {
        await actions[control.dataset.graphAction]()
      } catch (error) {
        show(error.message, true)
      } finally {
        control.disabled = false
      }
    }
  }
}
