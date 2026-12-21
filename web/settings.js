import { knowledgeAccess } from './policies.js'
import { mcpPanel } from './mcp.js'
import { aiSettings } from './skills.js'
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
  modal, close,
  notify, desktopGuide,
  table,
  date,
} from './ui.js'
import { current, timeLine, dateFields, readChange, status } from './time-fields.js'
const manage = (act, v) => api(route('manage/' + act), v)
const line = (key, value) =>
  '<div class="line"><span>' + key + '</span><div>' + esc(value || '—') + '</div></div>'
const title = (text, action = '') => '<div class="between"><h2>' + text + '</h2>' + action + '</div>'
const repositories = () => s.settings?.repos ?? s.system.repos ?? []
const repoName = r => r.name || r.source.split('/').filter(Boolean).at(-1).replace(/\.git$/, '')
const findRepo = id => repositories().find(r => r.bindingId === id)
const resetWarning = '<p class="muted">更换地址或分支后需重新关联目录，原文件保留。</p>'
const repoIcons = {
  book: '<path d="M5 19V6a3 3 0 0 1 3-3h11v14H8a2 2 0 0 0 0 4h11v-4M10 7h5"/>',
  branch: '<circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 3v12m12-6q0 8-9 9"/>',
  folder: '<path d="M3 7V5a1 1 0 0 1 1-1h6l3 3h7a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>',
}
const repoIcon = key => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${repoIcons[key]}</svg>`
function repositoryList(admin, enabled) {
  const repos = repositories()
  const add = admin && enabled ? button(repos.length ? '添加仓库' : '绑定仓库', 'addRepo', '', 'primary') : ''
  if (!repos.length) return empty('尚未绑定仓库', s.settings?.legacyRepo ? '请配置 HTTP 或 HTTPS 地址。' : '由系统管理员添加仓库。', add)
  return `<section class="panel repo-list">
    <div class="between repo-heading"><div><h2>代码仓库</h2><span id="repo-count" class="muted"></span></div>${add}</div>
    ${repos.map((r,i) => `<article class="repo-item" data-binding="${esc(r.bindingId)}">
      <div class="repo-info">
        <span class="repo-symbol">${repoIcon('book')}</span>
        <div class="repo-description">
          <div class="repo-name"><strong title="${esc(repoName(r))}">${esc(repoName(r))}</strong>
            ${i ? '' : '<span class="repo-primary">主仓库</span>'}
            <span class="repo-branch" title="分支 · ${esc(r.branch)}">${repoIcon('branch')}<code>${esc(r.branch)}</code></span>
          </div>
          <small title="${esc(r.source)}">${esc(r.source)}</small>
        </div>
      </div>
      <div class="repo-local">
        <span class="repo-state" role="status">${!enabled ? '系统已停用' : s.localGit ? '正在检查…' : '仅桌面端可关联'}</span>
        <div class="repo-path"></div>
      </div>
      <div class="repo-actions"><span></span><button type="button" class="repo-more" data-action="repoMore" data-id="${esc(r.bindingId)}" aria-label="更多操作 · ${esc(repoName(r))}" title="更多操作">•••</button></div>
    </article>`).join('')}</section>
    ${!s.localGit && enabled ? '<p class="muted">请打开 DSH 桌面插件设置本机目录。 '+button('查看 DSH 操作步骤','gitGuide')+'</p>' : ''}
    ${s.localGit && !s.localPaths && enabled ? '<p class="muted">请升级本机 Vibe 插件后选择目录。</p>' : ''}`
}
function showLocalCopy(row, copy, error = '') {
  const id = row.dataset.binding
  const repo = findRepo(id)
  const path = $('.repo-path',row)
  row.copy = copy
  const mismatch = copy?.path && copy.branch !== repo.branch
  path.innerHTML = error ? '<span class="error" role="alert">'+esc(error)+'</span>' :
    copy?.path ? `${repoIcon('folder')}<span title="${esc(copy.path)}">${esc(copy.path)}</span>
      <button type="button" data-action="copyLocalPath" data-id="${esc(id)}" title="复制路径" aria-label="复制路径">${repoIcon('copy')}</button>` : ''
  const state = $('.repo-state',row)
  state.textContent = error ? '检查失败' : mismatch ? '分支不符' : copy?.dirty ? '有改动' : copy?.path ? '已关联' : '未关联本机目录'
  state.classList.toggle('attention', !!(error || mismatch || copy?.dirty))
  state.classList.toggle('ready', !!copy?.path && !mismatch && !copy.dirty)
  $('.repo-actions span',row).innerHTML = error ? button('重新检查','localStatus',id) :
    copy?.path ? button('同步代码','localSync',id,'soft') : s.localPaths ? button('选择目录','pickRepo',id,'soft accent') : ''
  $('#repo-count').textContent = '本机已关联 ' + [...document.querySelectorAll('.repo-item')].filter(el => el.copy?.path).length + ' / ' + repositories().length
}
async function localCopy(row, action) {
  if (row.busy) return
  row.busy = true
  const bindingId = row.dataset.binding
  $('.repo-state',row).textContent = action === 'sync' ? '同步中…' : '检查中…'
  try {
    const copy = await api(route('local/' + action), { bindingId })
    if (row.isConnected) {
      showLocalCopy(row, copy)
      if (action === 'sync') notify('同步完成')
    }
  } catch (err) {
    if (row.isConnected) {
      showLocalCopy(row, row.copy, action === 'sync' ? '' : err.message)
      if (action === 'sync') notify(err.message)
    }
  } finally { row.busy = false }
}
async function pickRepo(id, row) {
  if (!s.localPaths || row.busy) return
  const r = findRepo(id)
  const root = route('local/')
  const result = await api(root + 'pick', { bindingId:id })
  if (result.cancelled || !row.isConnected || root !== route('local/')) return
  const empty = result.kind === 'empty'
  modal(repoName(r) + ' · ' + (empty ? '下载代码' : '关联已有副本'),
    line('仓库地址',r.source)+line('分支',r.branch)+line('本机目录',result.path)+
    '<p>' + (empty ? '目录为空，使用本机 Git 下载到此目录。' :
      '仓库地址和分支匹配，直接使用现有代码。' + (result.dirty ? '未提交的修改会保留。' : '')) + '</p>' +
    (row.copy?.path && row.copy.path !== result.path ? '<p>原目录和文件会保留。</p>' : ''),
    empty ? '下载并关联' : '确认关联', async () => {
      await api(root + 'associate', {bindingId:id, token:result.token})
      return empty ? '已下载并关联' : '已关联本机目录'
    }, {pending:empty ? '正在下载…' : '正在关联…'})
}
function repoMore(id, btn) {
  const r = findRepo(id)
  const row = btn.closest('.repo-item')
  const copy = row.copy
  const admin = s.settings && s.system.enabled
  const form = modal(repoName(r),line('仓库地址',r.source)+line('分支',r.branch)+
    (copy?.path ? line('本机路径',copy.path)+line('本地分支',copy.branch)+line('当前提交',copy.sha)+line('最近更新',date(copy.updated,true)) : '')+
    '<div class="tools">' +
    (s.system.enabled && s.localPaths ? button(copy?.path ? '更改本机目录' : '选择目录','pickRepo',id,'soft') : '')+
    (admin ? button('编辑系统仓库','bind',id) + (r !== repositories()[0] ? button('设为主仓库','makePrimary',id) : '') +
      (r !== repositories()[0] || repositories().length === 1 ? button('移除仓库','removeRepo',id,'danger link') : '') : '')+'</div>')
  const pick = $('[data-action=pickRepo]',form)
  if (pick) pick.onclick = async e => {
    e.stopPropagation()
    close()
    try { await pickRepo(id,row) } catch (err) { notify(err.message) }
  }
}
export function settings(ai) {
  const a = s.system,
    p = s.settings
  if (s.user.root) $('#adminTools').innerHTML = button('新建系统', 'newSystem', '', 'primary')
  const tabs = { profile: '系统档案', git: '代码仓库', knowledge: '企业知识库', ...(p && a.enabled ? { ai: 'AI 运行记录' } : {}), members: '成员与角色' }
  const requested = s.tab === 'graph' ? 'knowledge' : s.tab
  const tab = p || ['git', 'knowledge'].includes(requested) ? requested || 'profile' : 'profile'
  let html =
    a.enabled || p
      ? '<div class="segment settings-tabs">' +
        Object.entries(tabs)
          .filter(([key]) => p || key !== 'members')
          .map(([k, v]) => button(v, 'tab', k, tab === k || (k === 'knowledge' && ['access', 'dictionary'].includes(tab)) ? 'selected' : ''))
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
  if (tab === 'git') html += repositoryList(p, a.enabled)
  if (p && a.enabled && ['knowledge', 'access', 'dictionary'].includes(tab)) {
    html += '<div class="kb-pages">' + Object.entries({ knowledge: '知识库连接', access: 'AI 使用授权', dictionary: '业务字典' })
      .map(([k, v]) => button(v, 'tab', k, tab === k ? 'soft selected' : 'link')).join('') + '</div>'
    if (tab === 'access' && ai) html += knowledgeAccess(ai)
    if (tab === 'dictionary' && ai) html += '<div class="panel sk-library">' + mcpPanel(ai) + '</div>'
  }
  if (tab === 'knowledge') {
    html += '<div class="knowledge-layout"><section class="block" id="knowledge">正在读取知识库配置…</section></div>'
  }
  if (tab === 'ai' && ai) html += aiSettings(ai)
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
  if (tab === 'git' && s.localGit && a.enabled)
    for (const row of document.querySelectorAll('.repo-item')) void localCopy(row,'status')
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
    r ? '编辑系统仓库' : repositories().length ? '添加仓库' : '绑定仓库',
    field('仓库用途', 'name', r?.name, 'maxlength="80" placeholder="如前端、后端、订单模块"') +
      field('仓库地址', 'source', r?.source, 'required type="url" maxlength="1000" placeholder="http://git.example.com/team/project.git"') +
      field('分支', 'branch', r?.branch || 'main', 'required maxlength="160"') +
      '<p class="muted">优先使用 HTTPS，不要在地址中填写账号或令牌。</p>' +
      (r ? resetWarning : ''),
    '保存配置',
    async v => {
      await manage('bind', { ...v, operation: r ? 'replace' : 'add', bindingId: r?.bindingId })
      return '仓库配置已保存'
    },
    { cls: 'repo-dialog' },
  )
}
function changeRepo(operation, id) {
  const r = findRepo(id)
  const remove = operation === 'remove'
  return modal(remove ? '移除仓库' : '设为主仓库',
    line('仓库地址', r.source) + line('分支', r.branch) +
      (remove ? '<p>移除后保留本地副本和历史记录，无法继续同步或交付该绑定。</p>' : '') +
      (remove ? '' : '<p>主仓库优先作为编码目标，切换不改变联合分析范围。</p>'),
    remove ? '确认移除' : '确认切换',
    async () => {
      await manage('bind', { operation, bindingId: r.bindingId })
      return remove ? '已移除仓库' : '已切换主仓库'
    }, { destructive: true })
}
export const settingsActions = {
  tab: (k) => {
    s.tab = k
    if (['ai', 'access', 'dictionary'].includes(k)) return s.refresh()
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
  bind: id => editRepo(findRepo(id)),
  addRepo: () => editRepo(),
  makePrimary: id => changeRepo('primary',id),
  removeRepo: id => changeRepo('remove',id),
  repoMore,
  pickRepo: (id,btn) => pickRepo(id,btn.closest('.repo-item')),
  localStatus: (id,btn) => localCopy(btn.closest('.repo-item'),'status'),
  localSync: (id,btn) => localCopy(btn.closest('.repo-item'),'sync'),
  gitGuide: () => desktopGuide('选择目录或同步代码', '系统管理 › 代码仓库'),
  copyLocalPath: async (id,btn) => {
    const path = btn.closest('.repo-item').copy?.path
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
    field('服务器地址', 'origin', connection?.origin || '', 'required type="url" placeholder="https://weknora.example.com"') +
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
