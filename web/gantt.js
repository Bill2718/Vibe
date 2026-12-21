import { $, all, esc, empty, option, modal, dlg, close, state as s } from './ui.js'
import { days, duration, difference, progress } from './calendar.js'
import { stages, titles, current, today, short, range } from './time-fields.js'
import { extent, scale, segments, matchesStage } from './gantt-scale.js'

const filters = {
  late: '逾期未完',
  behind: '延期完成',
  due: '今日到期',
  running: '进行中',
  early: '提前完成',
  ok: '按期完成',
  future: '未开始',
  none: '无计划',
}
const metrics = { all: '全部需求', done: '四阶段已完成', due: '今日到期', late: '逾期未完' }
const number = (g) => s.system.code + '-' + String(g.num).padStart(4, '0')
const monthDay = (date) => date.slice(5).replace('-', '/')
const active = (key, now) => (row) =>
  key === 'all' ||
  (key === 'done' ? row.done === stages.length : row.items.some((item) => matchesStage(item.t, key, now)))

function actual(t) {
  if (t?.started) return short(t.started) + ' – ' + (t.finished ? short(t.finished) : '至今')
  if (t?.finished) return '缺开始 – ' + short(t.finished)
  return t?.ps ? '未开始' : '未登记'
}

function badge(t, record) {
  const [tone, label] = progress(t, today(), record)
  const color =
    tone === 'ok' && t.pe === t.finished
      ? 'punctual'
      : tone === 'quiet' && t?.started && !t.finished
        ? 'running'
        : tone
  return `<span class="time-tag ${color}">${label}</span>`
}

function buildRows(calendar) {
  const index = new Map()
  for (const t of calendar.times) {
    if (!t.num || t.canceled) continue
    const key = t.num + ':' + t.kind
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(t)
  }
  return [...calendar.groups.values()]
    .sort((a, b) => a.num - b.num)
    .map((g) => {
      const items = stages.map((kind) => ({
        kind,
        t: current(g.num, kind),
        record: g[kind],
        rounds: index.get(g.num + ':' + kind) || [],
      }))
      return { g, items, done: items.filter((item) => item.t?.finished).length }
    })
}

function ruler(axis) {
  const { start, end, ticks, step } = axis
  const year = start.slice(0, 4)
  $('#g-range').textContent =
    year +
    ' 年 ' +
    monthDay(start) +
    ' – ' +
    (end.startsWith(year) ? monthDay(end) : end.replaceAll('-', '/'))
  const months = []
  const labels = ticks
    .map(({ date, length, weekend, active }) => {
      const month = date.slice(0, 7)
      if (months.at(-1)?.key !== month) months.push({ key: month, n: 0 })
      months.at(-1).n += length
      const text = step === 1 ? date.slice(-2) : step >= 365 ? date.slice(0, 4) : monthDay(date) + ' 起'
      return `<span data-size="${length}" title="${date}" class="${active ? 'now' : weekend ? 'weekend' : ''}">${text}</span>`
    })
    .join('')
  const upper =
    step > 1
      ? `<span data-size="1">${start}　至　${end}</span>`
      : months
          .map(({ key, n }) => {
            const label = (n >= 6 ? key.slice(0, 4) + ' 年 ' : '') + Number(key.slice(5)) + ' 月'
            return `<span data-size="${n}">${n >= 2 ? label : ''}</span>`
          })
          .join('')
  const root = $('.g-ruler')
  root.innerHTML = `<div>${upper}</div><div>${labels}</div>`
  for (const el of all('[data-size]', root)) el.style.flexGrow = el.dataset.size
  const table = $('.g-scroll')
  table.style.setProperty('--ruler-min', ticks.length * (step === 1 ? 22 : 62) + 'px')
  table.style.setProperty('--cell', 100 / axis.count + '%')
  table.style.setProperty('--tick', (100 * step) / axis.count + '%')
  table.style.setProperty('--now', ((axis.todayIndex + 0.5) * 100) / axis.count + '%')
  table.classList.toggle('wide-scale', step > 1)
  table.classList.toggle('in-range', axis.todayIndex >= 0 && axis.todayIndex < axis.count)
}

