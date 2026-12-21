import {
  $,
  esc,
  state as s,
  api,
  roles,
  can,
  route,
  option,
  button,
  empty,
  field,
  modal,
  notify, desktopGuide,
  table,
  date,
} from './ui.js'
import { current, timeLine, dateFields, readChange, status } from './time-fields.js'
const manage = (act, v) => api(route('manage/' + act), v)
const line = (key, value) =>
  '<div class="line"><span>' + key + '</span><div>' + esc(value || '—') + '</div></div>'
const title = (text, action = '') => '<div class="between"><h2>' + text + '</h2>' + action + '</div>'
let selectedRepo
const repositories = () => s.settings?.repos ?? s.system.repos ?? []
const currentRepo = () => repositories().find(r => r.bindingId === selectedRepo) ?? repositories()[0]
const resetWarning = '<p>仓库变更不影响企业知识库。新增和换绑的仓库需单独授权 AI 分析。</p>'
const selectedScope = () => s.settings.repositoryScopes[currentRepo().bindingId] ?? {}
function showLocalCopy(container, copy) {
  container.innerHTML = copy?.path
    ? line('本机路径', copy.path) +
      line('本地分支', copy.branch || '未切换到分支') +
      line('当前提交', copy.sha) +
      line('最近更新', date(copy.updated, true)) +
      (copy.dirty ? '<p class="muted">本地有未提交的改动，提交或处理改动后即可同步。</p>' : '') +
      '<div class="tools">' +
      button('同步代码', 'localSync', '', 'primary') +
      button('复制路径', 'copyLocalPath', '', 'soft') +
      '</div>'
    : '<p class="muted">此设备尚未下载仓库。下载时使用本机 Git 凭据。</p>' +
      button('下载代码', 'localDownload', '', 'primary')
  container.localPath = copy?.path
}
async function localCopy(action) {
  if (!s.localGit) return desktopGuide(action === 'sync' ? '同步代码' : '下载代码', '系统管理 › 代码仓库')
  const container = $('#local-copy')
  const { bindingId } = currentRepo()
  container.innerHTML =
    '<p class="muted" role="status">' +
    { status: '正在检查本地副本…', download: '正在下载代码…', sync: '正在同步代码…' }[action] +
    '</p>'
  try {
    const copy = await api(route('local/' + action), { bindingId })
    if (container.isConnected) showLocalCopy(container, copy)
  } catch (error) {
    if (!container.isConnected) return
    container.innerHTML =
      '<p class="error" role="alert">' +
      esc(error.message) +
      '</p>' +
      button('重新检查', 'localStatus', '', 'soft') +
      (action === 'download' ? button('下载代码', 'localDownload', '', 'primary') : '') +
      (action === 'sync' ? button('同步代码', 'localSync', '', 'primary') : '')
  }
}
export function settings() {
  const a = s.system,
    p = s.settings
  if (s.user.root) $('#adminTools').innerHTML = button('新建系统', 'newSystem', '', 'primary')
  const tabs = { profile: '系统档案', git: '代码仓库', knowledge: '企业知识库', members: '成员与角色' }
  const requested = s.tab === 'graph' ? 'knowledge' : s.tab
  const tab = p || ['git', 'knowledge'].includes(requested) ? requested || 'profile' : 'profile'
  let html =
    a.enabled || p
      ? '<div class="segment settings-tabs">' +
        Object.entries(tabs)
          .filter(([key]) => p || key !== 'members')
          .map(([k, v]) => button(v, 'tab', k, tab === k ? 'selected' : ''))
          .join('') +
        '</div>'
      : ''
  if (tab === 'profile') {
    html +=
      (p ? '<div class="profile">' : '') +
      '<section class="block">' +
      title('系统档案', p ? button('编辑档案', 'editSystem') : '') +
      line('系统名称', a.name) +
      line('系统编码', a.code) +
      line('系统简介', a.description) +
      line('使用状态', a.enabled ? '已启用' : '已停用') +
      line('我的角色', s.user.root ? '超级管理员 · 全部权限' : a.roles.map((r) => roles[r]).join('、')) +
      (a.enabled
        ? '<div class="line"><span>初始化时间</span><div>' +
          button(timeLine(current(null, 'init')), 'timeline', '0:init') +
          '　' +
          status(current(null, 'init')) +
          '</div></div>'
        : '') +
      '</section>'
    if (p) {
      html +=
        '<section class="block">' +
        title('代码仓库', button('管理仓库', 'tab', 'git')) +
        line('仓库数量', String(repositories().length)) +
        line('主仓库分支', (a.repo || p.repo)?.branch || '尚未绑定') +
        '</section>' +
        '<section class="block">' +
        title('系统成员', button('管理成员', 'tab', 'members')) +
        line('成员数量', p.users.filter((u) => u.roles).length + ' 人') +
        '</section></div>' +
        button(a.enabled ? '停用系统' : '启用系统', 'toggleSystem', '', a.enabled ? 'danger link' : 'link')
    }
  }
  if (tab === 'git') {
    const repos = repositories()
    const r = currentRepo()
    const primary = r === repos[0]
    html += r
      ? '<section class="block">' +
        title('Git 仓库', a.enabled && p ? button('添加仓库', 'addRepo', '', 'primary') : '') +
        (repos.length > 1
          ? '<label>选择仓库<select id="repo-select">' +
            repos.map((item, i) => option(item.bindingId,
              (i ? '' : '主仓库 · ') + (item.name || item.source) + ' · ' + item.branch, r.bindingId)).join('') +
            '</select></label>'
          : '') +
        (r.name ? line('仓库名称', r.name) : '') +
        line('仓库地址', r.source) +
        line('绑定分支', r.branch) +
        (r.source.startsWith('http:') ? '<p class="muted">HTTP 明文传输代码和凭据，请仅在可信网络中使用。</p>' : '') +
        (a.enabled && p ? '<div class="tools">' + button('重新绑定', 'bind') +
          (!primary ? button('设为主仓库', 'makePrimary') : '') +
          (!primary || repos.length === 1 ? button('移除仓库', 'removeRepo', '', 'link danger') : '') + '</div>' : '') +
        '<p class="muted">企业知识库独立于仓库配置。AI 方案和开发设计会同时检索各仓库在对应阶段获授权的目录。</p>' +
        (s.analysisEnabled && a.enabled && p
          ? title('AI 代码外发范围', button('配置技术阶段授权', 'analysisScope', '', 'soft')) +
            line('当前仓库 · 方案设计', selectedScope().design ? selectedScope().directories.join('、') : '未授权') +
            line('当前仓库 · 代码开发', selectedScope().development ? selectedScope().directories.join('、') : '未授权') +
            (repos.length > 1 ? line('联合分析范围', ['design', 'development'].map((key,i) =>
              ['方案 ', '开发 '][i] + repos.filter(x => p.repositoryScopes[x.bindingId]?.[key]).length + '/' + repos.length + ' 个仓库').join(' · ')) : '')
          : '') +
        '</section><section class="block">' +
        title('本地副本') +
        (s.localGit && a.enabled
          ? '<div id="local-copy"></div>'
          : '<p class="muted">' +
            (a.enabled
                ? '请打开 DSH 桌面插件，使用本机 Git 凭据下载或同步代码。'
                : '启用系统后可下载代码。') +
            '</p>' + (a.enabled ? '<div class="tools">' + button('查看 DSH 操作步骤', 'gitGuide', '', 'soft') + '</div>' : '')) +
        '</section>'
      : empty(
          '尚未绑定仓库',
          p?.legacyRepo
            ? '旧仓库使用本地路径，请配置可供成员访问的 HTTP 或 HTTPS 地址。'
            : '由系统管理员配置仓库地址和分支。',
          a.enabled && p ? button('绑定仓库', 'bind', '', 'primary') : '',
        )
  }
  if (tab === 'knowledge') {
    html += '<div class="knowledge-layout"><section class="block" id="knowledge">正在读取知识库配置…</section></div>'
  }
  if (tab === 'members') {
    html +=
      '<div class="subbar">' +
      title(
        '系统成员',
        (p.maintainers?.length ? button('移交需求', 'transfer', '', 'soft') : '') +
          button('添加成员', 'member', '', 'primary'),
      ) +
      '</div>' +
      table(
        ['姓名', '账号', '角色', '操作'],
        p.users
          .filter((u) => u.roles)
          .map((u) => [
            esc(u.name) + (u.enabled ? '' : ' · 已停用'),
            esc(u.username),
            '<div class="role-list">' +
              u.roles.map((r) => '<span>' + roles[r] + '</span>').join('') +
              '</div>',
            u.root
              ? '超级管理员 · 全部权限'
              : button('配置角色', 'member', u.id) +
                (u.id !== s.user.id ? '　' + button('移除', 'remove', u.id, 'link danger') : ''),
          ]),
      )
  }
  $('#workspace').innerHTML = '<div class="settings">' + html + '</div>'
  if ($('#knowledge')) void knowledgePanel($('#knowledge'), !!p)
  if ($('#repo-select')) $('#repo-select').onchange = e => {
    selectedRepo = e.target.value
    settings()
  }
  if ($('#local-copy')) void localCopy('status')
}
export function accounts() {
  $('#adminTools').innerHTML = button('新建账号', 'user', '', 'primary')
  $('#workspace').innerHTML = table(
    ['姓名', '登录账号', '账号类型', '状态', '操作'],
    s.accounts.map((u) => [
      esc(u.name),
      esc(u.username),
      u.root ? '超级管理员' : '成员',
      u.enabled ? '正常' : '已停用',
      button('编辑', 'user', u.id),
    ]),
  )
}
function systemForm(a) {
  const fields =
    field('系统名称', 'name', a?.name) +
    field(
      '系统编码',
      'code',
      a?.code,
      a
        ? 'disabled'
        : 'required pattern="[a-zA-Z][a-zA-Z0-9_\\-]{1,15}" placeholder="2–16 位，字母开头，如 EAM"',
    ) +
    field(
      '系统简介',
      'description',
      a?.description,
      'rows="4" maxlength="3000" placeholder="简单描述系统用途和业务范围"',
      true,
    )
  modal(
    a ? '编辑档案' : '新建系统',
    fields +
      (a
        ? ''
        : '<details class="time-entry"><summary>初始化时间　<span>可选</span></summary>' +
          dateFields() +
          '</details><p class="muted">你已拥有全部阶段权限，创建后可在「成员与角色」为同事分配角色。</p>'),
    a ? '保存' : '创建',
    async (v) => {
      if (a) await manage('profile', v)
      else {
        const result = await api('systems', { ...v, timing: readChange(v, null) })
        localStorage.setItem('vibe.system.' + s.user.id, result.id)
        s.tab = 'profile'
      }
    },
  )
}
function editRepo(r) {
  return modal(
    r ? '重新绑定' : repositories().length ? '添加仓库' : '绑定仓库',
    field('仓库名称', 'name', r?.name, 'maxlength="80" placeholder="如前端、后端、订单模块"') +
      field('仓库地址', 'source', r?.source, 'required maxlength="500" type="url" maxlength="1000" placeholder="http://git.example.com/team/project.git"') +
      field('分支', 'branch', r?.branch || 'main', 'required maxlength="160"') +
      '<p class="muted">支持 HTTP 和 HTTPS。HTTP 明文传输代码和凭据，仅限可信网络。请勿在地址中填写账号或令牌。成员使用个人 Git 凭据访问，读写权限由 Git 仓库管理。</p>' +
      (repositories().length ? resetWarning : ''),
    '保存配置',
    async v => {
      const saved = await manage('bind', { ...v, operation: r ? 'replace' : 'add', bindingId: r?.bindingId })
      selectedRepo = saved.bindingId
      return '仓库配置已保存'
    },
    { cls: 'repo-dialog' },
  )
}
function changeRepo(operation) {
  const r = currentRepo()
  const remove = operation === 'remove'
  return modal(remove ? '移除仓库' : '设为主仓库',
    line('仓库地址', r.source) + line('分支', r.branch) +
      (remove ? '<p>移除后保留本地副本和历史记录，无法继续同步或交付该绑定。</p>' : '') +
      (remove ? resetWarning : '<p>主仓库优先作为编码目标，切换不改变联合分析范围。</p>'),
    remove ? '确认移除' : '确认切换',
    async () => {
      await manage('bind', { operation, bindingId: r.bindingId })
      selectedRepo = undefined
      return remove ? '已移除仓库' : '已切换主仓库'
    }, { destructive: true })
}
export const settingsActions = {
  tab: (k) => {
    s.tab = k
    settings()
  },
  newSystem: () => systemForm(),
  editSystem: () => systemForm(s.system),
  toggleSystem: async () => {
    const action = s.system.enabled ? '停用' : '启用'
    modal(
      action + '系统',
      '<p>确定' +
        action +
        '「' +
        esc(s.system.name) +
        '」？</p>' +
        (s.system.enabled ? '<p class="muted">停用后成员不能访问业务记录，系统管理员可重新启用。</p>' : ''),
      '确认' + action,
      async () => {
        await manage('enabled', { enabled: !s.system.enabled })
      },
      { destructive: s.system.enabled },
    )
  },
  user: (id) => {
    const u = s.accounts.find((x) => x.id === Number(id)),
      self = u?.id === s.user.id
    modal(
      u ? '编辑账号' : '新建账号',
      field('姓名', 'name', u?.name) +
        field(
          '登录账号',
          'username',
          u?.username,
          u
            ? 'disabled'
            : 'required pattern="[a-zA-Z0-9_.\\-]{2,40}" placeholder="字母、数字、点、横线或下划线"',
        ) +
        (self
          ? ''
          : field(
              u ? '重置密码（留空不变）' : '初始密码',
              'password',
              '',
              (u ? '' : 'required ') +
                'type="password" minlength="8" maxlength="128" autocomplete="new-password" placeholder="至少 8 位"',
            )) +
        (u && !self
          ? '<label>账号状态<select name="enabled">' +
            option(true, '正常', u.enabled) +
            option(false, '停用', u.enabled) +
            '</select></label>'
          : ''),
      '保存',
      async (v) => {
        if (!v.password) delete v.password
        await api(u ? 'users/' + id : 'users', { ...v, enabled: v.enabled !== 'false' })
      },
    )
  },
  transfer: () => {
    const sources = s.settings.maintainers
    const targets = s.settings.users.filter((u) => u.enabled && u.roles?.includes('req'))
    if (!targets.length) throw new Error('请先为接替者配置需求角色')
    modal(
      '移交需求',
      '<p>将原维护人在当前系统的全部需求和未完成的需求轮次移交给接替者。</p>' +
        '<label>原维护人<select name="from">' +
        sources.map((u) => option(u.uid, u.name + ' · ' + u.count + ' 条需求')).join('') +
        '</select></label><label>接替者<select name="to">' +
        targets.map((u) => option(u.id, u.name + ' · ' + u.username)).join('') +
        '</select></label>' +
        field('移交原因', 'reason', '', 'required maxlength="500"', true),
      '确认移交',
      async (v) => {
        const result = await manage('transfer', v)
        return '已移交 ' + result.transferred + ' 条需求'
      },
    )
  },
  member: (id) => {
    const list = s.settings.users.filter((u) => (id ? u.id === Number(id) : !u.roles && u.enabled))
    if (!list.length) throw new Error('没有可添加的账号，请先由超级管理员新建账号')
    const u = list[0]
    modal(
      id ? '配置角色' : '添加成员',
      '<label>成员<select name="uid">' +
        list.map((p) => option(p.id, p.name + ' · ' + p.username)).join('') +
        '</select></label><fieldset class="role-options"><legend>系统角色（可多选）</legend>' +
        Object.entries(roles)
          .map(
            ([r, name]) =>
              '<label><input type="checkbox" name="roles" value="' +
              r +
              '" ' +
              (u.roles?.includes(r) ? 'checked' : '') +
              '>' +
              name +
              '</label>',
          )
          .join('') +
        '</fieldset>',
      '保存',
      async (v, f) => {
        const roles = new FormData(f).getAll('roles')
        if (!roles.length) throw new Error('请至少选择一个角色')
        await manage('member', { uid: v.uid, roles })
      },
    )
  },
  remove: async (id) => {
    const user = s.settings.users.find((u) => u.id === Number(id))
    modal(
      '移除成员',
      '<p>确定从「' + esc(s.system.name) + '」移除 ' + esc(user.name) + '？历史记录会保留。</p>',
      '确认移除',
      async () => {
        await manage('member', { uid: id, roles: [] })
      },
      { destructive: true },
    )
  },
  analysisScope: () =>
    modal(
      '方案与开发 · AI 代码外发范围',
      line('当前仓库', currentRepo().name || currentRepo().source) +
        line('分支', currentRepo().branch) +
        '<p>启用相应技术阶段后，桌面 DSH 可将授权目录内的文件名及相关源码片段发送至 DeepSeek。请排除机密、个人信息和禁止外发的文件。</p>' +
        field(
          '允许的相对目录，每行一个',
          'scope',
          selectedScope().directories?.join('\n'),
          'rows="5" placeholder="例如 src 或 tests"',
          true,
        ) +
        '<label><input type="checkbox" name="design" ' +
        (selectedScope().design ? 'checked' : '') +
        '> 授权方案设计使用上述范围</label>' +
        '<label><input type="checkbox" name="development" '+(selectedScope().development?'checked':'')+'> 授权开发会话将范围内的实现与测试文件、差异及运行结果发送至 DeepSeek。确认设计后在隔离副本编码、自测</label>' +
        '<p class="muted">输入 . 代表全部可检索目录。留空关闭当前仓库的代码分析，重新绑定后需重新授权。</p>',
      '保存范围',
      async (v) => {
        await manage('analysis', {
          bindingId: currentRepo().bindingId,
          deepseek: true,
          design: v.design === 'on', development:v.development==='on',
          directories: v.scope
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean),
        })
        return '已更新分析范围'
      },
    ),
  bind: () => editRepo(currentRepo()),
  addRepo: () => editRepo(),
  makePrimary: () => changeRepo('primary'),
  removeRepo: () => changeRepo('remove'),
  localStatus: () => localCopy('status'),
  localDownload: () => localCopy('download'),
  localSync: () => localCopy('sync'),
  gitGuide: () => desktopGuide('下载代码或同步代码', '系统管理 › 代码仓库'),
  copyLocalPath: async () => {
    const path = $('#local-copy')?.localPath
    if (path) {
      await navigator.clipboard.writeText(path)
      notify('已复制本机路径')
    }
  },
}

