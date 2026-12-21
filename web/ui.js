export const $ = (selector, root = document) => root.querySelector(selector)
export const all = (selector, root = document) => [...root.querySelectorAll(selector)]
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const date = (str, time = false) =>
  new Date(str).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, time ? 16 : 10)
export const state = { systems: [], records: [], page: 'req', view: 'results' }
export const menus = {
  admin: '系统管理',
  req: '需求管理',
  design: '方案设计',
  dev: '代码开发',
  test: '系统测试',
  skills: 'Skills 管理',
}
export const roles = {
  admin: '系统管理员',
  req: '需求人员',
  design: '设计人员',
  dev: '开发人员',
  test: '测试人员',
}
export const can = (role) => state.system?.roles.includes(role)
export const route = (part) => 'systems/' + state.system.id + '/' + part
export const data = (form) => Object.fromEntries(new FormData(form))
export const option = (value, label, current) =>
  '<option value="' +
  esc(value) +
  '" ' +
  (String(value) === String(current) ? 'selected' : '') +
  '>' +
  esc(label) +
  '</option>'
export const button = (label, action, id = '', cls = 'link') =>
  '<button type="button" class="' +
  cls +
  '" data-action="' +
  action +
  '" data-id="' +
  esc(id) +
  '"' +
  (['tab', 'mine', 'skillScope'].includes(action) ? ' aria-pressed="' + cls.includes('selected') + '"' : '') +
  '>' +
  esc(label) +
  '</button>'
export const field = (label, name, value = '', attrs = 'required maxlength="180"', area = false) =>
  '<label>' +
  esc(label) +
  (/\brequired\b/.test(attrs) ? '<span aria-hidden="true" class="required">*</span>' : '') +
  (area
    ? '<textarea name="' + name + '" ' + attrs + '>' + esc(value) + '</textarea>'
    : '<input name="' + name + '" value="' + esc(value) + '" ' + attrs + '>') +
  '</label>'
export const empty = (title, subtitle, action = '') =>
  '<div class="empty"><h2>' + esc(title) + '</h2><p>' + esc(subtitle) + '</p>' + action + '</div>'
export const table = (cols, rows, cls = '') =>
  '<div class="table"><table class="' +
  cls +
  '"><thead><tr>' +
  cols.map((x) => '<th scope="col">' + x + '</th>').join('') +
  '</tr></thead><tbody>' +
  rows
    .map(
      (r) =>
        '<tr>' + r.map((c, i) => '<td data-label="' + esc(cols[i]) + '">' + c + '</td>').join('') + '</tr>',
    )
    .join('') +
  '</tbody></table></div>'
