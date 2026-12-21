import { $, api, button, esc, modal, option, route, state as s } from './ui.js'
const labels = {
  req: '需求分析',
  design: '方案设计',
  devDesign: '详细设计',
  dev: '代码开发',
  test: '系统测试',
}
const base = () => (s.skillSystem ? route('') : '')
const caption = () => (s.skillSystem ? s.system.name + '（' + s.system.code + '）' : '平台默认')
const source = (i) => (i.source === 'system' ? '系统专属' : s.skillSystem ? '跟随平台默认' : '平台默认')
const revisions = (i) => ({ revision: i.revision, defaultRevision: i.defaultRevision })
let catalog
export async function loadMethods() {
  const prefix = base()
  const [methods, ...rows] = await Promise.all([
    api(prefix + 'methods'),
    ...Object.keys(labels).map((k) => api(prefix + 'compositions/' + k)),
  ])
  return { methods, compositions: Object.fromEntries(Object.keys(labels).map((k, i) => [k, rows[i]])) }
}
export function methodsPage(data) {
  catalog = data
  const { methods, compositions } = data
  const files = methods.items
    .map(
      (i) =>
        '<section class="method-row"><div><h3>' +
        esc(i.key) +
        '</h3><p>' +
        esc(i.description) +
        '</p></div><small>' +
        source(i) +
        '</small><div class="sk-buttons">' +
        button('查看', 'methodView', i.key) +
        button('下载', 'methodDownload', i.key) +
        (methods.admin ? button('上传', 'methodUpload', i.key) : '') +
        '</div></section>',
    )
    .join('')
  const stages = Object.entries(compositions)
    .map(
      ([k, x]) =>
        '<section class="method-row"><div><h3>' +
        labels[k] +
        '</h3><small>' +
        source(x) +
        '</small></div><div><span class="method-chip">Vibe · 固定入口</span>' +
        x.items
          .map(
            (i) =>
              '<span class="method-chip">' + esc(i.key) + ' · ' + (i.required ? '必选' : '可选') + '</span>',
          )
          .join('') +
        '</div>' +
        (x.admin ? button('配置', 'methodConfigure', k, 'soft') : '') +
        '</section>',
    )
    .join('')
  return (
    '<div class="panel sk-library method-panel"><div class="sk-title method-title"><h2>专业 Skill 文件</h2>' +
    (methods.admin ? button('上传', 'methodUpload', 'new', 'soft') : '') +
    '</div>' +
    (files || '<section class="muted">暂无专业 Skill。上传单个 ZIP 后可配置到阶段。</section>') +
    '</div><div class="panel sk-library method-panel"><div class="sk-title"><h2>阶段配置</h2></div>' +
    (methods.executionEnabled
      ? ''
      : '<p class="muted">当前服务未启用组合执行。可以保存配置，运行时仅使用内置入口。</p>') +
    stages +
    '</div>'
  )
}
function verify(prefix) {
  if (base() !== prefix || s.page !== 'skills') throw Error('目标已变更，请重新操作')
}
export const methodActions = {
  methodView: async (key, btn) => {
    const prefix = base(),
      item = await api(prefix + 'methods/' + encodeURIComponent(key))
    if (!btn.isConnected) return
    verify(prefix)
    const form = modal(
      caption() + ' · ' + key,
      '<div class="sk-files"><label>文件<select aria-label="文件" size="12">' +
        Object.keys(item.files)
          .sort()
          .map((p) => option(p, p, 'SKILL.md'))
          .join('') +
        '</select></label><textarea aria-label="文件正文" readonly></textarea></div>',
      '',
      null,
      { cls: 'sk-dialog' },
    )
    const file = $('select', form)
    file.onchange = () => {
      $('textarea', form).value = item.files[file.value]
    }
    file.onchange()
  },
  methodDownload: async (key) => {
    const res = await fetch('/vibe/api/' + base() + 'methods/' + encodeURIComponent(key) + '/export', {
      headers: { 'X-Vibe-User': String(s.user.id) },
    })
    if (!res.ok) throw Error((await res.json()).error || '下载失败')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await res.blob())
    a.download = key + '.zip'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  },
  methodUpload: (key) => {
    const prefix = base(),
      rev =
        key === 'new'
          ? { revision: 0, defaultRevision: 0 }
          : revisions(catalog.methods.items.find((i) => i.key === key))
    modal(
      caption() + ' · 上传专业 Skill',
      '<p>目标：' +
        esc(key === 'new' ? '新增 Skill' : key) +
        '</p><label>ZIP 文件<input name="archive" type="file" accept=".zip" required></label><p class="muted">单个含 SKILL.md 的 ZIP，最大 5 MB。校验成功后更新文件，阶段组合保持原配置。</p>',
      '确认上传',
      async ({ archive }) => {
        verify(prefix)
        if (archive.size > 5 * 1024 * 1024) throw Error('ZIP 超过 5 MB')
        await api(
          prefix + 'methods/' + encodeURIComponent(key) + '/upload?' + new URLSearchParams(rev),
          archive,
        )
        return 'Skill 已上传'
      },
    )
  },
  methodConfigure: (stage) => {
    const prefix = base(),
      config = catalog.compositions[stage],
      methods = catalog.methods.items
    const items = config.items.map(({ key, required }) => ({ key, required }))
    const initial = JSON.stringify(items)
    let inherit = false
    const form = modal(
      caption() + ' · ' + labels[stage],
      `<div class="mc-heading"><h3>执行顺序 <span data-count></span></h3>
        ${s.skillSystem ? '<span class="muted">' + source(config) + '</span>' : ''}
        ${s.skillSystem && config.source === 'system' ? '<button type="button" data-inherit>恢复平台组合</button>' : ''}
      </div>
      <p class="muted">按顺序执行必选项，AI 根据任务判断是否使用可选项。</p>
      <div data-items aria-live="polite"></div>
      <div data-library>
        <div class="mc-heading"><h3>添加 Skill</h3>
        ${methods.length > 6 ? '<input type="search" aria-label="搜索 Skill" placeholder="搜索名称或描述">' : ''}</div>
        <div data-choices></div>
      </div>
      <div data-files></div>`,
      '保存组合',
      async () => {
        verify(prefix)
        const path = prefix + 'compositions/' + stage
        if (inherit) {
          await api(path + '/inherit', revisions(config))
          return '已恢复平台组合'
        }
        const saved = await api(path, { ...revisions(config), items })
        return (
          labels[stage] +
          '已保存 · ' +
          (saved.items.length ? saved.items.length + ' 个专业 Skill' : '仅使用内置入口')
        )
      },
      { customDirty: true, cls: 'method-composer', extra: '<span data-note role="status"></span>', focus: '.x' },
    )
    const list = $('[data-items]', form)
    const choices = $('[data-choices]', form)
    const search = $('input[type=search]', form)
    const restore = $('[data-inherit]', form)
    const dialog = form.closest('dialog')
    function updateState() {
      const changed = inherit || JSON.stringify(items) !== initial
      if (changed) dialog.dataset.dirty = '1'
      else delete dialog.dataset.dirty
      $('[data-note]', form).textContent = changed ? '未保存 · 保存后对新会话生效' : '仅对新会话生效'
      for (const btn of form.querySelectorAll('[data-file]')) btn.disabled = changed
    }
    function drawChoices() {
      const query = search?.value.trim().toLowerCase() || ''
      const available = methods.filter((m) => !items.some((i) => i.key === m.key))
      choices.innerHTML =
        available
          .filter((m) => (m.key + ' ' + m.description).toLowerCase().includes(query))
          .map(
            (
              m,
            ) => `<button type="button" data-add="${esc(m.key)}" aria-label="添加 ${esc(m.key)}" title="${esc(m.description)}">
        <span aria-hidden="true">+</span>${esc(m.key)}</button>`,
          )
          .join('') ||
        '<p class="muted">' +
          (!methods.length
            ? '请先在「专业 Skill 文件」上传 Skill。'
            : available.length
              ? '没有匹配的 Skill'
              : '已添加全部 Skill') +
          '</p>'
    }
    if (search) {
      search.oninput = (e) => {
        e.stopPropagation()
        drawChoices()
      }
      search.onkeydown = (e) => {
        if (e.key === 'Enter') e.preventDefault()
      }
    }
    function draw(index, focus) {
      $('[data-count]', form).textContent = inherit ? '' : String(items.length)
      $('[data-library]', form).hidden = inherit
      list.innerHTML = inherit
        ? '<p class="mc-empty">保存后将跟随平台组合，系统专属文件保持不变。</p>'
        : items
            .map(({ key, required }, n) => {
              const method = methods.find((m) => m.key === key)
              const name = esc(key)
              const move = (
                delta,
                label,
                disabled,
              ) => `<button type="button" data-move="${delta}" title="${label}" aria-label="${label} ${name}" ${disabled ? 'disabled' : ''}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6">
            <path d="${delta < 0 ? 'M8 13V3M3 8l5-5 5 5' : 'M8 3v10M3 8l5 5 5-5'}"/></svg></button>`
              return `<div class="mc-step" data-index="${n}">
            <span class="mc-number">${n + 1}</span>
            <div class="mc-name" title="${esc(method.description)}"><b>${name}</b>${s.skillSystem ? '<small>' + source(method) + '</small>' : ''}</div>
            <div class="mc-mode" role="group" aria-label="${name} 执行方式">
              <button type="button" data-mode="required" aria-pressed="${required}">必选</button>
              <button type="button" data-mode="optional" aria-pressed="${!required}">可选</button>
            </div>
            <div class="mc-actions">${move(-1, '上移', n === 0)}${move(1, '下移', n === items.length - 1)}
              <button type="button" data-remove aria-label="移除 ${name}">移除</button></div>
          </div>`
            })
            .join('') || '<p class="mc-empty">当前仅使用 Vibe 内置入口，可从下方添加 Skill。</p>'
      drawChoices()
      updateState()
      if (focus) {
        const row = list.querySelector('[data-index="' + index + '"]')
        const target =
          row?.querySelector(focus + ':enabled') ||
          row?.querySelector('[aria-pressed=true]') ||
          choices.querySelector('button')
        target?.focus()
      }
    }
    choices.onclick = (e) => {
      const btn = e.target.closest('[data-add]')
      if (!btn) return
      items.push({ key: btn.dataset.add, required: true })
      if (search) search.value = ''
      draw(items.length - 1, '[data-mode=required]')
    }
    list.onclick = (e) => {
      const btn = e.target.closest('button')
      if (!btn || btn.disabled) return
      const index = Number(btn.closest('[data-index]').dataset.index)
      if (btn.dataset.mode) {
        items[index].required = btn.dataset.mode === 'required'
        for (const mode of btn.parentElement.children) mode.setAttribute('aria-pressed', String(mode === btn))
        updateState()
      } else if (btn.dataset.move) {
        const next = index + Number(btn.dataset.move)
        ;[items[index], items[next]] = [items[next], items[index]]
        draw(next, '[data-move="' + btn.dataset.move + '"]')
      } else {
        items.splice(index, 1)
        draw(Math.min(items.length - 1, index), '[data-remove]')
      }
    }
    if (restore)
      restore.onclick = () => {
        inherit = !inherit
        restore.textContent = inherit ? '取消恢复' : '恢复平台组合'
        draw()
      }
    if (s.skillSystem) {
      const overrides = methods.filter((i) => i.source === 'system' && i.defaultRevision > 0)
      $('[data-files]', form).innerHTML = overrides
        .map(
          (i) =>
            '<div class="method-edit-row">' +
            esc(i.key) +
            '<button type="button" data-file="' +
            esc(i.key) +
            '">文件来源 · 跟随平台</button></div>',
        )
        .join('')
      for (const btn of form.querySelectorAll('[data-file]'))
        btn.onclick = async () => {
          if (!confirm('恢复 ' + btn.dataset.file + ' 的平台文件？所有引用阶段将使用该文件。')) return
          try {
            verify(prefix)
            await api(
              prefix + 'methods/' + encodeURIComponent(btn.dataset.file) + '/inherit',
              revisions(methods.find((i) => i.key === btn.dataset.file)),
            )
            await s.refresh()
            $('.x', form).click()
          } catch (err) {
            $('.error', form).textContent = err.message
          }
        }
    }
    draw()
  },
}
