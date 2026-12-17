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
  scheduled: '零点更新',
  localSync: '本地目录同步',
}
const formatTime = (value) => (value ? date(value, true) : '—')
const fact = (name, value) =>
  '<div class="line"><span>' + name + '</span><div>' + esc(value ?? '—') + '</div></div>'
const action = (label, key, cls = 'soft') =>
  '<button type="button" class="' + cls + '" data-graph-action="' + key + '">' + label + '</button>'

const phases = { prepare:'准备建库环境', sync:'下载代码', checkout:'检出代码', analysis:'分析代码结构',
  domain:'生成业务图谱', validate:'校验图谱', upload:'上传并发布' }
function sharedProgress(job) {
  if (!job) return ''
  const p = job.progress
  const live = job.status === 'running'
  if (!p || !live) return live ? '<p class="muted">正在等待桌面插件上报详细进度。</p>' : ''
  const age = Math.max(0, Math.floor((Date.now() - Date.parse(p.received)) / 1000))
  const idle = p.idle + age
  const status = age > 45 ? '进度信号中断' : idle >= 600 ? '疑似卡住' : idle >= 180 ? '进展缓慢' : idle >= 90 ? '等待进展' : '执行中'
  const time = n => Math.floor(n / 60) + ' 分 ' + n % 60 + ' 秒'
  const b = p.batch
  const git = p.git
  const current = Object.keys(phases).indexOf(p.phase)
  const percent = git?.percent ?? (b && Math.floor(100 * b.files / b.total))
  const count = b ? '已校验 ' + b.done + ' / ' + b.batches + ' 批 · ' + b.files + ' / ' + b.total +
    ' 个文件 · 复用 ' + b.reused + ' 批' : git ? 'Git 当前操作 · ' + git.count + ' / ' + git.total
      : p.files != null ? '扫描到 ' + p.files + ' 个文件' : ''
  const eta = p.eta - age
  const estimate = eta > 0 && idle < 90 && age <= 45 ?
    (b ? '本轮分批' : '当前传输') + '剩余约 ' + Math.max(1, Math.ceil(eta / 60)) + ' 分钟' : '本阶段剩余时间估算中'
  return '<section class="shared-progress" aria-label="建库进度"><div class="between"><b>' +
    esc(phases[p.phase]) + ' · ' + status + '</b><span>已用 ' + time(Math.floor(p.elapsed / 1000)) + '</span></div>' +
    '<ol>' + Object.values(phases).map((name,i) => '<li class="' + (i < current ? 'done' : i === current ? 'current' : '') +
      '">' + name + '</li>').join('') + '</ol>' + (count ? '<div class="between"><span>' + esc(count) + '</span>' +
      (percent != null ? '<b>' + percent + '%</b>' : '') + '</div>' : '') +
    (percent != null ? '<progress max="100" value="' + percent + '" aria-label="当前操作进度"></progress>' : '') +
    '<p>模型回复 ' + p.replies + ' · 工具返回 ' + p.tools + ' · 运行中的工具 ' + p.running + ' · 运行中的子任务 ' + p.tasks + '</p>' +
    '<p class="muted">' + estimate + ' · ' + age + ' 秒前同步' +
    (age <= 45 && p.timeout != null ? ' · 无新进展时剩余 ' + time(Math.max(0,p.timeout-age)) : '') +
    '</p><small>命令与子任务详情仅在执行电脑的「建库进度」中显示。</small></section>'
}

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
  const local = graph.mode === 'local'
  const supportsLocal = graph.mode === 'repository' || local
  const directoryPath = path.replace(/graph$/, 'local/graph-directory')
  const owner = ownerId === user && state.system.roles.some(role => role !== 'req')
  if (state.system && route('graph') === path) state.system.graphVersion = enabled ? version : null
  if (setup && !admin && ownerId !== user) {
    panel.remove()
    return
  }
  const busy = ['queued', 'running'].includes(job?.status)
  function initializationBlocker() {
    if (!hasRepo) return '下载建库需先绑定代码仓库。同步本地知识库无需绑定。'
    if (!ownerId) return '请先由系统管理员指定知识库管理员。'
    if (!enabled) return '知识库已停用，请联系系统管理员启用。'
    if (ownerId !== user) return '当前账号不是知识库管理员，请由「' + ownerName + '」在 DSH 中初始化。'
    if (!owner) return '建库需要技术或管理角色。'
    if (busy) return '初始化任务' + (job.status === 'queued' ? '已排队' : '正在执行') + '，无需重复提交。'
    if (!desktop) return state.desktopSession === 'missing'
      ? '未识别到 DSH 桌面会话。请完全退出 DSH，重启后重新登录 Vibe。'
      : '未检测到本机 Git 通道。请从 DSH 桌面版的 Vibe 工作台打开。若已在 DSH 中，请更新插件并重启。'
    return ''
  }
  const blocked = initializationBlocker()
  const label = !ownerId ? '未创建' : !enabled ? '已停用' : version ? '可用 · V' + version : '待初始化'
  const progress =
    job?.status === 'queued' && !online
      ? '等待知识库管理员登录 DSH，随后自动执行。'
      : job?.status === 'failed' && version
        ? (local && job.stage ? job.stage + '。' : '更新失败，') + '继续使用 V' + version + '。'
        : job?.stage || states[job?.status] || ''
  const update = ownerId && enabled && (local ? graph.directoryBound && (owner || version) : version) ? action(local ? '检查更新' : '立即更新', 'update', 'primary') : ''
  const resume = !!version || busy
  const confirmModel = !local && owner && desktop && hasRepo && enabled && resume && !online
  const hint = !local && !confirmModel && blocked && (!version || (ownerId === user && !busy))
    ? '<p class="muted" role="status">' + esc(blocked) + '</p>'
    : ''
  const initialize = local ? '' : confirmModel
    ? action('确认建库模型', 'initialize', 'primary')
    : version || !ownerId || (!admin && ownerId !== user)
      ? ''
      : blocked
        ? '<button type="button" class="soft" disabled>下载代码并初始化</button>'
        : action('下载代码并初始化', 'initialize', 'primary')
  const sourceControls = supportsLocal && owner && enabled && !busy
    ? action(local ? (graph.directoryBound ? '修改本地目录' : '配置本地目录') : '同步本地知识库', 'directory',
        local && graph.directoryBound ? 'soft' : 'primary') +
      (local ? action('切换为下载代码建库', 'repository') : '')
    : ''
  const sourceName = mode => mode === 'local' ? '同步本地知识库' : '下载代码并初始化'
  const modeStatus = (supportsLocal ? fact('建设方式', sourceName(graph.mode)) : '') +
    (version && graph.versionMode && graph.versionMode !== graph.mode
      ? fact('当前发布版本来源', sourceName(graph.versionMode)) : '')
  const localDetails = local ?
    fact('目录配置', graph.directoryBound ? '已绑定管理员桌面端' : '待配置') : ''
  const begin = enabled && version && can('req')
    ? button('AI 新建需求', 'startFirstRequirement', '', 'primary') +
      button('新建需求', 'manualRequirement', '', 'soft')
    : ''
  const setupStatus = (job?.stage || '')
  const downloading = /同步|下载|准备/.test(setupStatus)
  const uploading = /上传|候选|发布/.test(setupStatus)
  const started = job?.status === 'running'
  const checklist = [
    ['系统信息', true],
    ['成员与角色', (!admin && !!state.system.roles.length) || (state.settings?.users || []).some((user) => user.enabled && user.roles?.length)],
    ['绑定代码仓库（用于方案与开发）', hasRepo],
    ['指定知识库管理员', !!ownerId],
    ...(local
      ? [['配置本地目录', graph.directoryBound], ['检查并同步图谱', version, started]]
      : [['下载代码', version || (started && !downloading), started && downloading],
        ['生成业务知识', version || (started && uploading), started && !downloading && !uploading]]),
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
      ((hasRepo || supportsLocal) && !ownerId && admin ? action('指定知识库管理员', 'create', 'primary') : '') +
      (ownerId ? button('查看系统知识库', 'tab', 'graph') : '') +
      initialize + sourceControls + (local ? update : '') + begin + '</div>' + modeStatus + localDetails + hint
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
        ? fact('知识库管理员', ownerName) + modeStatus +
          fact('管理员建库服务', online ? '在线' : '离线') +
          (!local && state.system.repos?.length > 1 ? fact('联合建库', state.system.repos.length + ' 个仓库') +
            state.system.repos.map((r, i) => fact('仓库 ' + (i + 1), (r.name || r.source) + ' · ' + r.branch + ' · ' +
              (graph.commits?.find(c => c.bindingId === r.bindingId)?.sha.slice(0, 12) || '待建库'))).join('') : '') +
          fact('最近检查', formatTime(graph.checkedAt)) +
          fact('最近发布', formatTime(graph.updatedAt)) +
          (local ? localDetails : fact('自动更新', '每天 00:00（北京时间）')) +
          (stats
            ? fact(
                '业务覆盖',
                [stats.domains + ' 个领域', stats.flows + ' 条流程', stats.rules + ' 条规则'].join(' · '),
              )
            : '') +
          (progress ? '<p class="muted">' + esc(progress) + '</p>' : '') +
          (!local && owner && desktop && hasRepo && !online && enabled && !hint
            ? '<p class="muted">请在 DSH 确认建库模型。若持续离线，请检查插件版本和本机模型登录状态。</p>'
            : '') +
          hint
        : '<p class="muted">' +
          (hasRepo || supportsLocal ? '指定管理员后，在 DSH 中选择知识库建设方式。' : '请先绑定代码仓库。') +
          '</p>') +
      '<div class="tools">' +
      (!ownerId && admin && (hasRepo || supportsLocal) ? action('创建知识库', 'create', 'primary') : '') +
      (ownerId && admin ? action('移交管理员', 'owner') + action(enabled ? '停用' : '启用', 'enabled') : '') +
      initialize + sourceControls + begin +
      (!local && owner && hasRepo && enabled && version && !busy ? action('全量重建', 'rebuild') : '') +
      (owner && busy ? action('取消任务', 'cancel') : '') +
      (owner && enabled && versions?.some((entry) => entry !== version)
        ? action('回滚版本', 'rollback')
        : '') +
      update +
      (ownerId ? action('更新记录', 'jobs') : '') +
      action('刷新状态', 'reload') +
      '</div><div data-graph-jobs></div>'
  if (!compact && !local) panel.insertAdjacentHTML('beforeend', sharedProgress(job))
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
        local ? '配置本地知识库目录' : '同步本地知识库',
        '<p>输入 Claude Code 生成的 UA 图谱目录或项目根目录。</p>' +
        '<label>本地目录<input name="directory" required value="' + esc(saved?.directory ?? '') + '"></label>' +
        (local ? '' : '<p>启用后停止下载代码建库，已发布版本可继续使用。</p>'),
        '保存并检查更新',
        async ({ directory }) => {
          await request('save', directory.trim())
          return '正在检查本地知识库'
        },
      )
    },
    repository: () => {
      if (!hasRepo) throw Error('请先绑定代码仓库，再切换建设方式。')
      modal(
        '切换为下载代码建库',
        '<p>将停止检查本地目录。已发布版本可继续使用，切换后请在 DSH 确认建库模型。</p>',
        '确认切换',
        async () => {
          await api(path + '/mode', { mode: 'repository', modeRevision: graph.modeRevision })
          return '已切换为下载代码建库'
        },
      )
    },
    initialize: async () => {
      if (!desktop) return desktopGuide('下载代码并初始化', '系统管理 › 系统知识库')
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
    rebuild: () => desktop ? change('rebuild') : desktopGuide('全量重建', '系统管理 › 系统知识库'),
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
                    entry.trigger === 'scheduled' && (entry.mode ?? graph.mode) === 'local' ? '历史定时检查' : triggers[entry.trigger],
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
