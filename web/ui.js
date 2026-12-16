export const $ = (selector, root = document) => root.querySelector(selector)
export const all = (selector, root = document) => [...root.querySelectorAll(selector)]
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const date = (str, time = false) => new Date(str).toLocaleString('sv-SE').slice(0, time ? 16 : 10)
export const state = { systems: [], records: [], page: 'req', view: 'results' }
export const menus = {
  admin: '系统管理',
  req: '需求管理',
  design: '方案设计',
  dev: '代码开发',
  test: '系统测试',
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
  (['tab', 'mine'].includes(action) ? ' aria-pressed="' + cls.includes('selected') + '"' : '') +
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
export async function api(path, body) {
  const binary = body instanceof File
  const res = await fetch(
    '/vibe/api/' + path,
    body === undefined
      ? {}
      : {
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
    if (res.status === 401 && state.user) state.expired()
    throw new Error(result?.error || '连接失败，请检查 Vibe 服务')
  }
  return result
}
export const dlg = $('dialog')
export function feedback(error) {
  const n = dlg.open ? $('.error', dlg) : $('.error', document.getElementById('app'))
  if (n) n.textContent = error.message
  else notify(error.message)
}
export function close(force = false) {
  if (!force && dlg.dataset.dirty && !confirm('尚未提交，离开将丢失本次编辑。确定离开？')) return false
  delete dlg.dataset.dirty
  $('form', dlg)?.editor?.destroy()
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
  for (const el of all('[data-close]', dlg)) el.onclick = () => close()
  form.oninput = () => {
    if (submit) dlg.dataset.dirty = '1'
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (!submit || dlg.dataset.busy) return
    const btn = $('[type=submit]', form)
    $('.error', form).textContent = ''
    btn.textContent = opts.pending || '提交中…'
    dlg.dataset.busy = '1'
    form.inert = true
    try {
      const result = await submit(data(form), form)
      if (result !== false) {
        close(true)
        await state.refresh()
        if (result !== null) notify(typeof result === 'string' ? result : '已保存')
      }
    } catch (err) {
      feedback(err)
    } finally {
      form.inert = false
      delete dlg.dataset.busy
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