let toastTimer
export function notify(msg) {
  const n = $('#message')
  clearTimeout(toastTimer)
  n.textContent = msg
  n.hidden = false
  toastTimer = setTimeout(() => (n.hidden = true), 3500)
}
export async function api(path, body, { signal } = {}) {
  if (!body?.requestId || !path.endsWith('/records')) return request(path, body, signal)
  try {
    return await request(path, body, signal)
  } catch (error) {
    if (error.status && error.status < 500) throw error
    const status = $('.error', dlg)
    if (status) status.textContent = '正在核对提交结果…'
    const result = await request(path.replace(/records$/, 'receipts/' + body.requestId)).catch(() => null)
    if (result?.record) return result.record
    throw Error('暂未确认提交结果，请保留本页并重新提交。系统会核对原请求。')
  }
}
async function request(path, body, signal) {
  const binary = body instanceof File
  const res = await fetch(
    '/vibe/api/' + path,
    body === undefined
      ? { signal, headers: { 'X-Vibe-User': String(state.user?.id || '') } }
      : {
          signal,
          method: 'POST',
          headers: {
            'Content-Type': binary ? 'application/octet-stream' : 'application/json',
            'X-Vibe': '1',
            'X-Vibe-User': String(state.user?.id || ''),
          },
          body: binary ? body : JSON.stringify(body),
        },
  )
  const result = await res.json().catch(() => null)
  if (!res.ok || !result) {
    if (res.status === 401 && state.user && path !== 'login' && !path.endsWith('/discard')) state.lockEditor()
    if (res.status === 409 && result?.error?.startsWith('账号已切换')) state.expired()
    throw Object.assign(new Error(result?.error || '连接失败，请检查 Vibe 服务'), { status: res.status })
  }
  if (path === 'me') {
    result.nativeDevelopment = window.parent !== window && res.headers.get('x-vibe-development') === '1'
    result.nativeSessions = window.parent !== window && res.headers.get('x-vibe-sessions') === '1'
    result.mcpSessions = result.nativeSessions && res.headers.get('x-vibe-mcp') === '1'
    result.policySessions = result.nativeSessions && res.headers.get('x-vibe-policies') === '1'
    result.stageSessions = result.nativeSessions && res.headers.get('x-vibe-stages') === '1'
    result.managedRequirement = result.nativeSessions && res.headers.get('x-vibe-requirement') === '2'
    result.skillTrial = result.nativeSessions && res.headers.get('x-vibe-skill-trial') === '1'
    result.localPaths = res.headers.get('x-vibe-local-paths') === '1'
    result.desktopSession = res.headers.get('x-vibe-desktop-session')
    if (['ready', 'missing'].includes(result.desktopSession))
      result.localGit = result.desktopSession === 'ready'
  }
  return result
}
export const dlg = $('dialog')
export function feedback(error) {
  const n = dlg.open ? $('.error', dlg) : $('.error', document.getElementById('app'))
  if (n) n.textContent = error.message
  else notify(error.message)
}
export function confirmDiscard(parent, discard, title = '放弃未提交的修改？') {
  if ($('dialog[open]', parent)) return
  const prompt = document.createElement('dialog')
  prompt.setAttribute('aria-label', title)
  prompt.innerHTML = '<form method="dialog"><header><h2>' + esc(title) + '</h2></header>' +
    '<footer><button class="soft" autofocus>继续编辑</button>' +
    '<button class="primary destructive" value="discard">放弃修改</button></footer></form>'
  parent.append(prompt)
  prompt.addEventListener('close', () => {
    prompt.remove()
    if (prompt.returnValue === 'discard' && parent.open) discard()
  }, { once: true })
  prompt.showModal()
}

// Include unnamed checkboxes, repeated rows and file selections without reading file contents.
function controlState(form) {
  return JSON.stringify(all('input, select, textarea', form).map(el => {
    if (el.type === 'file') return el.files.length
    if (el.type === 'password') return !!el.value
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked
    if (el.type === 'select-multiple') return [...el.selectedOptions].map(option => option.value)
    return [el.value, el.validity.badInput]
  }))
}

