import { $, esc, option, button, state as s, can } from './ui.js'
import { progress, duration, difference, days } from './calendar.js'
export const titles = {
  init: '系统初始化',
  req: '需求分析',
  design: '方案设计',
  dev: '代码开发',
  test: '系统测试',
}
export const stages = ['req', 'design', 'dev', 'test']
export const today = () =>
  s.calendar?.today || new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
export const short = (d) =>
  !d ? '—' : d.slice(0, 4) === today().slice(0, 4) ? d.slice(5).replace('-', '/') : d.replaceAll('-', '/')
export const range = (a, b) => (!a && !b ? '—' : short(a) + ' – ' + short(b))
export const current = (num, kind) => s.calendar?.active.get(num + ':' + kind)
export function indexTime(calendar) {
  calendar.active = new Map()
  calendar.groups = new Map()
  calendar.byId = new Map()
  for (const t of calendar.times) {
    const key = t.num + ':' + t.kind
    if (!t.canceled && !calendar.active.has(key)) calendar.active.set(key, t)
  }
  for (const r of calendar.records) {
    calendar.byId.set(r.id, r)
    if (!calendar.groups.has(r.num)) calendar.groups.set(r.num, { num: r.num })
    calendar.groups.get(r.num)[r.kind] ??= r
  }
  // Development design and commit records share one stage and schedule.
  for (const group of calendar.groups.values()) {
    if (group.devDesign && (!group.dev || group.devDesign.id > group.dev.id)) group.dev = group.devDesign
  }
  return calendar
}
export function rights(kind, num, t) {
  const req = s.calendar.groups.get(num)?.req
  const author = kind === 'req' ? (num ? (req?.maintainer ?? req?.uid) : t?.owner || s.user.id) : null
  const worker = kind === 'init' ? can('admin') : can(kind) && (!author || author === s.user.id)
  return {
    plan: worker || can('admin'),
    actual: s.user.root || (worker && (kind === 'init' || !t?.owner || t.owner === s.user.id)),
  }
}
export function status(t, record) {
  const [tone, value] = progress(t, today(), record)
  return '<span class="time-tag ' + tone + '">' + value + '</span>'
}
export function timeLine(t) {
  return t ? '计划 ' + range(t.ps, t.pe) + '　实际 ' + range(t.started, t.finished) : '未登记时间'
}
export function recordTime(r) {
  const t = r.timing
  return t
    ? '<div class="record-time">提交时 · 第 ' +
        t.round +
        ' 轮　' +
        esc(t.owner_name || '未指定') +
        '　' +
        timeLine(t) +
        '</div>'
    : ''
}
export function ownerChoices(k, selected) {
  const list = s.calendar.members.filter((m) => m.roles.includes(k === 'init' ? 'admin' : k))
  return (
    option('', '未指定', selected) +
    list.map((m) => option(m.id, m.name, selected)).join('') +
    (selected && !list.some((m) => m.id === selected) ? option(selected, '原负责人已无权限', selected) : '')
  )
}
const names = { ps: '计划开始', pe: '计划完成', started: '实际开始', finished: '实际完成' }
function control(key, value, disabled) {
  const actual = key === 'started' || key === 'finished'
  return (
    '<label>' +
    names[key] +
    '<input type="date" name="' +
    key +
    '" value="' +
    (value || '') +
    '" ' +
    (actual ? 'max="' + today() + '" ' : '') +
    (disabled ? 'disabled' : '') +
    '></label>'
  )
}
export function dateFields(t, actual = true, plan = true) {
  return (
    '<div class="time-dates">' +
    control('ps', t?.ps, !plan) +
    control('pe', t?.pe, !plan) +
    control('started', t?.started, !actual) +
    control('finished', t?.finished, !actual) +
    '</div>'
  )
}
export function readChange(v, t, force = false) {
  const patch = { base: t?.revision || 0, id: t?.id }
  let changed = false
  for (const key of Object.keys(names)) {
    if (v[key] === undefined) continue
    const value = v[key] || null
    if (value !== (t?.[key] ?? null)) {
      patch[key] = value
      changed = true
    }
  }
  if (v.timeOwner !== undefined && Number(v.timeOwner) !== Number(t?.owner ?? 0)) {
    patch.owner = Number(v.timeOwner) || null
    changed = true
  }
  if (v.timeReason) patch.reason = v.timeReason
  if (changed || force) return patch
}
export const reasonField =
  '<label class="reason">调整原因<input name="timeReason" maxlength="500" placeholder="改期、更正或撤销时填写"></label>'
