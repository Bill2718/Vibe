import { desktopGuide, $, all, api, button, can, date, esc, modal, option, route, state } from './ui.js'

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
  scheduled: '历史定时更新',
  localSync: '本地目录同步',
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
  const desktop = state.desktopSession === 'ready'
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
  const directoryPath = path.replace(/graph$/, 'local/graph-directory')
  const owner = ownerId === user && state.system.roles.some(role => role !== 'req')
  if (state.system && route('graph') === path) state.system.graphVersion = enabled ? version : null
  if (setup && !admin && ownerId !== user) {
    panel.remove()
    return
  }
  const compatible = graph.mode === 'local'
  const busy = ['queued', 'running'].includes(job?.status)
  function blocker() {
    if (!compatible) return '请同步升级 Vibe 服务端和桌面插件，启用本地知识库同步。'
    if (!ownerId) return '请先由系统管理员指定知识库管理员。'
    if (!enabled) return '知识库已停用，请联系系统管理员启用。'
    if (ownerId !== user) return '当前账号不是知识库管理员，请由「' + ownerName + '」在 DSH 中同步。'
    if (!owner) return '同步需要技术或管理角色。'
    if (!desktop) return state.desktopSession === 'missing'
      ? '未识别到 DSH 桌面会话。请完全退出 DSH，重启后重新登录 Vibe。'
      : '请从 DSH 桌面版的 Vibe 工作台打开。'
    return ''
  }
  const blocked = blocker()
  const label = !ownerId ? '未创建' : !enabled ? '已停用' : version ? '可用 · V' + version : '待初始化'
  const progress =
    job?.status === 'queued' && !online
      ? '等待知识库管理员登录 DSH，随后执行本次同步。'
      : job?.status === 'failed' && version
        ? (job.stage ? job.stage + '。' : '更新失败，') + '继续使用 V' + version + '。'
        : job?.stage || states[job?.status] || ''
  const update = compatible && ownerId && enabled && graph.directoryBound && (owner || version) && !busy
    ? action('检查更新', 'update', 'primary') : ''
  const directoryControl = compatible && owner && enabled && !busy
    ? action(graph.directoryBound ? '修改本地目录' : '配置本地目录', 'directory',
        graph.directoryBound ? 'soft' : 'primary')
    : ''
  const localDetails = fact('目录配置', graph.directoryBound ? '已绑定管理员桌面端' : '待配置') +
    (version && graph.versionMode === 'repository' ? fact('当前版本来源', '历史代码建库') : '')
  const hint = blocked && (!compatible || !version || ownerId === user) ? '<p class="muted" role="status">' + esc(blocked) + '</p>' : ''
  const begin = enabled && version && can('req')
    ? button('AI 新建需求', 'startFirstRequirement', '', 'primary') +
      button('新建需求', 'manualRequirement', '', 'soft')
    : ''
  const started = job?.status === 'running'
  const checklist = [
    ['系统信息', true],
    ['成员与角色', (!admin && !!state.system.roles.length) || (state.settings?.users || []).some((user) => user.enabled && user.roles?.length)],
    ['绑定代码仓库（用于方案与开发）', hasRepo],
    ['指定知识库管理员', !!ownerId],
    ['配置本地目录', graph.directoryBound],
    ['同步并发布业务知识', version, started],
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
      (compatible && !ownerId && admin ? action('指定知识库管理员', 'create', 'primary') : '') +
      (ownerId ? button('查看系统知识库', 'tab', 'graph') : '') +
      directoryControl + update + begin + '</div>' + localDetails + hint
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
          fact('管理员同步服务', online ? '在线' : '离线') +
          fact('最近检查', formatTime(graph.checkedAt)) +
          fact('最近发布', formatTime(graph.updatedAt)) +
          localDetails +
          (stats
            ? fact(
                '业务覆盖',
                [stats.domains + ' 个领域', stats.flows + ' 条流程', stats.rules + ' 条规则'].join(' · '),
              )
            : '') +
          (progress ? '<p class="muted">' + esc(progress) + '</p>' : '') +
          hint
        : '<p class="muted">指定管理员后，在 DSH 中配置本地知识库目录。</p>' + (!compatible ? hint : '')) +
      '<div class="tools">' +
      (compatible && !ownerId && admin ? action('创建知识库', 'create', 'primary') : '') +
      (ownerId && admin ? action('移交管理员', 'owner') + action(enabled ? '停用' : '启用', 'enabled') : '') +
      directoryControl + begin +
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
    create: () => desktop ? chooseOwner('创建系统知识库', path) : desktopGuide('创建知识库', '系统管理 › 系统知识库'),
    owner: () => chooseOwner('移交知识库管理员', path + '/owner'),
    enabled: () => change('enabled', { enabled: !enabled }),
    update: () => change('update'),
    directory: async () => {
      if (!desktop) return desktopGuide('同步本地知识库', '系统管理 › 系统知识库')
      const request = (action, directory) => api(directoryPath, { action, directory, modeRevision: graph.modeRevision })
      // Confirm this desktop intercepts the route before sending a private path.
      const saved = await request('read').catch(error => {
        if (error.status === 404) throw Error('请升级支持本地知识库同步的 Vibe 桌面插件。')
        throw error
      })
      if (!panel.isConnected) return
      modal(
        '配置本地知识库目录',
        '<p>输入 Claude Code 生成的 UA 图谱目录或项目根目录。</p>' +
        '<label>本地目录<input name="directory" required value="' + esc(saved?.directory ?? '') + '"></label>',
        '保存并检查更新',
        async ({ directory }) => {
          await request('save', directory.trim())
          return '正在检查本地知识库'
        },
      )
    },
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
                  [formatTime(entry.createdAt),
                    triggers[entry.trigger],
                    states[entry.status], entry.stage]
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
      state.settings?.users?.filter((item) => item.enabled && item.roles?.some(role => role !== 'req')) || []
    if (!users.length) throw Error('请先添加有技术或管理角色的成员。')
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
    }, 5000)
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