async function knowledgePanel(panel, admin) {
  const root = route('')
  if (!s.system.enabled) {
    panel.textContent = '请先启用系统，再管理知识库。'
    return
  }
  let k
  try {
    k = await api(root + 'knowledge')
  } catch (err) {
    panel.innerHTML = '<p class="error">' + esc(err.message) + '</p>' + button('重新加载', 'tab', 'knowledge')
    return
  }
  if (!panel.isConnected) return
  const { state, revision, connection } = k
  const bound = state !== 'unbound'
  const active = state === 'active'
  const tool = (id, label, cls = 'soft') =>
    '<button type="button" class="' + cls + '" id="kb-' + id + '">' + esc(label) + '</button>'
  panel.innerHTML =
    title('企业知识库') +
    line('绑定状态', active ? '已绑定' : bound ? '已停用' : '未绑定') +
    (bound
      ? '<div id="kb-current">' + line('知识库', k.name || '来源不可用，请联系系统管理员') + '</div>' +
        line('知识库使用', k.model ? '允许模型参考知识片段' : '仅限人工查阅') +
        '<div id="kb-verified">' + line('最近验证', k.verified ? date(k.verified, true) : '暂无记录') + '</div>'
      : '<p class="muted">配置 WeKnora 后，系统成员可以在各业务阶段检索知识。</p>') +
    '<div class="tools">' +
    (active ? tool('check', '验证连接') : '') +
    (admin && bound ? tool('unbind', '解除绑定', 'link danger') : '') +
    '</div><p id="kb-status" role="status"></p>'
  const status = $('#kb-status', panel)
  async function probe(btn, path, body, message, feedback = status) {
    btn.disabled = true
    feedback.className = 'muted'
    feedback.textContent = '正在连接 WeKnora…'
    try {
      const r = await api(root + path, body)
      if (!panel.isConnected) return
      feedback.textContent = message
      return r
    } catch (err) {
      if (!panel.isConnected) return
      feedback.className = 'error'
      feedback.textContent = err.message
    } finally {
      btn.disabled = false
    }
  }
  const check = $('#kb-check', panel)
  if (check) check.onclick = async () => {
    const result = await probe(check, 'knowledge/check', { revision }, '连接正常，检索接口可用。')
    if (!result) return
    $('#kb-current', panel).innerHTML = line('知识库', result.name)
    $('#kb-verified', panel).innerHTML = line('最近验证', date(result.verified, true))
  }
  if (!admin) return
  const unbind = $('#kb-unbind', panel)
  if (unbind) unbind.onclick = () => modal('解除绑定',
    '<p>将移除当前系统的知识库绑定，保留历史记录及 WeKnora 中的文档。</p>', '解除绑定',
    async () => {
      await api(root + 'manage/knowledge-unbind', { revision })
      return '已解除绑定'
    }, { destructive: true })

  const setup = document.createElement('section')
  setup.className = 'block knowledge-setup'
  panel.after(setup)
  setup.innerHTML = title(bound ? '修改连接配置' : '连接 WeKnora') +
    '<p class="muted">填写服务地址和账号，测试连接后从列表中选择知识库。</p>' +
    '<form id="knowledge-connect-form">' +
    field('服务器地址', 'origin', connection?.origin || '', 'required maxlength="500" type="url" placeholder="https://weknora.example.com"') +
    field('登录用户', 'email', connection?.email || '', 'required maxlength="254" type="text" placeholder="用户名或邮箱" autocomplete="username"') +
    field('登录密码', 'password', '', 'type="password" maxlength="4096" autocomplete="current-password" ' +
      (connection?.hasPassword ? 'placeholder="留空使用已保存密码"' : 'required')) +
    '<div class="tools">' + tool('connect', '测试连接', 'primary') + '</div>' +
    '<p id="kb-feedback" role="status"></p>' +
    '<div id="kb-options" hidden><label>选择知识库<select name="kb" required></select></label>' +
    '<p class="muted">该库将供本系统所有成员查询，命中片段可发送给 DSH 模型。请确认共享范围。</p>' +
    '<div class="tools"><button id="kb-save" class="primary" type="submit">保存配置</button></div></div>' +
    '</form>'
  const form = $('#knowledge-connect-form', setup)
  const options = $('#kb-options', setup)
  const select = $('select', options)
  const connect = $('#kb-connect', setup)
  const save = $('#kb-save', setup)
  const feedback = $('#kb-feedback', setup)
  const password = form.elements.password
  let verifiedBody
  let generation = 0
  function credentials() {
    return { revision, origin: form.elements.origin.value.trim(), email: form.elements.email.value.trim(),
      password: password.value }
  }
  function sameAccount(body) {
    try {
      return connection?.hasPassword && new URL(body.origin).origin === connection.origin && body.email === connection.email
    } catch { return false }
  }
  function invalidate() {
    generation++
    verifiedBody = undefined
    options.hidden = true
    select.required = false
    save.disabled = true
    feedback.textContent = ''
    password.required = !sameAccount(credentials())
    password.placeholder = password.required ? '请输入登录密码' : '留空使用已保存密码'
    const marker = password.parentElement.querySelector('.required')
    if (marker) marker.hidden = !password.required
  }
  if (connection?.hasPassword) password.insertAdjacentHTML('beforebegin', '<span aria-hidden="true" class="required">*</span>')
  invalidate()
  for (const input of form.querySelectorAll('input')) {
    input.oninput = invalidate
    input.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing) return
      e.preventDefault()
      connect.click()
    }
  }
  select.onchange = () => { save.disabled = !select.value }
  connect.onclick = async () => {
    invalidate()
    if (!form.reportValidity()) return
    const body = credentials()
    const request = generation
    const r = await probe(connect, 'manage/knowledge-connect', body, '', feedback)
    if (request !== generation || JSON.stringify(credentials()) !== JSON.stringify(body)) {
      invalidate()
      feedback.className = 'muted'
      feedback.textContent = '连接信息已修改，请重新测试连接。'
      return
    }
    if (!r) return
    if (!r.options?.length) {
      feedback.textContent = '连接成功，当前账号没有可访问的知识库。请检查 WeKnora 中的共享权限。'
      return
    }
    verifiedBody = body
    const current = sameAccount(body) && r.options.some(x => x.kb === k.kb) ? k.kb : ''
    const counts = new Map()
    for (const x of r.options) counts.set(x.name, (counts.get(x.name) || 0) + 1)
    select.innerHTML = '<option value="" disabled>请选择知识库</option>' +
      r.options.map(x => option(x.kb, counts.get(x.name) > 1 ? x.name + '（' + x.kb + '）' : x.name, current)).join('')
    select.value = current
    select.required = true
    save.disabled = !current
    options.hidden = false
    feedback.textContent = '连接成功，可选 ' + r.options.length + ' 个知识库。保存后生效。'
    select.focus()
  }
  form.onsubmit = async e => {
    e.preventDefault()
    if (!verifiedBody) return connect.click()
    if (save.disabled || !select.value) return
    if (JSON.stringify(credentials()) !== JSON.stringify(verifiedBody)) return connect.click()
    form.inert = true
    try {
      const result = await probe(save, 'manage/knowledge-save',
        { ...verifiedBody, kb: select.value }, '知识库已绑定', feedback)
      if (result && panel.isConnected) {
        password.value = ''
        verifiedBody = undefined
        await s.refresh('知识库已绑定')
        notify('知识库已绑定')
      }
    } finally {
      form.inert = false
    }
  }
}
