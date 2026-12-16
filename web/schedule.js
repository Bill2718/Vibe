import {
  $,
  esc,
  option,
  button,
  can,
  state as s,
  api,
  route,
  table,
  empty,
  modal,
  field,
  date,
} from './ui.js'
import { days, intersects, punctuality, initialPlanResult } from './calendar.js'
import {
  titles,
  stages,
  today,
  short,
  range,
  status,
  current,
  dateFields,
  readChange,
} from './time-fields.js'
import { timeline, returnFromTime } from './timeline.js'

const filters = {
  all: '全部工作',
  mine: '我负责的',
  soon: '即将到期',
  late: '逾期未完',
  none: '未排期',
  missing: '时间未登记',
  done: '已完成',
}
const dateTypes = {
  plan: '计划区间',
  actual: '实际区间',
  ps: '计划开始',
  pe: '计划完成',
  started: '实际开始',
  finished: '实际完成',
  updated: '需求更新',
}
const number = (n) => s.system.code + '-' + String(n).padStart(4, '0')
const select = (items, key) =>
  Object.entries(items)
    .map(([id, name]) => option(id, name, key))
    .join('')
function matches(scope, t, record) {
  const pending = t?.pe && !t.finished,
    now = today()
  if (scope === 'mine') return t?.owner === s.user.id
  if (scope === 'late') return pending && t.pe < now
  if (scope === 'soon') return pending && t.pe >= now && days(now, t.pe) <= 2
  if (scope === 'none') return !t?.pe && !t?.finished && !record
  if (scope === 'missing') return record && !t?.pe && !t?.started && !t?.finished
  if (scope === 'done') return !!t?.finished
  return true
}
function brief(r) {
  if (!r) return '—'
  if (r.kind === 'devDesign') return '开发设计 V' + r.version
  return ['design', 'req'].includes(r.kind)
    ? 'V' + r.version
    : '第 ' + r.version + ' 次' + (r.result ? ' · ' + r.result : '')
}
function cell(g, k) {
  const t = current(g.num, k)
  const owner = t?.owner_name || (k === 'req' ? g.req.maintainer_name || g.req.author : '未指定')
  const a =
    t?.finished && !t.started
      ? '缺开始 – ' + short(t.finished)
      : t?.started
        ? short(t.started) + ' – ' + (t.finished ? short(t.finished) : '至今')
        : '未开始'
  return (
    '<button class="time-cell" title="负责人　' +
    esc(owner) +
    '" data-action="timeline" data-id="' +
    g.num +
    ':' +
    k +
    '"><span>计　' +
    range(t?.ps, t?.pe) +
    '</span><span>实　' +
    (t ? a : '—') +
    '</span>' +
    status(t, g[k]) +
    '</button>'
  )
}
function row(g, k) {
  const name =
    button(g.req.title, 'timeline', g.num + ':' + k, 'rowtitle') +
    '<small>' +
    esc(number(g.num)) +
    '　' +
    esc(g.req.proposer_name || g.req.author) +
    '</small>'
  if (k === 'req') return [name, ...stages.map((stage) => cell(g, stage))]
  const t = current(g.num, k),
    r = g[k],
    basis = s.calendar.byId.get(r?.parent)
  return [
    name,
    esc(t?.owner_name || '—'),
    range(t?.ps, t?.pe),
    range(t?.started, t?.finished),
    status(t, r),
    brief(r) +
      (basis ? '<small>依据' + (basis.kind === 'devDesign' ? '' : titles[basis.kind] + ' ') + brief(basis) + '</small>' : '') +
      (t && r && t.id !== r.slot ? '<small>本轮暂无成果</small>' : ''),
    button(t ? '查看时间' : '安排时间', 'timeline', g.num + ':' + k),
  ]
}
function researchList() {
  const items = s.calendar.times.filter((t) => t.kind === 'req' && !t.num && !t.canceled)
  const canceled = s.calendar.times.filter((t) => t.kind === 'req' && !t.num && t.canceled)
  const archive = canceled.length
    ? '<details class="research-archive"><summary>已撤销的调研 · ' +
      canceled.length +
      '</summary>' +
      canceled.map((t) => button(t.title, 'timeline', '0:req:' + t.id)).join('') +
      '</details>'
    : ''
  if (!items.length) return archive
  return (
    archive +
    '<section class="panel pending"><h3>调研安排　' +
    items.length +
    ' <small>尚未绑定正式需求，不计入需求总数</small></h3>' +
    items
      .map(
        (t) =>
          '<div class="between"><b>' +
          esc(t.title) +
          '</b><span>' +
          esc(t.owner_name) +
          '</span><span>' +
          range(t.ps, t.pe) +
          '</span>' +
          status(t) +
          '<div class="tools">' +
          button('调研时间', 'timeline', '0:req:' + t.id) +
          (can('req') && (s.user.root || t.owner === s.user.id) ? button('新建需求', 'edit', 'req:0:' + t.id) : '') +
          '</div></div>',
      )
      .join('') +
    '</section>'
  )
}
export function switcher() {
  const views = s.page === 'dev'
    ? { devDesign: '开发设计', results: '开发记录', schedule: '排期' }
    : { results: '成果', schedule: '排期' }
  if (s.page === 'req') views.gantt = '甘特图'
  $('#adminTools').innerHTML =
    '<div class="view-switch">' +
    Object.entries(views)
      .map(([mode, label]) => button(label, 'viewMode', mode, s.view === mode ? 'active' : ''))
      .join('') +
    '</div>'
  $('#adminTools .view-switch .active')?.setAttribute('aria-current', 'true')
}
export function scheduleBoard() {
  const k = s.page,
    multi = k === 'req'
  const f = (s.timeFilter ??= { scope: 'all', owner: '', q: '', from: '', to: '', field: 'plan', stage: '' })
  f.q = s.sharedQuery || ''
  if (multi) f.stage = s.sharedStage || ''
  const all = [...s.calendar.groups.values()]
  const kinds = multi ? (f.stage ? [f.stage] : stages) : [k]
  const owners = new Map(
    s.calendar.times
      .filter((t) => t.owner && !t.canceled && t.num && kinds.includes(t.kind))
      .map((t) => [t.owner, t.owner_name]),
  )
  const selected = (g, scope) =>
    kinds.some((stage) => {
      const t = current(g.num, stage)
      return (
        matches(scope, t, g[stage]) &&
        (!f.owner || String(t?.owner) === f.owner) &&
        intersects({ ...t, updated: date(g.req.created) }, f.field, f.from, f.to, today())
      )
    })
  const scopes = ['all', 'mine', 'soon', 'late']
  $('#workspace').innerHTML =
    (multi ? researchList() : '') +
    '<section class="panel agenda"><div class="filters"><div class="tools"><div class="search"><input id="timeQuery" type="search" aria-label="搜索排期" placeholder="搜索编号、标题或提出人" value="' +
    esc(f.q) +
    '"></div>' +
    (multi
      ? '<select aria-label="阶段" id="timeStage">' +
        option('', '全部阶段', f.stage) +
        select(Object.fromEntries(stages.map((x) => [x, titles[x]])), f.stage) +
        '</select>'
      : '') +
    '<select id="timeWho" aria-label="排期负责人">' +
    option('', '负责人', f.owner) +
    [...owners].map(([id, n]) => option(id, n, f.owner)).join('') +
    '</select>' +
    '<select id="timeScope" aria-label="时间进度">' +
    select(filters, f.scope) +
    '</select>' +
    button(
      f.from || f.to ? dateTypes[f.field] + ' ' + range(f.from, f.to) : '日期范围',
      'timeDates',
      '',
      'soft',
    ) +
    button('清除筛选', 'clearTime') +
    '</div>' +
    (multi && can('req') ? button('安排调研', 'research', '', 'primary') : '') +
    '</div><div id="grid"></div></section>'
  const update = () => {
    const search = f.q.trim().toLowerCase()
    const rows = all.filter((g) =>
      [g.req.title, g.req.proposer_name || g.req.author, number(g.num)].some((v) =>
        v.toLowerCase().includes(search),
      ),
    )
    const list = rows.filter((g) => selected(g, f.scope))
    $('#metrics').innerHTML =
      '<div class="overview">' +
      scopes
        .map(
          (scope) =>
            '<button data-action="timeScope" data-id="' +
            scope +
            '" aria-pressed="' +
            (scope === f.scope) +
            '"><b>' +
            rows.filter((g) => selected(g, scope)).length +
            '</b><span>' +
            filters[scope] +
            '</span></button>',
        )
        .join('') +
      '</div>'
    const ids = new Set(list.map((g) => g.num))
    const related = s.calendar.times.filter(
      (t) => ids.has(t.num) && kinds.includes(t.kind) && (!f.owner || String(t.owner) === f.owner),
    )
    const active = related.filter((t) => !t.canceled)
    const stats = punctuality(active, today(), f.from, f.to)
    const canceled = related.length - active.length
    const unplanned = active.filter((t) => !t.initial_end).length
    const cols = multi
      ? ['需求名称 / 提出人', ...stages.map((k) => titles[k])]
      : ['需求名称 / 提出人', '负责人', '计划时间', '实际时间', '偏差', '最近成果', '操作']
    $('#grid').innerHTML =
      (list.length
        ? table(
            cols,
            list.map((g) => row(g, k)),
            'schedule-table ' + (multi ? 'cross' : 'single'),
          )
        : empty('暂无符合条件的工作', '可在需求提交后为四个阶段安排时间。')) +
      '<div class="summary"><span>共 ' +
      list.length +
      ' 条需求　·　无计划 ' +
      unplanned +
      ' 轮　·　已撤销 ' +
      canceled +
      ' 轮</span><span title="按首次计划到期日统计所列需求的有效轮次，含到期未完成，事后补录单列">首次计划按期率　<b>' +
      stats.rate +
      '</b>　' +
      stats.onTime +
      ' / ' +
      stats.due +
      ' 轮　·　事后补录 ' +
      stats.lateEntry +
      ' 轮　<button type="button" id="rate-detail" class="link">计算明细</button></span></div>'
    $('#rate-detail').onclick = () => {
      const info =
        '<p>按期完成 ' +
        stats.onTime +
        ' 轮 / 首次计划已到期 ' +
        stats.due +
        ' 轮。分母包含延期完成和到期未完，其他轮次单列。行内偏差按当前计划计算。</p>'
      const breakdown = related.map((t) => [
        esc(number(t.num)),
        titles[t.kind] + ' · 第 ' + t.round + ' 轮',
        short(t.initial_end),
        short(t.finished),
        initialPlanResult(t, today(), f.from, f.to),
      ])
      modal(
        '首次计划按期率 · ' + stats.rate,
        info + table(['需求编号', '阶段', '首次计划完成', '实际完成', '统计分类'], breakdown),
        '',
        null,
        { cls: 'wide rate-breakdown' },
      )
    }
  }
  $('#timeQuery').oninput = (e) => {
    s.sharedQuery = f.q = e.target.value
    update()
  }
  $('#timeWho').onchange = (e) => {
    f.owner = e.target.value
    update()
  }
  $('#timeScope').onchange = (e) => {
    f.scope = e.target.value
    update()
  }
  if (multi)
    $('#timeStage').onchange = (e) => {
      s.sharedStage = f.stage = e.target.value
      f.owner = ''
      scheduleBoard()
    }
  update()
}
export const scheduleActions = {
  viewMode: async (mode) => {
    if (s.page === 'dev') s.filter = null
    s.view = mode
    await s.refresh()
  },
  timeline: (key) => timeline(key),
  returnFromTime: () => returnFromTime(),
  timeScope: (scope) => {
    s.timeFilter.scope = scope
    scheduleBoard()
  },
  clearTime: () => {
    s.sharedQuery = s.sharedStage = ''
    s.timeFilter = null
    scheduleBoard()
  },
  timeDates: () => {
    const f = s.timeFilter
    modal(
      '筛选日期',
      '<label>日期类型<select name="field">' +
        select(dateTypes, f.field) +
        '</select></label>' +
        field('开始日期', 'from', f.from, 'type="date"') +
        field('结束日期', 'to', f.to, 'type="date"') +
        '<small>区间按相交匹配。按期率以所选期间首次计划到期日为准。</small>',
      '应用',
      (v) => {
        if (v.from && v.to && v.to < v.from) throw Error('结束日期不能早于开始日期')
        Object.assign(f, v)
        return null
      },
      { extra: button('重置', 'resetDate') },
    )
  },
  research: () =>
    modal(
      '安排调研',
      field('工作标题', 'title') +
        dateFields() +
        '<small>负责人为本人。新建需求后自动关联编号，取消编辑不影响已保存的调研安排。</small>',
      '保存安排',
      async (v) => {
        if (!v.ps || !v.pe) throw Error('请填写调研计划开始和完成日期')
        await api(route('schedule'), { kind: 'req', title: v.title, ...readChange(v, null, true) })
        return '调研安排已保存'
      },
    ),
}
