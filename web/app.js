import { methodProgressButton, methodProgressActions } from './method-progress.js'
import { skillPage, loadSkills, loadAISettings, skillActions } from './skills.js'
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
  feedback, desktopGuide,
  close,
} from './ui.js'
import { settings, accounts, settingsActions } from './settings.js'
import { board, docActions, unpackBoard } from './documents.js'
import { switcher, scheduleActions, scheduleBoard } from './schedule.js'
import { timeOps, returnFromTime } from './timeline.js'
import { ganttBoard } from './gantt.js'
import { indexTime } from './time-fields.js'
import { lockEditor, showFailure } from './recovery.js'
const app = $('#app')
s.lockEditor = lockEditor
function resetTime(view = 'results') {
  s.sharedQuery = ''
  s.sharedStage = ''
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
// Only DSH desktop shares its title bar with the embedded workbench.
if (window.parent !== window && location.protocol === 'dsh-app:') {
  const platform = navigator.userAgentData?.platform || navigator.platform
  document.documentElement.dataset.windowControls = /^Mac/i.test(platform) ? 'left' : 'right'
}
const exit =
  window.parent !== window
    ? '<button class="dsh-return" aria-label="返回 DSH" data-action="exit"><span aria-hidden="true">←</span>返回 DSH</button>'
    : ''
const activeKey = () => 'vibe.system.' + s.user.id
let seq = 0
s.expired = () => {
  $('#refresh-failed')?.remove()
  resetTime()
  seq++
  app.inert = false
  close(true)
  Object.assign(s, {
    user: null,
    involved: null,
    requirementHistory: null,
    system: null,
    systems: [],
    records: [],
    settings: null,
    accounts: [],
    page: 'req',
    skillSystem: false,
    skillTarget: null,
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
  const roleNames = s.user.root ? '全部阶段权限' : a?.roles.map((r) => roles[r]).join('、')
  const platformSkills = s.page === 'skills' && !s.skillSystem
  const choosing = s.page === 'skills' && s.skillSystem && !s.skillTarget
  const identity =
    s.page === 'users'
      ? '<h1>账号管理</h1><p>平台账号与登录权限</p>'
      : platformSkills
        ? '<h1>Skills 管理</h1><p>平台默认配置供所有系统共用，系统专属配置优先。</p>'
      : choosing
        ? `<h1><select aria-label="选择目标系统" id="system" required>
          <option value="" disabled selected>请选择目标系统</option>
          ${s.systems.filter(sys => sys.enabled).map(sys => option(sys.id, sys.name + ' · ' + sys.code)).join('')}
          </select></h1><p>系统专属 Skills</p>`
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
 <div class="popover"><div class="who"><b>${esc(s.user.name)}</b><small>${esc(s.user.username)}${s.user.root ? ' · 超级管理员' : ''}</small>
 ${a && !platformSkills && !choosing ? '<small>' + esc(a.name) + '<br>' + esc(roleNames) + '</small>' : ''}</div>
 ${s.user.root ? navButton(['users', '账号管理']) : ''}${button('修改密码', 'password')}${button('退出登录', 'logout')}</div>
 </details>${exit}</div></div></header>
 <main aria-label="${menus[s.page] || '账号管理'}">
 <div id="listing"><div class="context"><div class="frame"><div class="identity">${identity}</div>
 <div id="metrics"></div>${!platformSkills && !choosing && a?.enabled && s.page !== 'users' ? button('知识问答', 'knowledgeAsk') : ''}${!choosing && s.page !== 'users' && s.page !== 'skills' ? methodProgressButton() : ''}<div id="adminTools"></div></div></div>
 <div id="workspace" class="frame"></div></div>
 <div id="reader" hidden></div></main>`
  const current = $('[data-action=nav].active')
  if (current) current.setAttribute('aria-current', 'page')
  if (!a?.enabled) {
    for (const btn of document.querySelectorAll('nav button:not([data-id=admin]):not([data-id=skills])')) {
      btn.disabled = true
      btn.title = '请选择已启用的系统'
    }
  }
  const picker = $('#system')
  if (picker)
    picker.onchange = (e) => {
      resetTime(s.view === 'gantt' ? 'gantt' : 'results')
      localStorage.setItem(activeKey(), e.target.value)
      if (s.page === 'skills') {
        if (s.skillSystem) s.skillTarget = Number(e.target.value)
        $('#workspace').textContent = '正在读取所选系统的 Skills…'
        $('.identity p').textContent = ''
      }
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
s.refresh = async (saved = '') => {
  const ticket = ++seq
  app.inert = true
  let failed = false
  try {
    const me = await api('me')
    if (ticket !== seq) return
    if (s.user && s.user.id !== me.user.id) {
      s.expired()
      return
    }
    Object.assign(s, me)
    const last = Number(localStorage.getItem(activeKey()))
    s.system = s.systems.find((a) => a.id === last) || s.systems[0]
    if (s.system) localStorage.setItem(activeKey(), s.system.id)
    if (!s.system?.enabled && s.page !== 'users' && s.page !== 'skills') s.page = 'admin'
    if (s.skillTarget !== s.system?.id) s.skillTarget = null
    const page = s.page
    const business = !['skills', 'admin', 'users'].includes(page)
    const results = business && ['results', 'devDesign'].includes(s.view)
    const [calendar, content, ai] = await Promise.all([
      !results && !['skills', 'users'].includes(page) && s.system?.enabled ? api(route('schedule')) : null,
      page === 'skills' ? loadSkills() : page === 'users'
        ? api('users')
        : page === 'admin'
          ? can('admin')
            ? api(route('settings'))
            : null
          : !results
            ? []
            : api(route('board/records')).then(unpackBoard),
      page === 'admin' && ['ai', 'access', 'dictionary'].includes(s.tab) && s.system?.enabled && can('admin') ? loadAISettings(s.tab) : null,
    ])
    if (ticket !== seq) return
    s.timePage = null
    $('#refresh-failed')?.remove()
    const times = results ? content.calendar : calendar
    if (results) times.records = content.records
    s.calendar = times ? indexTime(times) : null
    s.requirementHistory = new Map()
    s.involved = new Set(results ? content.involved : [])
    s.byId = null
    s.records = results ? content.records : []
    shell()
    if (page === 'skills') {
      skillPage(content)
    } else if (page === 'users') {
      s.accounts = content
      accounts()
    } else if (page === 'admin') {
      s.settings = content
      if (s.system) settings(ai)
      else
        $('#workspace').innerHTML = empty(
          '还没有可用的系统',
          s.user.root ? '新建系统并为成员分配角色。' : '请联系系统管理员添加你的账号。',
          s.user.root ? button('新建系统', 'newSystem', '', 'primary') : '',
        )
    } else {
      switcher()
      if (s.view === 'gantt') ganttBoard()
      else if (s.view === 'schedule') scheduleBoard()
      else board()
    }
  } catch (e) {
    if (ticket === seq && !s.locked) {
      if (e.status === 401) s.expired()
      else {
        // A failed switch must never issue actions against the wrong system.
        failed = true
        if (e.status === 403) app.replaceChildren()
        showFailure(e, saved)
      }
    }
    throw e
  } finally {
    if (ticket === seq) app.inert = failed
  }
}
const actions = {
  ...methodProgressActions,
  ...skillActions,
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
    if (!['skills', 'admin', 'users'].includes(page) && !s.system?.enabled) throw new Error('请先选择已启用的系统')
    resetTime()
    if (page !== s.page) {
      s.skillTarget = null
      s.skillSystem = false
    }
    s.page = page
    s.filter = null
    s.tab = 'profile'
    await s.refresh()
  },
  knowledgeAsk: async (_id, btn) => {
    const sid = s.system.id
    btn.disabled = true
    try {
      const kb = await api(route('knowledge'))
      if (!btn.isConnected || sid !== s.system?.id) return
      if (kb.state !== 'active') throw Error(can('admin') ? '请先在「系统管理 → 企业知识库」绑定知识库' : '请联系管理员配置企业知识库')
      if (!kb.available) throw Error('企业知识库连接不可用，请联系管理员验证连接')
      if (!kb.model) throw Error('该知识库仅限人工查阅，无法使用 DSH 知识问答')
      const qa = await api(route('policies/qa'))
      if (!btn.isConnected || sid !== s.system?.id) return
      if (!qa.config.allowModel) throw Error('本系统已暂停知识问答，请联系系统管理员')
      if (!s.nativeSessions) return desktopGuide('知识问答', '系统工作台')
      if (!s.policySessions && qa.custom) throw Error('系统已配置知识问答，请升级 Vibe 插件')
      const {root,id,prompt} = await api('knowledge-session',{sid})
      if (!btn.isConnected || sid !== s.system?.id) return
      await new Promise((resolve,reject) => {
        const channel = new MessageChannel()
        const timer = setTimeout(() => { channel.port1.close(); reject(Error('DSH 未响应，请检查插件版本')) },30000)
        channel.port1.onmessage = ({data}) => {
          clearTimeout(timer)
          channel.port1.close()
          data.error ? reject(Error(data.error)) : resolve(data)
        }
        parent.postMessage({type:'vibe-requirement',action:'open',root,id,prompt},location.origin,[channel.port2])
      })
    } finally { btn.disabled = false }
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
  if (!s.user || s.locked || app.inert) return
  const ticket = seq
  api('me')
    .then((me) => {
      if (!s.user || seq !== ticket || app.inert || s.locked) return
      const system = me.systems.find((item) => item.id === s.system?.id)
      if (
        me.user.id !== s.user.id ||
        (s.system &&
          (!system ||
            s.system.roles.some((r) => !system.roles.includes(r)) ||
            (s.system.enabled && !system.enabled)))
      ) {
        s.expired()
        return
      }
      if (document.querySelector('dialog[open]') || s.timePage?.dirty) {
        if (system?.revision !== s.system?.revision)
          feedback(Error('系统已有更新，本次编辑已保留。提交时将核对版本。'))
        return
      }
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
s.refresh().catch(() => {})
