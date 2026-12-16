import { $, all, esc, button, api, route, state as s, notify, date, data } from './ui.js'
import { days, shift, duration } from './calendar.js'
import {
  today,
  titles,
  indexTime,
  stages,
  current,
  short,
  range,
  rights,
  status,
  timeLine,
  timeStats,
  reasonField,
  dateFields,
  readChange,
  ownerChoices,
} from './time-fields.js'

function period(rows) {
  const dates = rows
    .flatMap((t) => [t?.ps, t?.pe, t?.started, t?.finished || (t?.started && today())])
    .filter(Boolean)
    .sort()
  const first = dates[0] || today(),
    last = dates.at(-1) || today()
  const start = shift(first, -1),
    count = Math.max(days(start, last) + 3, 14)
  return { start, count, end: shift(start, count - 1) }
}
function tracks(t, start, count) {
  const left = (d) => (Math.max(0, days(start, d)) * 100) / count
  const bar = (a, b, cls) =>
    a && b && a <= b
      ? '<span class="period ' +
        cls +
        '" data-left="' +
        left(a) +
        '" data-width="' +
        ((days(a, b) + 1) * 100) / count +
        '" title="' +
        range(a, b) +
        '"></span>'
      : ''
  const end = t?.finished || today()
  let live = ''
  if (t?.started) {
    const late = t.pe && end > t.pe
    live = bar(t.started, late ? t.pe : end, 'actual')
    if (late) live += bar(t.started > t.pe ? t.started : shift(t.pe, 1), end, 'over')
  } else if (t?.finished) live = bar(t.finished, t.finished, 'actual')
  const pos = left(today()) + 50 / count
  return (
    '<span class="tracks">' +
    bar(t?.ps, t?.pe, 'planned') +
    live +
    (today() >= start && pos < 100 ? '<i class="today-line" data-left="' + pos + '"></i>' : '') +
    '</span>'
  )
}
function graph(group, k) {
  const list = stages.map((stage) => current(group.num, stage)),
    { start, count, end } = period(list)
  const ticks = Math.max(5, Math.floor((innerWidth - 700) / (count > 31 ? 65 : 30)))
  const step = Math.ceil(count / ticks)
  const offset = today() >= start && today() <= end ? days(start, today()) % step : 0
  const scale = Array.from({ length: Math.ceil((count - offset) / step) }, (_, i) => {
    const d = shift(start, i * step + offset)
    return (
      '<span data-left="' +
      ((i * step + offset + 0.5) * 100) / count +
      '" class="' +
      (d === today() ? 'on' : '') +
      '">' +
      (count > 31 || d.slice(-2) === '01' ? short(d) : d.slice(-2)) +
      '</span>'
    )
  }).join('')
  const marks = list
    .map((t, i) => {
      const stage = stages[i],
        latest = group[stage]
      const evidence =
        latest && t && t.id !== latest.slot
          ? '本轮暂无成果'
          : latest
            ? latest.kind === 'devDesign' ? '开发设计 V' + latest.version : ['req', 'design'].includes(stage)
              ? 'V' + latest.version
              : latest.version + ' 次' + (latest.result ? ' · ' + latest.result : '')
            : '暂无成果'
      return (
        '<button type="button" class="phase-row ' +
        (k === stage ? 'active' : '') +
        '" data-action="timeline" data-id="' +
        group.num +
        ':' +
        stage +
        '"><span class="phase-name"><b>' +
        titles[stage] +
        '</b><small>' +
        esc(t?.owner_name || (stage === 'req' ? group.req.maintainer_name || group.req.author : '未指定')) +
        ' · ' +
        evidence +
        '</small></span>' +
        tracks(t, start, count) +
        status(t, latest) +
        '</button>'
      )
    })
    .join('')
  const rounds = s.calendar.times.filter((t) => t.num === group.num && !t.canceled)
  const started = rounds
      .map((t) => t.started)
      .filter(Boolean)
      .sort(),
    ends = rounds
      .map((t) => t.finished)
      .filter(Boolean)
      .sort()
  const complete = list.every((t) => t?.finished)
  const overlap = []
  for (let i = 1; i < 4; i++) {
    const prev = list[i - 1],
      next = list[i]
    if (
      (next?.ps && (prev?.finished || prev?.pe) > next.ps) ||
      (next?.started && !prev?.finished && prev?.started)
    )
      overlap.push(titles[stages[i - 1]] + '与' + titles[stages[i]])
  }
  return (
    '<div class="between axis-title"><h2>阶段时间轴</h2><small>' +
    start +
    ' 至 ' +
    end +
    '</small><div class="legend"><span>计划</span><span>实际</span><span>超出计划</span></div></div>' +
    initRow(k) +
    '<section class="panel chart"><div class="phase-row axis"><span>阶段 / 负责人</span><div class="scale">' +
    scale +
    '</div><span>时间偏差</span></div>' +
    marks +
    '<div class="timeline-note">' +
    (overlap.length
      ? '请核对并行安排　' + overlap.join('、')
      : '各阶段独立排期，调整时间不会改动其他阶段。') +
    '</div></section>' +
    '<div class="elapsed">按自然日计算　' +
    (started.length
      ? (complete ? '总历时 ' : '截至今日已历时 ') + duration(started[0], complete ? ends.at(-1) : today())
      : '尚未登记开工') +
    (list.some((t) => !t?.started) || started.length < rounds.length ? ' · 日期不全' : '') +
    '　　系统初始化单独统计</div>'
  )
}
function initRow(k) {
  const t = current(null, 'init')
  return (
    '<button class="panel init-row ' +
    (k === 'init' ? 'active' : '') +
    '" data-action="timeline" data-id="' +
    (s.timePage.num || 0) +
    ':init"><b>系统初始化</b><small>系统级 · ' +
    esc(t?.owner_name || '未指定') +
    '</small><span>' +
    timeLine(t) +
    '</span>' +
    status(t) +
    '</button>'
  )
}
function allRounds(num, k, researchId) {
  return s.calendar.times.filter(
    (t) => t.kind === k && (researchId ? t.id === researchId : t.num === (k === 'init' ? null : num)),
  )
}
function history(t) {
  const output = s.calendar.records.filter((r) => r.slot === t.id)
  return (
    '<details class="audit" data-slot="' +
    t.id +
    '"><summary>第 ' +
    t.round +
    ' 轮　' +
    (t.canceled ? '已撤销' : range(t.ps, t.pe)) +
    ' · ' +
    t.revision +
    ' 次登记</summary>' +
    (output.length
      ? '<p>关联成果　' +
        output
          .map(
            (r) =>
              (r.kind === 'devDesign' ? '开发设计 V' + r.version : ['req', 'design'].includes(r.kind) ? 'V' + r.version : '第 ' + r.version + ' 次') +
              (r.result ? ' ' + r.result : ''),
          )
          .join('、') +
        '</p>'
      : '') +
    '<div>正在读取…</div></details>'
  )
}
async function loadHistory(detail) {
  if (!detail.open || detail.dataset.loaded) return
  const box = $('div', detail)
  try {
    const rows = await api(route('schedule/history?id=' + detail.dataset.slot))
    box.innerHTML = rows
      .map(
        (h) =>
          '<div class="audit-line"><b>' +
          esc(h.action) +
          ' · ' +
          esc(h.actor) +
          '</b>　' +
          date(h.changed, true) +
          '<br>' +
          esc(h.snapshot.owner_name || '未指定') +
          '　' +
          timeLine(h.snapshot) +
          (h.reason ? '<p>原因　' + esc(h.reason) + '</p>' : '') +
          '</div>',
      )
      .join('')
    detail.dataset.loaded = '1'
  } catch (e) {
    box.textContent = e.message
  }
}
function panel(num, k, slot, action, researchId) {
  const next = action === 'next',
    cancel = action === 'cancel',
    correct = action === 'correct'
  const t = next ? { owner: k === 'req' ? s.calendar.groups.get(num)?.req.maintainer : slot.owner } : slot
  const perm = rights(k, num, t)
  const enabled = perm.plan && !slot?.canceled && (!slot?.finished || correct || next)
  const owner =
    k === 'req'
      ? esc(
          t?.owner_name ||
            s.calendar.groups.get(num)?.req.maintainer_name ||
            s.calendar.groups.get(num)?.req.author,
        )
      : '<select name="timeOwner" aria-label="负责人" ' +
        (!enabled || cancel ? 'disabled' : '') +
        '>' +
        ownerChoices(k, t?.owner) +
        '</select>'
  const assigned =
    t?.owner &&
    !s.calendar.members.some((m) => m.id === t.owner && m.roles.includes(k === 'init' ? 'admin' : k))
  const label = next ? '保存新一轮' : correct ? '保存更正' : cancel ? '确认撤销' : '保存时间'
  const actions = slot?.canceled
    ? ''
    : action !== 'save'
      ? button('取消', 'timeOp', 'save', 'soft')
      : !perm.plan || !slot
        ? ''
        : slot.finished
          ? button('更正时间', 'timeOp', 'correct', 'soft') +
            (num && k !== 'init' ? button('新增一轮', 'timeOp', 'next', 'primary') : '')
          : !slot.started && !s.calendar.records.some((r) => r.slot === slot.id)
            ? button('撤销安排', 'timeOp', 'cancel', 'link danger')
            : ''
  return (
    '<aside class="panel clock-panel"><form id="timingForm"><div class="between"><h2>' +
    titles[k] +
    '</h2>' +
    status(t, s.calendar.groups.get(num)?.[k]) +
    '</div>' +
    '<small>第 ' +
    (next ? slot.round + 1 : slot?.round || 1) +
    ' 轮　' +
    (next ? '新增工作' : correct ? '更正时间' : cancel ? '撤销安排' : '今天 ' + today()) +
    '</small>' +
    '<label class="assigned">负责人　' +
    owner +
    '</label>' +
    (assigned ? '<small class="danger">原负责人权限已变更，请核对分工。</small>' : '') +
    dateFields(t, enabled && perm.actual && !cancel, enabled && !cancel) +
    (enabled && perm.actual && !cancel
      ? '<div class="between shortcuts">' +
        button('今天开始', 'stamp', 'started') +
        button('今天完成', 'stamp', 'finished') +
        '</div>'
      : '') +
    '<div class="time-note">' +
    timeStats(t) +
    '</div>' +
    (enabled && slot && !next ? reasonField : '') +
    '<div class="error" role="alert"></div><div class="time-actions">' +
    actions +
    (enabled ? '<button type="submit" class="primary">' + label + '</button>' : '') +
    '</div></form>' +
    '<div class="history-list"><h3>轮次与调整记录</h3>' +
    (allRounds(num, k, researchId).map(history).join('') || '<small>暂无时间记录</small>') +
    '</div></aside>'
  )
}
function confirmLeave() {
  return !s.timePage?.dirty || confirm('尚未保存本次时间调整，确定离开？')
}
export function returnFromTime(force = false) {
  const state = s.timePage
  if (!state || state.busy || (!force && !confirmLeave())) return
  $('#time-page')?.remove()
  state.previous.hidden = false
  $('main').scrollTop = state.scroll
  s.timePage = null
}
export async function timeline(key, action = 'save') {
  if (s.calendar?.compact) {
    const previous = s.calendar
    const full = await api(route('schedule'))
    if (s.calendar !== previous) return
    s.calendar = indexTime(full)
  }
  const [n, k, r] = key.split(':'),
    num = Number(n),
    researchId = Number(r)
  const group = s.calendar.groups.get(num)
  let state = s.timePage
  if (state && (state.busy || !confirmLeave())) return
  if (!state) {
    const previous = $('#reader:not([hidden])') || $('#listing')
    state = s.timePage = { previous, scroll: $('main').scrollTop }
    previous.hidden = true
    $('main').insertAdjacentHTML('beforeend', '<div id="time-page"></div>')
  }
  Object.assign(state, { key, num, dirty: false })
  const slot = researchId
    ? s.calendar.times.find((t) => t.id === researchId)
    : current(k === 'init' ? null : num, k)
  const times = stages.map((stage) => current(num, stage))
  const page = $('#time-page')
  const title = group?.req.title || slot?.title || s.system.name
  page.innerHTML =
    '<div class="context"><div class="frame"><div class="axis-heading"><small>' +
    esc(s.system.name) +
    '　/　' +
    (num ? esc(s.system.code) + '-' + String(num).padStart(4, '0') : researchId ? '调研安排' : '系统档案') +
    '</small><h1>' +
    esc(title) +
    '</h1></div>' +
    (group
      ? '<div class="time-totals"><span>已完成阶段<b>' +
        times.filter((t) => t?.finished).length +
        ' / 4</b></span><span>逾期未完<b class="late">' +
        times.filter((t) => t?.pe && t.pe < today() && !t.finished).length +
        ' 项</b></span><span>测试计划完成<b>' +
        short(times[3]?.pe) +
        '</b></span></div>'
      : '') +
    button('返回', 'returnFromTime', '', 'soft') +
    '</div></div>' +
    '<div class="frame time-layout">' +
    (group ? '<section>' + graph(group, k) + '</section>' : '') +
    panel(num, k, slot, action, researchId) +
    '</div>'
  if (group) {
    const { count } = period(times)
    for (const track of all('.tracks', page))
      track.style.backgroundSize = (100 * Math.max(1, Math.ceil(count / 45))) / count + '% 100%'
  }
  for (const e of all('[data-left]', page)) {
    e.style.left = e.dataset.left + '%'
    if (e.dataset.width) e.style.width = e.dataset.width + '%'
  }
  for (const el of all('.audit', page)) el.ontoggle = () => loadHistory(el)
  const form = $('#timingForm')
  form.oninput = () => {
    state.dirty = true
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (state.busy) return
    const v = data(form)
    const patch = readChange(v, action === 'next' ? null : slot, true)
    if (action === 'next') {
      patch.base = slot.revision
      patch.id = slot.id
      patch.owner = Number(v.timeOwner) || null
      if (k === 'req') delete patch.owner
    }
    if (action === 'next' && !patch.ps && !patch.started && !patch.finished) {
      $('.error', form).textContent = '请先填写新一轮计划或实际时间'
      return
    }
    state.busy = true
    form.inert = true
    try {
      const result = await api(route('schedule'), {
        ...patch,
        kind: k,
        num: k === 'init' ? undefined : num || undefined,
        action,
      })
      state.busy = false
      state.dirty = false
      await s.refresh('时间已保存')
      if (!result.canceled || !researchId) await timeline(key)
      notify(result.canceled ? '安排已撤销' : '时间已保存')
    } catch (err) {
      const error = $('.error', form)
      error.textContent = err.message
      if (err.message.includes('排期已被更新')) {
        const fresh = await api(route('schedule')).catch(() => null)
        const latest = fresh?.times.find(
          (t) =>
            !t.canceled &&
            t.kind === k &&
            (researchId ? t.id === researchId : t.num === (k === 'init' ? null : num)),
        )
        if (fresh) error.textContent += '。最新值　' + timeLine(latest)
      }
    } finally {
      state.busy = false
      form.inert = false
    }
  }
  $('main').scrollTop = 0
}
export const timeOps = {
  timeOp: (action) => timeline(s.timePage.key, action),
  stamp: (key) => {
    const input = $('#timingForm [name=' + key + ']')
    if (input && !input.disabled) {
      input.value = today()
      s.timePage.dirty = true
    }
  },
}