export function inlineTime(k, num, t) {
  const perm = rights(k, num, t)
  const frozen = !!t?.finished
  return (
    '<details class="time-entry"><summary>阶段时间　<span>' +
    (t ? '第 ' + t.round + ' 轮　' + timeLine(t) : '可选 · 计划与实际日期') +
    '</span></summary>' +
    (frozen
      ? '<small>本轮已结束，本次成果将关联第 ' + t.round + ' 轮。新增一轮请前往排期视图。</small>'
      : dateFields(t, perm.actual, perm.plan) +
        (perm.actual
          ? '<label class="time-check"><input type="checkbox" name="finishNow">同时确认本轮完成</label>'
          : '') +
        (t?.ps || t?.started ? reasonField : '')) +
    '</details>'
  )
}
export function wireInline(f, t) {
  const entry = $('.time-entry', f)
  if (!entry) return
  entry.addEventListener('change', () => {
    const value = Object.fromEntries(new FormData(f))
    const change = readChange(value, t)
    $('summary span', entry).textContent =
      change || t
        ? '第 ' + (t?.round || 1) + ' 轮　' + timeLine({ ...t, ...change })
        : '可选 · 计划与实际日期'
  })
  const check = $('[name=finishNow]', f),
    end = $('[name=finished]', f)
  if (!check) return
  check.onchange = () => {
    end.value = check.checked ? end.value || today() : ''
  }
  end.onchange = () => {
    check.checked = !!end.value
  }
}
export function previewTime(v, t) {
  const patch = readChange(v, t)
  if (!t && !patch) return ''
  return (
    '<div class="record-time">第 ' + (t?.round || 1) + ' 轮　' + esc(timeLine({ ...t, ...patch })) + '</div>'
  )
}
export function summaryButton(num, kind) {
  const kinds = kind === 'req' ? stages : [kind]
  const pending = kinds
    .map((k) => [k, current(num, k)])
    .filter(([, t]) => t?.pe && !t.finished)
    .sort((a, b) => a[1].pe.localeCompare(b[1].pe))
  let [k, t] = pending[0] || [kind, current(num, kind)]
  const overdue = t?.pe && !t.finished && t.pe < today()
  const done = kinds.every((k) => current(num, k)?.finished)
  const caption = overdue
    ? { req: '需求', design: '方案', dev: '开发', test: '测试' }[k] + '逾期' + days(t.pe, today()) + '天'
    : pending.length
      ? short(t.pe) + ' 到期'
      : done
        ? '已完成'
        : '查看排期'
  return button(caption, 'timeline', num + ':' + k, 'time-jump ' + (overdue ? 'late' : done ? 'ok' : ''))
}
export function timeStats(t) {
  if (!t) return '尚未登记日期'
  const now = today(),
    first = t.initial_end
  const delta = (a, b) => difference(days(a, b))
  const info = [
    '首次计划　' + range(t.initial_start, first),
    '计划工期　' + duration(t.ps, t.pe) + '　　 实际历时　' + duration(t.started, t.finished || now),
  ]
  if (t.ps && t.started) info.push('开工偏差　' + delta(t.ps, t.started))
  if (first)
    info.push(
      '较首次计划　' +
        (t.finished
          ? delta(first, t.finished)
          : now > first
            ? '已超出 ' + days(first, now) + ' 天'
            : '尚未到期'),
    )
  if (t.finished && !t.started) info.push('缺实际开始日期')
  return info.join('<br>')
}