function plot(item, axis, history) {
  const bars = (history ? item.rounds.toReversed() : item.rounds.slice(0, 1))
    .map((t) => {
      const fragments = segments(t, today(), axis)
        .map(({ type, x, length, open }) => {
          const point = type === 'marker',
            plan = type === 'plan'
          const start = (100 * x) / axis.count,
            width = (100 * length) / axis.count
          if (point) return `<circle class="actual" cx="${start + width / 2}%" cy="66%" r="3"/>`
          return (
            `<rect class="${type}" x="${start}%" width="${width}%" y="${plan ? 24 : 55}%" height="21%" rx="3"/>` +
            (open && width > 1
              ? `<circle class="live" cx="calc(${start + width}% - 5px)" cy="65.5%" r="2"/>`
              : '')
          )
        })
        .join('')
      return `<g data-slot="${t.id}" class="${t === item.t ? '' : 'previous'}">${fragments}</g>`
    })
    .join('')
  return `<svg aria-hidden="true">${bars}</svg>`
}

function stageRow(item, axis, history, g) {
  const { kind, t, record, rounds } = item
  const round =
    rounds.length > 1 && history ? rounds.length + ' 轮' : t?.round > 1 ? '第' + t.round + '轮' : ''
  return `<button class="g-row" data-kind="${kind}" aria-label="${esc([number(g), g.req.title, titles[kind], t ? '第' + t.round + '轮' : '', '计划 ' + range(t?.ps, t?.pe), '实际 ' + actual(t), progress(t, today(), record)[1]].filter(Boolean).join('，'))}">
    <span class="g-step">${titles[kind]}<small>${round}</small></span>
    <span class="g-plot">${plot(item, axis, history)}</span>
    <span class="g-delta">${badge(t, record)}</span></button>`
}
function group(row, items, folded, axis, history) {
  const { g, done } = row
  const single = items.length === 1
  const mini = row.items.map(({ t }) => `<i class="${t?.finished ? 'filled' : ''}"></i>`).join('')
  const title = esc(g.req.title)
  const info = `<button class="g-name" title="${esc(number(g))}　${title}" ${single ? '' : 'aria-expanded="' + !folded + '"'}>
    <span><small>${esc(number(g))}</small><b>${title}</b>
      ${single || folded ? '' : `<span class="g-progress">${mini}<span>${done} / 4 阶段完成</span></span>`}
    </span></button>`
  let lines
  if (folded) {
    const risk = ['late', 'due']
      .map((key) => items.find(({ t }) => matchesStage(t, key, today())))
      .find(Boolean)
    lines = `<button class="g-row" aria-label="展开 ${title}"><span class="g-step">阶段总览</span>
      <span class="g-plot">${items.map((item) => plot(item, axis, history)).join('')}</span>
      <span class="g-delta">${risk ? badge(risk.t) : done + ' / 4 完成'}</span></button>`
  } else lines = items.map((item) => stageRow(item, axis, history, g)).join('')
  return `<section class="g-group ${folded ? 'fold' : single ? 'single' : ''}" data-num="${g.num}">${info}<div>${lines}</div></section>`
}

function inspect(g, item, selected) {
  const { kind, t, record, rounds } = item
  const field = (label, dates, period) => `<dt>${label}</dt><dd>${dates}</dd><dd>${period}</dd>`
  const blocks = (rounds.length ? rounds : [null])
    .slice()
    .sort((a, b) => Number(b === selected) - Number(a === selected))
    .map((r) => {
      const caption =
        titles[kind] + (g && r ? ' · 第 ' + r.round + ' 轮' : '') + (r && r !== t ? '（历史）' : '')
      const owner = r?.owner_name || (kind === 'req' ? g.req.author : '未指定')
      const head = `<h3>${caption} ${badge(r, record)}</h3><p>负责人　${esc(owner)}</p>`
      if (!r) return `<article>${head}<p>尚未登记日期</p></article>`
      const comparison = (label, end) => {
        if (!end) return ''
        if (r.finished === end) return '按' + label + '完成'
        if (r.finished) return '较' + label + difference(days(end, r.finished))
        const n = days(end, today())
        return label + (n > 0 ? '已逾期 ' + n + ' 天' : n === 0 ? '今天到期' : '还剩 ' + -n + ' 天')
      }
      const note = [
        comparison('当前计划', r.pe),
        r.initial_end !== r.pe && comparison('首次计划', r.initial_end),
      ]
        .filter(Boolean)
        .join('，')
      return `<article>${head}<dl>
       ${field('首次计划', range(r.initial_start, r.initial_end), duration(r.initial_start, r.initial_end))}
       ${field('当前计划', range(r.ps, r.pe), duration(r.ps, r.pe))}
       ${field('实际时间', actual(r), duration(r.started, r.finished || today()))}
     </dl>${note ? `<div class="record-time">${note}</div>` : ''}</article>`
    })
    .join('')
  const header = `<small>${esc(g ? number(g) : s.system.code)}</small><h2>${esc(g ? g.req.title : s.system.name)}</h2>`
  modal('排期详情', header + blocks + `<small>按自然日计算，截至 ${today()}</small>`, null, null, {
    cls: 'g-drawer',
  })
  const outside = (e) => {
    if (e.clientX < dlg.getBoundingClientRect().left) close()
  }
  dlg.addEventListener('click', outside)
  dlg.addEventListener('close', () => dlg.removeEventListener('click', outside), { once: true })
}

