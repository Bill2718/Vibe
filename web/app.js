import {
  $,
  esc,
  state as s,
  api,
  menus,
  roles,
  can,
  route,
  option,
  button,
  empty,
  field,
  data,
  modal,
  feedback,
  close,
} from './ui.js'
import { settings, accounts, settingsActions } from './settings.js'
import { board, docActions } from './documents.js'
import { switcher, scheduleActions, scheduleBoard } from './schedule.js'
import { timeOps, returnFromTime } from './timeline.js'
import { ganttBoard } from './gantt.js'
import { indexTime } from './time-fields.js'
const app = $('#app')
function resetTime(view = 'results') {
  s.view = view
  s.timeFilter = null
  s.timePage = null
  s.calendar = null
}
window.addEventListener('beforeunload', (e) => {
  if (s.timePage?.dirty) {
    e.preventDefault()
    e.returnValue = true
  }
})

const brand = '<div class="brand"><img src="vibe.svg" alt=""><strong>Vibe</strong><span>研发管理</span></div>'
const exit =
  window.parent !== window
    ? '<button class="x" title="返回 DSH" aria-label="返回 DSH" data-action="exit">×</button>'
    : ''
const activeKey = () => 'vibe.system.' + s.user.id
let seq = 0
s.expired = () => {
  resetTime()
  seq++
  app.inert = false
  close(true)
  Object.assign(s, {
    user: null,
    system: null,
    systems: [],
    records: [],
    settings: null,
    accounts: [],
    page: 'req',
    filter: null,
    byId: null,
    tab: 'profile',
  })
  app.innerHTML =
    '<div class="login">' +
    exit +
    '<form>' +
    brand +
    '<h1>登录工作台</h1>' +
    field('账号', 'username', '', 'required autocomplete="username" placeholder="输入账号"') +
    field(
      '密码',
      'password',
      '',
      'type="password" required autocomplete="current-password" placeholder="输入密码"',
    ) +
    '<div class="error" role="alert"></div><button type="submit" class="primary">登录</button></form></div>'
  $('form', app).onsubmit = async (e) => {
    e.preventDefault()
    const btn = $('button[type=submit]', app)
    btn.disabled = true
    try {
      await api('login', data(e.target))
      await s.refresh()
    } catch (err) {
      feedback(err)
    } finally {
      btn.disabled = false
    }
  }
}
function shell() {
  const a = s.system
  const roleNames = a?.roles.map((r) => roles[r]).join('、')
  const identity =
    s.page === 'users'
      ? '<h1>账号管理</h1><p>平台账号与登录权限</p>'
      : a
        ? `<h1><select aria-label="切换系统" id="system" title="${esc(a.name)}">
 ${s.systems.map((sys) => option(sys.id, sys.name + (sys.enabled ? '' : ' · 已停用'), a.id)).join('')}</select></h1>
 <p title="${esc(a.description)}"><b>${esc(a.code)}</b>${esc(a.description)}</p>`
        : '<h1>系统管理</h1>'
  const navButton = ([k, label]) => button(label, 'nav', k, k === s.page ? 'active' : '')
  app.innerHTML = `<header class="bar"><div class="frame navframe">${brand}
 <nav aria-label="工作台">${Object.entries(menus).map(navButton).join('')}</nav>
 <div class="user">
 <details id="account">
 <summary aria-label="个人菜单"><span class="avatar">${esc(Array.from(s.user.name)[0])}</span><span class="username">${esc(s.user.name)}</span></summary>
 <div class="popover"><div class="who"><b>${esc(s.user.name)}</b><small>${esc(s.user.username)}${s.user.root ? ' · 平台管理员' : ''}</small>
 ${a ? '<small>' + esc(a.name) + '<br>' + esc(roleNames) + '</small>' : ''}</div>
 ${s.user.root ? navButton(['users', '账号管理']) : ''}${button('修改密码', 'password')}${button('退出登录', 'logout')}</div>
 </details>${exit}</div></div></header>
 <main aria-label="${menus[s.page] || '账号管理'}">
 <div id="listing"><div class="context"><div class="frame"><div class="identity">${identity}</div>
 <div id="metrics"></div><div id="adminTools"></div></div></div>
 <div id="workspace" class="frame"></div></div>
 <div id="reader" hidden></div></main>`
  const current = $('[data-action=nav].active')
  if (current) current.setAttribute('aria-current', 'page')
  if (!a?.enabled) {
    for (const btn of document.querySelectorAll('nav button:not([data-id=admin])')) {
      btn.disabled = true
      btn.title = '请选择已启用的系统'
    }
  }
  const picker = $('#system')
  if (picker)
    picker.onchange = (e) => {
      resetTime(s.view === 'gantt' ? 'gantt' : 'results')
      localStorage.setItem(activeKey(), e.target.value)
      s.filter = null
      s.tab = 'profile'
      s.refresh().catch(feedback)
    }
}
document.addEventListener('click', (e) => {
  const account = $('#account[open]')
  if (account && !e.target.closest('#account summary')) account.open = false
})
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('dialog[open]')) return
  if (s.timePage) {
    returnFromTime()
    return
  }
  const account = $('#account[open]')
  if (account) {
    account.open = false
    $('summary', account).focus()
  } else if ($('#reader:not([hidden])')) docActions.back()
})
s.refresh = async () => {
  const ticket = ++seq
  app.inert = true
  try {
    const me = await api('me')
    if (ticket !== seq) return
    Object.assign(s, me)
    const last = Number(localStorage.getItem(activeKey()))
    s.system = s.systems.find((a) => a.id === last) || s.systems[0]
    if (s.system) localStorage.setItem(activeKey(), s.system.id)
    if (!s.system?.enabled && s.page !== 'users') s.page = 'admin'
    const page = s.page
    const [calendar, content] = await Promise.all([
      page !== 'users' && s.system?.enabled ? api(route('schedule')) : null,
      page === 'users'
        ? api('users')
        : page === 'admin'
          ? can('admin')
            ? api(route('settings'))
            : null
          : s.view !== 'results'
            ? []
            : api(route('records')),
    ])
    if (ticket !== seq) return
    s.timePage = null
    s.calendar = calendar ? indexTime(calendar) : null
    shell()
    if (page === 'users') {
      s.accounts = content
      accounts()
    } else if (page === 'admin') {
      s.settings = content
      if (s.system) settings()
      else
        $('#workspace').innerHTML = empty(
          '还没有可用的系统',
          s.user.root ? '新建系统并为成员分配角色。' : '请联系系统管理员添加你的账号。',
          s.user.root ? button('新建系统', 'newSystem', '', 'primary') : '',
        )
    } else {
      s.records = content
      switcher()
      if (s.view === 'gantt') ganttBoard()
      else if (s.view === 'schedule') scheduleBoard()
      else board()
    }
  } catch (e) {
    if (ticket === seq && s.user) s.expired()
    throw e
  } finally {
    if (ticket === seq) app.inert = false
  }
}
const actions = {
  ...settingsActions,
  ...docActions,
  ...scheduleActions,
  ...timeOps,
  exit: () => parent.postMessage('vibe-close', location.origin),
  logout: async () => {
    await api('logout', {})
    s.expired()
  },
  nav: async (page) => {
    if (page !== 'admin' && page !== 'users' && !s.system?.enabled) throw new Error('请先选择已启用的系统')
    resetTime()
    s.page = page
    s.filter = null
    s.tab = 'profile'
    await s.refresh()
  },
  password: () =>
    modal(
      '修改密码',
      field('原密码', 'current', '', 'required type="password" autocomplete="current-password"') +
        field(
          '新密码',
          'next',
          '',
          'required type="password" minlength="8" maxlength="128" autocomplete="new-password" placeholder="至少 8 位"',
        ),
      '保存',
      async (v) => {
        await api('password', v)
        return '密码已更新'
      },
    ),
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]')
  if (!btn || btn.disabled) return
  if (btn.getAttribute('aria-busy') === 'true') return
  if (s.timePage && ['nav', 'exit', 'logout'].includes(btn.dataset.action)) {
    returnFromTime()
    if (s.timePage) return
  }
  btn.setAttribute('aria-busy', 'true')
  try {
    await actions[btn.dataset.action](btn.dataset.id, btn)
  } catch (err) {
    feedback(err)
  } finally {
    btn.removeAttribute('aria-busy')
  }
})
window.addEventListener('focus', () => {
  if (!s.user || document.querySelector('dialog[open]') || app.inert || s.timePage?.dirty) return
  api('me')
    .then((me) => {
      if (!s.user) return
      if (
        me.user.id !== s.user.id ||
        JSON.stringify(me.systems) !== JSON.stringify(s.systems) ||
        (s.calendar &&
          s.calendar.today !== new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }))
      )
        return s.refresh()
    })
    .catch(feedback)
})
s.refresh().catch((e) => {
  s.expired()
  if (e.message !== '请登录 Vibe') feedback(e)
})