export function close(force = false) {
  const form = $('form', dlg)
  if (!force) {
    if (dlg.dataset.busy || state.locked) return false
    form?.syncDirty?.()
    if (dlg.dataset.dirty) {
      confirmDiscard(dlg, () => {
        if (form?.isConnected && !dlg.dataset.busy && !state.locked) close(true)
      })
      return false
    }
  }
  delete dlg.dataset.dirty
  delete dlg.dataset.busy
  form?.disposeRequirementAnalysis?.()
  form?.disposeDesignAnalysis?.()
  form?.editor?.destroy()
  dlg.close()
  dlg.replaceChildren()
  return true
}
dlg.addEventListener('cancel', (e) => {
  e.preventDefault()
  if (!dlg.dataset.busy) close()
})
window.addEventListener('beforeunload', (e) => {
  if (dlg.dataset.dirty) {
    e.preventDefault()
    e.returnValue = true
  }
})
export function modal(title, html, label, submit, opts = {}) {
  // A submit handler can replace its own form before its async work finishes.
  delete dlg.dataset.busy
  delete dlg.dataset.dirty
  dlg.className = opts.cls || ''
  dlg.innerHTML =
    '<form><header><h2 id="dialog-title">' +
    esc(title) +
    '</h2><button type="button" aria-label="关闭" class="x" data-close>×</button></header><section class="body">' +
    html +
    '</section><footer><span class="error" role="alert"></span>' +
    (opts.extra || '') +
    '<button type="button" class="soft" data-close>' +
    (submit ? '取消' : '关闭') +
    '</button>' +
    (submit
      ? '<button class="primary' +
        (opts.destructive ? ' destructive' : '') +
        '" type="submit">' +
        label +
        '</button>'
      : '') +
    '</footer></form>'
  const form = $('form', dlg)
  // getRandomValues works in the DSH webview as well as on secure origins.
  form.requestId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const v = crypto.getRandomValues(new Uint8Array(1))[0] & 15
    return (c === 'x' ? v : (v & 3) | 8).toString(16)
  })
  for (const el of all('[data-close]', dlg)) el.onclick = () => close()
  if (submit && !opts.customDirty) {
    const initial = controlState(form)
    form.syncDirty = () => {
      if (controlState(form) === initial) delete dlg.dataset.dirty
      else dlg.dataset.dirty = '1'
    }
    form.oninput = form.onchange = form.syncDirty
  } else if (submit) {
    // Document editors and Skill compositions also track changes outside native controls.
    form.oninput = () => { dlg.dataset.dirty = '1' }
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (!submit || !form.isConnected || dlg.dataset.busy) return
    const btn = $('[type=submit]', form)
    $('.error', form).textContent = ''
    btn.textContent = opts.pending || '提交中…'
    dlg.dataset.busy = '1'
    form.inert = true
    try {
      const result = await submit(data(form), form)
      if (result !== false && form.isConnected) {
        close(true)
        const message = result === null ? '' : typeof result === 'string' ? result : '已保存'
        try {
          await state.refresh(message)
          if (message) notify(message)
        } catch {
          // The write already succeeded. Only offer a read retry.
          if (message) notify(message)
        }
      }
    } catch (err) {
      if (form.isConnected || !dlg.open) feedback(err)
      else notify(err.message)
    } finally {
      form.inert = false
      if (form.isConnected) delete dlg.dataset.busy
      btn.textContent = label
    }
  }
  if (!dlg.open) dlg.showModal()
  const focus = opts.focus
    ? $(opts.focus, form)
    : submit
      ? $('input:not(:disabled),textarea,select', form)
      : null
  if (focus) focus.focus({ preventScroll: true })
  $('.body', dlg).scrollTop = 0
  return form
}

// A separate dialog keeps an open editor (including an unsaved report) intact.
export function desktopGuide(action, section, number) {
  const guide = document.createElement('dialog')
  guide.className = 'desktop-guide'
  guide.setAttribute('aria-label', '在桌面插件中继续')
  const path = [state.system?.name, section, number && '编号 ' + number, action].filter(Boolean)
  guide.innerHTML = '<form method="dialog"><header><h2>在桌面插件中继续</h2></header>' +
    '<section class="body"><p>此操作需要本机的 DSH 会话或 Git 权限。请打开 DSH 的 Vibe 工作台，连接同一服务并登录当前账号。</p>' +
    '<p class="desktop-path">' + path.map(esc).join(' › ') + '</p>' +
    '<p class="muted">浏览器没有提交任务。完成操作后，回到此处刷新查看结果。</p></section>' +
    '<footer><button type="submit" class="primary">知道了</button></footer></form>'
  guide.addEventListener('close', () => guide.remove(), { once: true })
  document.body.append(guide)
  guide.showModal()
}

export async function openDsh(path, task) {
  const { root, id, prompt } = await api(path, task)
  try {
    await new Promise((resolve, reject) => {
      const channel = new MessageChannel()
      const timer = setTimeout(() => {
        channel.port1.close()
        reject(Error('DSH 未响应，请检查插件版本'))
      }, 30000)
      channel.port1.onmessage = ({ data }) => {
        clearTimeout(timer)
        channel.port1.close()
        data.error ? reject(Error(data.error)) : resolve(data)
      }
      parent.postMessage({ type: 'vibe-requirement', action: 'open', root, id, prompt }, location.origin, [channel.port2])
    })
  } catch (error) {
    if (state.stageSessions || path === 'requirement-managed' || path === 'requirement-session' || path === 'requirement-trial')
      await api('requirement-session/cancel', { sid: task.sid, id }).catch(() => {})
    throw error
  }
}