function toolbar(init) {
  return `<div class="tools g-tools">
    <div class="g-query">
    <div class="search"><input type="search" aria-label="搜索需求" placeholder="搜索编号或名称"></div>
    <select aria-label="选择阶段" id="g-stage">${option('', '全部阶段') + stages.map((k) => option(k, titles[k])).join('')}</select>
    <select aria-label="时间状态" id="g-state">${
      option('', '全部状态') +
      Object.entries(filters)
        .map(([v, n]) => option(v, n))
        .join('')
    }</select>
    <button class="link" id="g-clear" hidden>清除筛选</button>
    </div><div class="g-date">
    <button class="soft" id="g-today">今天</button>
    <button id="g-prev" aria-label="向前一周"></button><b id="g-range"></b><button id="g-next" aria-label="向后一周"></button>
    </div>
    <div class="view-switch"><button data-scale="day">日</button><button data-scale="week">周</button><button data-scale="fit">全程</button></div>
  </div>
  <div class="g-scroll" tabindex="0" role="region" aria-label="需求阶段甘特图">
    <div class="g-axis"><div>需求名称<small class="g-swipe">左右滚动查看日期</small><button class="link" id="g-collapse"></button></div>
       <div>阶段</div><div class="g-ruler"></div><div>当前偏差</div></div>
    <div id="g-body"></div>
  </div>
  <div class="g-foot">
    <div class="g-legend"><span>计划</span><span>实际</span><span>超出计划</span><span>今天</span></div>
    <label><input type="checkbox" id="g-history" checked>显示历史轮次</label>
    <button id="g-init">系统初始化　${range(init?.ps, init?.pe)}　${progress(init, today())[1]} ›</button>
    <span id="g-count" aria-live="polite"></span>
  </div><div id="g-tip" hidden></div>`
}
export function ganttBoard() {
  const now = today(),
    init = current(null, 'init')
  const rows = buildRows(s.calendar)
  const byNum = new Map(rows.map((row) => [row.g.num, row]))
  const bounds = extent(s.calendar.times, now)
  const folded = new Set()
  let mode = 'fit',
    offset = 0,
    metric = 'all',
    visible = []
  $('#workspace').innerHTML = `<section class="panel agenda gantt">${toolbar(init)}</section>`
  const summary = $('#metrics')
  summary.innerHTML = `<div class="overview">${Object.entries(metrics)
    .map(
      ([key, label]) =>
        `<button ${key === 'done' ? 'title="当前四阶段均已登记完成日，测试结论请查看成果"' : ''} data-metric="${key}"><b>${rows.filter(active(key, now)).length}</b><span>${label}</span></button>`,
    )
    .join('')}</div>`
  const search = $('.g-tools input'),
    stage = $('#g-stage'),
    filter = $('#g-state'),
    history = $('#g-history')
  const body = $('#g-body'),
    tip = $('#g-tip'),
    scroll = $('.g-scroll'),
    collapse = $('#g-collapse')
  search.value = s.sharedQuery || ''
  stage.value = s.sharedStage || ''
  let filtered = []
  let offsets = []
  let currentAxis
  let drawn = ''
  let rowHeight, titleHeight, axisHeight
  const virtualLimit = 25

  function measureRows() {
    const meter = document.createElement('div')
    meter.className = 'g-row'
    meter.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
    body.append(meter)
    const height = meter.getBoundingClientRect().height
    meter.remove()
    const style = getComputedStyle(scroll)
    const title = parseFloat(style.getPropertyValue('--stacked-name')) || 0
    const axis = parseFloat(style.scrollPaddingTop)
    const changed = height !== rowHeight || title !== titleHeight || axis !== axisHeight
    rowHeight = height
    titleHeight = title
    axisHeight = axis
    return changed
  }

  function paint(restoreFocus = false) {
    if (!filtered.length) return
    const virtual = filtered.length > virtualLimit
    let start = 0
    let end = filtered.length
    if (virtual) {
      const top = scroll.scrollTop
      const bottom = top + Math.max(0, scroll.clientHeight - axisHeight)
      // Find the first group intersecting the scroll position.
      let low = 0
      let high = filtered.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (offsets[mid + 1] <= top) low = mid + 1
        else high = mid
      }
      start = Math.min(filtered.length - 1, Math.max(0, low - 3))
      end = start
      while (end < filtered.length && offsets[end] < bottom) end++
      end = Math.min(filtered.length, end + 4)
    }
    const key = start + ':' + end
    if (key === drawn) return
    drawn = key
    const active = restoreFocus && body.contains(document.activeElement) ? document.activeElement : null
    const focused = active?.closest('.g-group')?.dataset.num
    const kind = active?.dataset.kind
    const gap = (position) =>
      virtual ? '<div class="g-spacer-' + position + '" aria-hidden="true"></div>' : ''
    body.innerHTML =
      gap('before') +
      filtered
        .slice(start, end)
        .map(({ row, items, isFolded }) => group(row, items, isFolded, currentAxis, history.checked))
        .join('') +
      gap('after')
    if (virtual) {
      $('.g-spacer-before', body).style.height = offsets[start] + 'px'
      $('.g-spacer-after', body).style.height = offsets.at(-1) - offsets[end] + 'px'
    }
    if (focused) {
      const group = body.querySelector('[data-num="' + focused + '"]')
      const button = group?.querySelector(kind ? '[data-kind="' + kind + '"]' : '.g-name')
      ;(button || scroll).focus({ preventScroll: true })
    }
  }

  scroll.tabIndex = 0
  scroll.setAttribute('aria-label', '甘特时间轴，可滚动查看其他需求')
  scroll.addEventListener('scroll', () => paint(true), { passive: true })
  const observer = new ResizeObserver(() => {
    if (!body.isConnected) return observer.disconnect()
    if (measureRows()) render(true)
  })
  observer.observe(scroll)

  function render(center = false) {
    tip.hidden = true
    const q = search.value.trim().toLowerCase()
    currentAxis = scale(bounds, now, mode, offset)
    ruler(currentAxis)
    const selected = active(metric, now)
    for (const el of all('[data-metric]', summary))
      el.setAttribute('aria-pressed', el.dataset.metric === metric)
    for (const el of all('[data-scale]')) {
      const on = el.dataset.scale === mode && !(mode === 'fit' && offset)
      el.classList.toggle('active', on)
      el.setAttribute('aria-pressed', on)
    }
    let count = 0
    visible = []
    filtered = rows.flatMap((row) => {
      const { g } = row
      if (!selected(row) || ![number(g), g.req.title].some((v) => v.toLowerCase().includes(q))) return []
      const items = row.items.filter(
        ({ kind, t }) => (!stage.value || stage.value === kind) && matchesStage(t, filter.value, now),
      )
      if (!items.length) return []
      count += items.length
      if (items.length > 1) visible.push(g.num)
      return [{ row, items, isFolded: items.length > 1 && folded.has(g.num) }]
    })
    if (!rowHeight) measureRows()
    offsets = [0]
    for (const { items, isFolded } of filtered)
      offsets.push(offsets.at(-1) + titleHeight + (isFolded || items.length === 1 ? 64 : items.length * rowHeight) + 1)
    const n = filtered.length
    drawn = ''
    paint(true)
    if (!n)
      body.innerHTML = rows.length
        ? empty('暂无符合条件的阶段', '请更换关键词或清除筛选。')
        : empty('暂无正式需求', '提交需求后即可在这里查看四个阶段的时间。')
    $('#g-clear').hidden = !(search.value || stage.value || filter.value || metric !== 'all')
    collapse.hidden = !visible.length
    collapse.textContent = visible.some((num) => folded.has(num)) ? '全部展开' : '全部收起'
    $('#g-count').textContent = `${n} 条需求　·　${count} 个阶段`
    if (n && center === true && scroll.scrollWidth > scroll.clientWidth) {
      const ruler = $('.g-ruler', scroll)
      const width = scroll.clientWidth - ruler.previousElementSibling.offsetWidth
      scroll.scrollLeft = Math.max(0, (currentAxis.todayIndex + 0.5) / currentAxis.count * ruler.clientWidth - width / 2)
    }
  }
  function reset(key) {
    s.sharedQuery = s.sharedStage = search.value = stage.value = filter.value = ''
    metric = key
    folded.clear()
    scroll.scrollTop = 0
    render()
  }
  for (const el of all('[data-metric]', summary)) el.onclick = () => reset(el.dataset.metric)
  $('#g-clear').onclick = () => reset('all')
  search.oninput =
    stage.onchange =
    filter.onchange =
      () => {
        s.sharedQuery = search.value
        s.sharedStage = stage.value
        scroll.scrollTop = 0
        render()
      }
  history.onchange = () => render()
  for (const el of all('[data-scale]'))
    el.onclick = () => {
      mode = el.dataset.scale
      offset = 0
      render(true)
    }
  $('#g-prev').onclick = () => {
    offset--
    render()
  }
  $('#g-next').onclick = () => {
    offset++
    render()
  }
  $('#g-today').onclick = () => {
    if (mode === 'fit') mode = 'day'
    offset = 0
    render(true)
  }
  collapse.onclick = () => {
    const open = visible.some((num) => folded.has(num))
    for (const num of visible) open ? folded.delete(num) : folded.add(num)
    render()
  }
  $('#g-init').onclick = () => inspect(null, { kind: 'init', t: init, rounds: init ? [init] : [] })
  function hit(target) {
    const section = target.closest('.g-group')
    if (!section) return {}
    const row = byNum.get(+section.dataset.num)
    const line =
      target.closest('.g-row') || (section.classList.contains('single') ? $('.g-row', section) : null)
    const item = row.items.find((it) => it.kind === line?.dataset.kind)
    const slot = target.closest('[data-slot]')?.dataset.slot
    return { row, item, t: item?.rounds.find((r) => r.id === Number(slot)) || item?.t }
  }
  body.onclick = (e) => {
    const { row, item, t } = hit(e.target)
    if (!row) return
    tip.hidden = true
    if (item) {
      const line = e.target.closest('.g-row') || $('.g-row', e.target.closest('.g-group'))
      line.classList.add('inspecting')
      dlg.addEventListener('close', () => line.classList.remove('inspecting'), { once: true })
      return inspect(row.g, item, t)
    }
    const num = row.g.num
    const y = e.target.closest('.g-group').getBoundingClientRect().top
    folded.has(num) ? folded.delete(num) : folded.add(num)
    render()
    const group = $('[data-num="' + num + '"]', body)
    if (!group) return
    scroll.scrollTop += group.getBoundingClientRect().top - y
    $('.g-name', group).focus({ preventScroll: true })
  }
  body.onpointermove = (e) => {
    const { item, t } = hit(e.target)
    if (!item) {
      tip.hidden = true
      return
    }
    const text = `<b>${titles[item.kind]}${t ? '　·　第 ' + t.round + ' 轮' : ''}</b>
      <div>计划<span>${range(t?.ps, t?.pe)}</span></div><div>实际<span>${actual(t)}</span></div>
      <small>${progress(t, now, item.record)[1]}　·　点击查看详情</small>`
    if (tip.hidden || tip.innerHTML !== text) tip.innerHTML = text
    tip.hidden = false
    tip.style.left = Math.min(innerWidth - tip.offsetWidth - 12, e.clientX + 16) + 'px'
    tip.style.top =
      (e.clientY + tip.offsetHeight + 24 > innerHeight ? e.clientY - tip.offsetHeight - 12 : e.clientY + 14) +
      'px'
  }
  body.onpointerleave = scroll.onscroll = () => (tip.hidden = true)
  render(true)
}
