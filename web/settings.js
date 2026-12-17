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
  notify,
  table,
  date,
} from './ui.js'
import { current, timeLine, dateFields, readChange, status } from './time-fields.js'
const manage = (act, v) => api(route('manage/' + act), v)
const line = (key, value) =>
  '<div class="line"><span>' + key + '</span><div>' + esc(value || '—') + '</div></div>'
const title = (text, action = '') => '<div class="between"><h2>' + text + '</h2>' + action + '</div>'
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
  const container = $('#local-copy')
  const { bindingId } = s.system.repo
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
  const tabs = { profile: '系统档案', git: '代码仓库', members: '成员与角色' }
  const tab = p || s.tab === 'git' ? s.tab || 'profile' : 'profile'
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
        line('当前分支', a.repo?.branch || '尚未绑定') +
        '</section>' +
        '<section class="block">' +
        title('系统成员', button('管理成员', 'tab', 'members')) +
        line('成员数量', p.users.filter((u) => u.roles).length + ' 人') +
        '</section></div>' +
        button(a.enabled ? '停用系统' : '启用系统', 'toggleSystem', '', a.enabled ? 'danger link' : 'link')
    }
  }
  if (tab === 'git') {
    const r = a.repo
    html += r
      ? '<section class="block">' +
        title('Git 仓库', a.enabled && p ? button('重新绑定', 'bind') : '') +
        line('仓库地址', r.source) +
        line('绑定分支', r.branch) +
        (s.analysisEnabled && a.enabled && p
          ? title('代码分析授权', button('配置需求分析', 'analysisScope', '', 'soft')) +
            line('方案设计', p.design ? p.directories.join('、') : '未授权') + line('代码开发',p.development?p.directories.join('、'):'未授权')
          : '') +
        '</section><section class="block">' +
        title('本地副本') +
        (s.localGit && a.enabled
          ? '<div id="local-copy"></div>'
          : '<p class="muted">' +
            (a.enabled
              ? '请打开 DSH 桌面插件，使用本机 Git 凭据下载或同步代码。'
              : '启用系统后可下载代码。') +
            '</p>') +
        '</section>'
      : empty(
          '尚未绑定仓库',
          p?.legacyRepo
            ? '旧仓库使用本地路径，请配置可供成员访问的 HTTPS 地址。'
            : '由系统管理员配置仓库地址和分支。',
          a.enabled && p ? button('绑定仓库', 'bind', '', 'primary') : '',
        )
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
        '</select></label><fieldset><legend>系统角色（可多选）</legend>' +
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
      '需求、方案与开发 · 本地 Git 授权',
      '<p>保存非空范围即授权通过桌面 DSH 将目录内文件名及相关源码片段发送至 DeepSeek。请排除机密、个人信息和禁止外发的文件。</p>' +
        field(
          '允许的相对目录，每行一个',
          'scope',
          s.settings.directories?.join('\n'),
          'rows="5" placeholder="例如 src 或 tests"',
          true,
        ) +
        '<label><input type="checkbox" name="design" ' +
        (s.settings.design ? 'checked' : '') +
        '> 同时授权方案设计使用上述范围</label>' +
        '<label><input type="checkbox" name="development" '+(s.settings.development?'checked':'')+'> 授权开发会话将范围内的实现与测试文件、差异及运行结果发送至 DeepSeek。确认设计后在隔离副本编码、自测</label>' +
        '<p class="muted">输入 . 代表全部可检索目录。留空关闭代码分析，重新绑定后需重新授权。</p>',
      '保存范围',
      async (v) => {
        await manage('analysis', {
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
  bind: () => {
    const r = s.system.repo
    return modal(
      r ? '重新绑定' : '绑定仓库',
      field('仓库地址', 'source', r?.source, 'required type="url" maxlength="1000" placeholder="https://…"') +
        field('分支', 'branch', r?.branch || 'main') +
        '<p class="muted">成员可在 DSH 桌面插件中使用自己的 Git 凭据下载。</p>',
      '保存配置',
      async (v) => {
        await manage('bind', v)
        return '仓库配置已保存'
      },
      { cls: 'repo-dialog' },
    )
  },
  localStatus: () => localCopy('status'),
  localDownload: () => localCopy('download'),
  localSync: () => localCopy('sync'),
  copyLocalPath: async () => {
    const path = $('#local-copy')?.localPath
    if (path) {
      await navigator.clipboard.writeText(path)
      notify('已复制本机路径')
    }
  },
}
