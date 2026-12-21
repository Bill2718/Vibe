import { $, api, confirmDiscard, data, esc, field, notify, state } from './ui.js'

// Only the live tab retains an unfinished editor. Do not serialize its contents.
export function lockEditor() {
  if (state.locked || !state.user) return
  if (!$('dialog[open]') && !state.timePage?.dirty) return state.expired()
  const uid = state.user.id
  const system = state.system
  const lock = document.createElement('dialog')
  lock.id = 'reauth'
  lock.setAttribute('aria-labelledby', 'resume-heading')
  lock.innerHTML =
    '<form><header><h2 id="resume-heading">登录已过期</h2></header>' +
    '<section class="body"><p>编辑内容暂时保留在此标签页。请在 15 分钟内使用原账号登录，关闭页面将丢失编辑内容。</p>' +
    field('账号', 'username', state.user.username, 'required readonly autocomplete="username"') +
    field('密码', 'password', '', 'required type="password" autocomplete="current-password" autofocus') +
    '<div role="alert" class="error"></div></section><footer>' +
    '<button type="button" class="soft">放弃编辑</button><button type="submit" class="primary">重新登录</button></footer></form>'
  state.locked = true
  document.body.classList.add('session-locked')
  document.body.append(lock)
  lock.oncancel = (e) => e.preventDefault()
  lock.showModal()
  const timer = setTimeout(() => finish(false, '保留时间已结束，请重新登录'), 15 * 60 * 1000)
  function finish(resume, reason) {
    if (!lock.isConnected) return
    clearTimeout(timer)
    lock.close()
    lock.remove()
    state.locked = false
    if (!resume) state.expired()
    document.body.classList.remove('session-locked')
    if (reason) notify(reason)
  }
  $('button[type=button]', lock).onclick = () => {
    confirmDiscard(lock, () => finish(false), '放弃未提交的编辑并返回登录页？')
  }
  const form = $('form', lock)
  form.onsubmit = async (e) => {
    e.preventDefault()
    form.inert = true
    try {
      await api('login', data(form))
      const me = await api('me')
      if (!lock.isConnected) return
      const current = me.systems.find((item) => item.id === system?.id)
      if (
        me.user.id !== uid ||
        (system &&
          (!current ||
            system.enabled !== current.enabled ||
            system.roles.some((role) => !current.roles.includes(role))))
      ) {
        finish(false, '账号或系统权限已变化，编辑已关闭')
        return
      }
      finish(true)
      const message = '已恢复登录，请核对内容后重新提交'
      const error = $('dialog[open] .error') || $('#timingForm .error')
      if (error) error.textContent = message
      else notify(message)
    } catch (error) {
      $('.error', lock).textContent = error.message
    } finally {
      form.inert = false
    }
  }
}

export function showFailure(error, saved) {
  let banner = $('#refresh-failed')
  if (!banner) {
    banner = document.createElement('div')
    banner.id = 'refresh-failed'
    banner.setAttribute('role', 'alert')
    document.body.append(banner)
  }
  const message = saved ? saved + '。列表更新失败' : '页面更新失败'
  banner.innerHTML =
    '<span>' + esc(message) + '，' + esc(error.message) + '</span><button class="soft">重新加载</button>'
  $('button', banner).onclick = () => state.refresh(saved).catch(() => {})
}
