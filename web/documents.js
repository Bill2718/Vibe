import { policySummary } from './policies.js'
import { mountDelivery } from './delivery.js'
import { mountKnowledge, knowledgeSummary, wireKnowledge } from './record-knowledge.js'
import { mountTesting } from './testing.js'
import { mountDesignAnalysis } from './design.js'
import { applyReadStyles, mountEditor, template, renderDoc, compareDocs } from './editor.bundle.js'
import {
  $,
  all,
  esc,
  state as s,
  api,
  can,
  route,
  option,
  button,
  empty,
  field,
  data,
  menus,
  modal,
  dlg, close,
  table,
  date,
  feedback, desktopGuide, openDsh,
} from './ui.js'
import {
  current,
  timeLine,
  summaryButton,
  recordTime,
  inlineTime,
  readChange,
  wireInline,
  previewTime,
} from './time-fields.js'
import { forms } from './forms.js'

export function unpackBoard(payload) {
  const { dates, names } = payload
  payload.records = payload.records.map(
    ([
      id,
      num,
      kind,
      version,
      parent,
      uid,
      created,
      author,
      title,
      result,
      sha,
      proposer,
      proposerName,
      maintainer,
    ]) => ({
      id,
      num,
      kind,
      version,
      parent,
      uid,
      created,
      author: names[author],
      proposer,
      proposer_name: names[proposerName],
      maintainer,
      content: { title, result, git: sha ? { sha } : undefined },
    }),
  )
  payload.calendar.times = payload.calendar.times.map((row) => {
    if (!Array.isArray(row)) return row
    const [num, kind, ps, pe, started, finished] = row
    return { num, kind, ps: dates[ps], pe: dates[pe], started: dates[started], finished: dates[finished] }
  })
  return payload
}
const stageOf = (kind) => kind === 'devDesign' ? 'dev' : kind
const record = (id) => s.byId?.get(Number(id))
const revisions = (num, kind) =>
  (s.requirementHistory?.get(num)?.records || s.records).filter((r) => r.kind === kind && r.num === num)
const latest = (num, kind) => revisions(num, kind)[0]
const upstream = (r, kind) => (!r || r.kind === kind ? r : upstream(record(r.parent), kind))
const number = (num) => s.system.code + '-' + String(num).padStart(4, '0')
const tag = (r) => (['dev', 'test'].includes(r.kind) ? '第 ' + r.version + ' 次' : 'V' + r.version)
const link = (r, label) => (r ? button(label || tag(r), 'detail', r.id) : '<span class="dash">—</span>')
const newButton = (num, kind) => button(forms[kind].action, 'edit', kind + ':' + num)
const title = (num) => latest(num, 'req').content.title
const badge = (result) =>
  '<span class="result ' +
  ({ 通过: 'ok', 未通过: 'bad', 未完成: 'hold' }[result] || '') +
  '">' +
  esc(result) +
  '</span>'

const opts = (rows, value, caption = (r) => tag(r) + ' · ' + r.author + ' · ' + date(r.created)) =>
  rows.map((r) => option(r.id, caption(r), value)).join('')
function chain(r) {
  const nodes = []
  while (r) {
    nodes.unshift(link(r, forms[r.kind].short + ' ' + tag(r)))
    r = record(r.parent)
  }
  return nodes.join('<span class="arrow"> / </span>')
}
function eligible(k) {
  const all = new Map()
  for (const r of s.records) {
    if (!all.has(r.num)) all.set(r.num, { num: r.num, rows: [] })
    const g = all.get(r.num)
    g[r.kind] ??= r
    g.rows.push(r)
  }
  return [...all.values()].filter((g) => k === 'req' || g[forms[k].parent])
}
// Counts describe existing records, never an inferred lifecycle or approval state.
const summaries = {
  req: [
    ['需求总数', () => true],
    ['已有方案', (g) => g.design],
    ['已有开发记录', (g) => g.dev],
    ['已有测试报告', (g) => g.test],
  ],
  design: [
    ['全部需求', () => true],
    ['尚无方案', (g) => !g.design],
    ['已有方案', (g) => g.design],
    ['需求有新版', (g) => g.design && g.design.parent !== g.req.id],
  ],
  devDesign: [
    ['全部方案', () => true],
    ['尚无开发设计', (g) => !g.devDesign],
    ['已有开发设计', (g) => g.devDesign],
    ['方案有新版', (g) => g.devDesign && g.devDesign.parent !== g.design.id],
  ],
  dev: [
    ['全部方案', () => true],
    ['尚无开发记录', (g) => !g.dev],
    ['已有开发记录', (g) => g.dev],
    ['方案有新版', (g) => g.dev && upstream(g.dev, 'design').id !== g.design.id],
  ],
  test: [
    ['已有开发记录', () => true],
    ['尚无测试报告', (g) => !g.test],
    ['最近测试通过', (g) => g.test?.content.result === '通过'],
    ['最近测试未通过', (g) => g.test?.content.result === '未通过'],
  ],
}
function overview(rows, k, selected) {
  return (
    '<div class="overview" role="group" aria-label="按成果筛选">' +
    summaries[k]
      .map(([label, matches], i) => {
        const count = rows.filter(matches).length
        return (
          '<button type="button" data-action="scope" data-id="' +
          i +
          '" aria-pressed="' +
          (i === selected) +
          '"><b>' +
          count +
          '</b><span>' +
          label +
          '</span></button>'
        )
      })
      .join('') +
    '</div>'
  )
}
function rangeLabel(f) {
  if (f.from && f.to) return f.from + ' 至 ' + f.to
  if (f.from) return f.from + ' 起'
  if (f.to) return '截至 ' + f.to
  return '日期范围'
}
// Compare the immutable parent chain with the latest records for the same requirement.
function differs(item, group) {
  for (let p = record(item?.parent); p; p = record(p.parent)) {
    if (p.id !== group[p.kind]?.id) return true
  }
  return false
}
function testColumns(group) {
  const { test, design, dev } = group
  if (!test) return [link(), link()]
  const plan = upstream(test, 'design'),
    basis = record(plan.parent)
  const old = differs(test, group)
  const desc = ['需求 ' + tag(basis)]
  if (plan.id !== design.id) desc.push('方案 ' + tag(plan))
  const detail = upstream(test, 'devDesign')
  if (detail && detail.id !== group.devDesign.id) desc.push('开发设计 ' + tag(detail))
  if (test.parent !== dev.id) desc.push('开发 ' + record(test.parent).version)
  return [
    `<button type="button" class="link evidence${old ? ' earlier' : ''}" data-action="detail" data-id="${test.id}">${badge(test.content.result)}${old ? '<small>依据旧版</small>' : ''}</button>`,
    button(desc.join(' · '), 'detail', test.id, old ? 'outdated' : 'basis'),
  ]
}
const headings = {
  req: [
    '需求编号',
    '需求名称',
    '提出人',
    '需求版本',
    '方案版本',
    '开发记录',
    '最近测试',
    '测试依据',
    '需求更新时间',
    '时间进度',
  ],
  design: ['需求编号', '需求名称', '最新需求', '方案版本', '依据需求', '设计人', '需求更新时间', '操作'],
  devDesign: ['需求编号', '需求名称', '最新方案', '开发设计', '依据方案', '设计人', '设计更新时间', '操作'],
  dev: ['需求编号', '需求名称', '开发设计', '开发记录', '登记依据', '开发人', '登记时间', '操作'],
  test: ['需求编号', '需求名称', '开发记录', '最近测试', '测试依据', '测试次数', '测试人', '操作'],
}
function row(g, k) {
  const { num, req, design, dev, test } = g
  const columns = [
    button(number(num), 'detail', req.id, 'code'),
    button(req.content.title, 'detail', req.id, 'rowtitle'),
  ]
  const updated = '<time>' + date(req.created, true) + '</time>'
  const code = dev ? link(dev, dev.version + ' 次') : link()
  const ref = (r, parent) =>
    r
      ? button(tag(record(r.parent)), 'detail', r.parent, r.parent === parent.id ? 'link' : 'outdated')
      : link()
  if (k === 'req') {
    const revision = (r) =>
      r && r.parent !== g[record(r.parent).kind].id && !differs(test, g) ? 'outdated' : 'link'
    const downstream = design ? button(tag(design), 'detail', design.id, revision(design)) : link()
    return [
      ...columns,
      esc(req.proposer_name ?? req.author),
      link(req) + (s.nativeSessions && can('req') && (s.user.root || s.user.id === (req.maintainer ?? req.uid))
        ? ' <button class="link" data-action="aiReq" data-id="' + req.id + '" title="AI 编辑需求" aria-label="AI 编辑需求">AI</button>' : ''),
      downstream,
      dev ? button(dev.version + ' 次', 'detail', dev.id, revision(dev)) : code,
      ...testColumns(g),
      updated,
      summaryButton(num, k),
    ]
  }
  const edit = forms[k].edit && g[k] ? button(forms[k].edit, 'edit', k + ':' + num) : newButton(num, k)
  const action = can(stageOf(k)) ? edit : link(g[k], '查看')
  if (k === 'design')
    return [
      ...columns,
      link(req),
      link(design),
      ref(design, req),
      esc(design?.author || '—'),
      updated,
      (can('design')
        ? button(design?'AI 编辑方案':'AI 新建方案','aiDesign',num+':'+(design?.parent??req.id))+
          (design && design.parent!==req.id ? button('按需求 '+tag(req)+' 修订','aiDesign',num+':'+req.id) : '')+' '
        : '')+action,
    ]
  const stamp = g[k] ? '<time>' + date(g[k].created, true) + '</time>' : '—'
  const development = can('dev') && design ? (
    (k==='devDesign'||!g.devDesign ? button(g.devDesign?'AI 修订开发设计':'AI 开发设计','aiDev',num+':'+(g.devDesign?.parent??design.id))+' ' : '')+
    (k==='devDesign' && g.devDesign && g.devDesign.parent!==design.id? button('按方案 '+tag(design)+' 修订','aiDev',num+':'+design.id)+' ':'')+
    (g.devDesign ? button('AI 编码与自测','aiDev',num+':'+g.devDesign.parent+':code')+' ':'')
  ) : ''
  if (k === 'devDesign')
    return [...columns, link(design), link(g.devDesign), ref(g.devDesign, design),
      esc(g.devDesign?.author || '—'), stamp, development+action]
  if (k === 'dev') {
    const basis = record(dev?.parent)
    const reference = basis
      ? button(forms[basis.kind].short + ' ' + tag(basis), 'detail', basis.id,
          basis.id === g[basis.kind].id ? 'link' : 'outdated')
      : link()
    return [...columns, link(g.devDesign), code, reference, esc(dev?.author || '—'), stamp, development+action]
  }
  return [
    ...columns,
    code,
    ...testColumns(g),
    link(test, test?.version + ' 次'),
    esc(test?.author || '—'),
    action,
  ]
}
function countSummary(list, f) {
  const filtered = f.view !== 'all' || f.q.trim() || f.from || f.to || f.author || f.scope
  const old = list.filter((g) => g.test && upstream(g.test, 'req').id !== g.req.id)
  let warning = ''
  if (old.length) {
    const { test, req } = old[0]
    const action = old.length === 1 ? button('查看差异', 'diff', req.id + ':' + upstream(test, 'req').id) : ''
    warning = `<span class="warning">${old.length} 条需求的最近测试基于旧版需求 ${action}</span>`
  }
  return `<div class="summary"><div class="filter-info"><span role="status">共 <b>${list.length}</b> 条记录${f.from || f.to ? '　·　需求更新于 ' + esc(rangeLabel(f)) : ''}</span>
 ${filtered ? button('清除筛选', 'clear') : ''}</div>${warning}</div>`
}
export function board() {
  s.byId = new Map(s.records.map((r) => [r.id, r]))
  for (const history of s.requirementHistory?.values() || [])
    for (const r of history.records) s.byId.set(r.id, r)
  const k = s.page === 'dev' && s.view === 'devDesign' ? 'devDesign' : s.page,
    rows = eligible(k)
  const f = (s.filter ??= { view: 'all', q: s.sharedQuery || '', from: '', to: '', author: '', scope: 0 })
  f.q = s.sharedQuery ?? f.q
  const names = new Map(rows.map((g) => [g.req.proposer ?? g.req.uid, g.req.proposer_name ?? g.req.author]))
  const tools =
    k === 'req'
      ? button('AI 新建需求','aiReq','0','primary') +
        button('新建需求', 'edit', 'req:0', 'soft')
      : button(forms[k].action, 'choose', k, 'primary')
  const available = can(stageOf(k)) && (k === 'req' || rows.some((g) => !forms[k].edit || !g[k]))
  $('#metrics').innerHTML = overview(rows, k, f.scope)
  const scoped = rows.filter(summaries[k][f.scope][1])
  const views = {
    all: [{ req: '全部需求', design: '全部需求', devDesign: '全部方案', dev: '全部方案', test: '全部记录' }[k], () => true],
    mine: ['与我有关', (g) => s.involved?.has(g.num) ?? g.rows.some((t) => t.uid === s.user.id)],
    ...(k === 'test'
      ? {
          unverified: [
            '最新版本尚未验证',
            (g) => !g.test || g.test.content.result === '未完成' || differs(g.test, g),
          ],
        }
      : {}),
    changed: [
      '版本有差异',
      (g) => (k === 'req' ? [g.design, g.devDesign, g.dev, g.test].some((r) => differs(r, g)) : differs(g[k], g)),
    ],
  }
  const tabs = Object.entries(views)
    .map(
      ([id, [name, match]]) =>
        `<button type="button" data-action="mine" data-id="${id}" aria-pressed="${id === f.view}" class="${id === f.view ? 'selected' : ''}">${name}<span aria-hidden="true">${scoped.filter(match).length}</span></button>`,
    )
    .join('')
  $('#workspace').innerHTML = `<section class="panel">
 <div class="filters"><div class="segment">${tabs}</div>
 <div class="tools" id="tools">
 <div class="search"><input type="search" id="query" aria-label="搜索" placeholder="搜索编号、标题或提出人" value="${esc(f.q)}"></div>
 <select id="author" aria-label="提出人"><option value="">提出人</option>${[...names].map(([id, name]) => option(id, name, f.author)).join('')}</select>
 <button type="button" title="日期范围" aria-label="日期范围" class="soft calendar ${f.from || f.to ? 'accent' : ''}" data-action="dates"></button>
 ${available ? tools : ''}</div></div><div id="grid"></div></section>`
  const update = () => {
    const q = f.q.trim().toLowerCase()
    const list = scoped.filter((g) => {
      const r = g.req
      return (
        views[f.view][1](g) &&
        (!f.author || String(r.proposer ?? r.uid) === f.author) &&
        (!f.from || date(r.created) >= f.from) &&
        (!f.to || date(r.created) <= f.to) &&
        [number(g.num), r.content.title, r.proposer_name ?? r.author].some((v) => v.toLowerCase().includes(q))
      )
    })
    const blank = rows.length
      ? empty('没有匹配的记录', '调整关键词或筛选条件后再试。', button('清除筛选', 'clear'))
      : empty(
          { req: '暂无需求', design: '暂无需求', devDesign: '暂无设计方案', dev: '暂无设计方案', test: '暂无开发记录' }[k],
          {
            req: can(stageOf(k)) ? '点击右上角「新建需求」，登记本系统的第一条需求。' : '已提交的需求会显示在这里。',
            design: '提交需求后，即可在这里创建方案。',
            devDesign: '提交方案后，即可在这里编写开发设计。',
            dev: '提交方案后，即可在这里登记开发记录。',
            test: '登记开发记录后，即可在这里填写测试报告。',
          }[k],
          k === 'req' && !can(stageOf(k)) && can('admin')
            ? button('前往系统管理分配角色', 'nav', 'admin', 'soft')
            : '',
        )
    const pageSize = 50
    const pages = Math.ceil(list.length / pageSize)
    f.page = Math.min(f.page || 0, Math.max(0, pages - 1))
    const pagination =
      pages > 1
        ? '<div class="summary"><span>第 ' +
          (f.page + 1) +
          ' / ' +
          pages +
          ' 页</span><div class="tools">' +
          (f.page > 0 ? button('上一页', 'resultPage', -1, 'soft') : '') +
          (f.page + 1 < pages ? button('下一页', 'resultPage', 1, 'soft') : '') +
          '</div></div>'
        : ''
    $('#grid').innerHTML = list.length
      ? table(
          headings[k],
          list.slice(f.page * pageSize, (f.page + 1) * pageSize).map((g) => row(g, k)),
          'board ' + k,
        ) +
        countSummary(list, f) +
        pagination
      : blank
  }
  $('#query').oninput = (e) => {
    s.sharedQuery = f.q = e.target.value
    f.page = 0
    update()
  }
  $('#author').onchange = (e) => {
    f.author = e.target.value
    f.page = 0
    update()
  }
  update()
}

function section(i, label, html) {
  return `<section class="docsection"><h3><span aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>${esc(label)}</h3>${html}</section>`
}
function readDoc(k, c) {
  if (k !== 'dev') {
    const verdict = k === 'test' ? '<div class="verdict">测试结论 ' + badge(c.result) + '</div>' : ''
    return verdict + renderDoc(template(k, c))
  }
  const body = []
  for (const [key, name, type] of forms.dev.fields) {
    const value = type === 'git' && c.git ? [s.system.repos?.find(r => r.bindingId === c.git.repoId)?.name, c.git.branch, c.git.sha, c.git.message].filter(Boolean).join(' · ') : c[key]
    if (value) body.push(section(body.length, name, '<p>' + esc(value) + '</p>'))
  }
  return '<article>' + body.join('') + '</article>'
}
function repositoryLabel(id) {
  const repo = s.system.repos?.find(item => item.bindingId === id)
  return repo?.name || repo?.source || id
}
function developmentEvidence(trace) {
  return (trace.commits || [{sha:trace.sha}]).map(({bindingId, sha}) =>
    '<p>' + (bindingId ? esc(repositoryLabel(bindingId)) + ' · ' : '') + esc(sha) + '</p>' +
    trace.references.filter(x => x.bindingId === bindingId)
      .map(x => '<div>' + esc(x.path) + ' · L' + x.from + '–' + x.to + '</div>').join('')).join('')
}
function paper(r) {
  const { num, kind: k, content: c } = r
  const req = upstream(r, 'req')
  const info = [
    ['所属系统', s.system.name],
    [forms[k].edit ? forms[k].short + '版本' : '记录序号', tag(r)],
    [k === 'req' ? '提出人' : '提交人', k === 'req' ? (r.proposer_name ?? r.author) : r.author],
    ...(k === 'req' && r.proposer != null && r.proposer !== r.uid ? [['本版提交人', r.author]] : []),
    ['提交时间', date(r.created, true)],
    ...(r.graphVersion ? [['历史图谱版本', 'V' + r.graphVersion]] : []),
  ]
  return `<article class="panel paper">
 <div class="letterhead between">${forms[k].name}<span class="code">${esc(number(num))}</span></div>
 <h1>${esc(c.title || req.content.title)}</h1>
 <div class="dmeta">${info.map(([key, v]) => '<div><small>' + key + '</small><b>' + esc(v) + '</b></div>').join('')}</div>
 ${recordTime(r)}
 ${k === 'dev' ? '<div data-delivery></div>' : ''}
 ${r.parent ? '<div class="basis-chain">依据　' + chain(record(r.parent)) + '</div>' : ''}
 ${readDoc(k, c)}${knowledgeSummary(r.knowledge,k)}
 ${!r.skillSource ? '<p class="muted">未关联 Skill 运行</p>' :
  `<details class="req-knowledge"><summary>${esc(forms[k].name)}${k==='test'?'（采纳来源）':''} · Skill #${r.skillSource.version} · ${esc(r.skillSource.sha256.slice(0,12))}</summary>
  <p>运行号 ${esc(r.skillSource.runId)} · 运行修订 ${r.skillSource.revision} · 知识版本 ${r.skillSource.knowledgeRevision ?? '未绑定'}<br>
  ${policySummary(r.skillSource.policy)}<br>
  ${(r.skillSource.methods||[]).map(m=>esc(m.key)+' #'+m.version+' · '+esc(({completed:'工具加载，已提交结论',skipped:'人工跳过，待补充',omitted:'可选未采用'})[m.status]||m.status)+' · '+esc(m.digest.slice(0,12))+'<br>').join('')}
  ${r.skillSource.tools?.length?'只读工具查询　'+r.skillSource.tools.map(t=>esc(t.alias)+' R'+t.revision+'（'+(t.state==='empty'?'未命中':'已返回')+'）').join('、')+'<br>':''}正文摘要 ${esc(r.skillSource.sha256)}<br>包摘要 ${esc(r.skillSource.digest)}<br>引用文件 ${r.skillSource.files.map(f=>esc(f.path)).join('、')}</p></details>`}
 ${k === 'devDesign' && c.developmentSession?.references ? '<div class="git-trace"><strong>开发设计 Git 依据</strong>' +
    developmentEvidence(c.developmentSession) + '</div>' : ''}
 ${k === 'design' && can('admin') && s.analysisEnabled ? '<div class="git-trace"></div>' : ''}</article>`
}
function sidebar(r, list) {
  const { num, kind: k } = r
  const ver = forms[k].edit
  const history = list
    .map(
      (
        item,
      ) => `<button type="button" class="rev" data-action="detail" data-id="${item.id}" aria-pressed="${r.id === item.id}">
 <b>${tag(item)}</b><span>${esc(item.author)}</span><time>${date(item.created, true)}</time></button>`,
    )
    .join('')
  const current = Object.fromEntries(Object.keys(forms).map((type) => [type, latest(num, type)]))
  const relations = Object.keys(forms)
    .filter((type) => type !== k)
    .map((type) => {
      const item = current[type],
        p = record(item?.parent)
      const value =
        type === 'test' && item
          ? `<button type="button" data-action="detail" data-id="${item.id}" class="${differs(item, current) ? 'earlier' : ''}">${badge(item.content.result)}</button>`
          : link(item)
      const basis = p ? '依据' + forms[p.kind].short + ' ' + tag(p) : esc(item?.author || '暂无记录')
      return `<div class="related">${forms[type].short}${value}<small>${basis}</small></div>`
    })
    .join('')
  // Keep the viewed record's actual basis separate from the latest related records.
  const sample = k === 'req' ? current.test || current.dev || current.devDesign || current.design : r
  const ref = upstream(sample, 'req')
  const plan = upstream(sample, 'design')
  const detailBasis = upstream(sample, 'devDesign')
  let note = ''
  if (ref && ref.id !== current.req.id) {
    const who =
      k === 'req' ? { test: '最近一次测试', dev: '最新开发记录', devDesign: '最新开发设计', design: '最新方案' }[sample.kind] : '本记录'
    note =
      who +
      '依据需求 ' +
      tag(ref) +
      '，最新需求为 ' +
      tag(current.req) +
      '。' +
      button('查看差异', 'diff', current.req.id + ':' + ref.id)
  } else if (plan && plan.id !== current.design.id) {
    note =
      '此版本关联方案 ' +
      tag(plan) +
      '，最新方案为 ' +
      tag(current.design) +
      '。' +
      button('查看差异', 'diff', current.design.id + ':' + plan.id)
  } else if (detailBasis && detailBasis.id !== current.devDesign.id) {
    note = '此版本关联开发设计 ' + tag(detailBasis) + '，最新开发设计为 ' + tag(current.devDesign) +
      '。' + button('查看差异', 'diff', current.devDesign.id + ':' + detailBasis.id)
  } else if (sample?.kind === 'test' && sample.parent !== current.dev.id) {
    note =
      '该测试依据第 ' +
      record(sample.parent).version +
      ' 次开发记录，最新开发记录为' +
      tag(current.dev) +
      '。'
  }
  return `<aside class="rightpanel"><section class="side panel"><div class="between">
 <h2>${ver ? '版本记录' : '历次记录'}</h2><small>共 ${list.length} ${ver ? '版' : '次'}</small></div><div class="revisions">${history}</div></section>
 <section class="side panel"><h2>最新关联记录</h2>${relations}${note ? '<div class="notice">' + note + '</div>' : ''}</section></aside>`
}
function compareFields(r, base) {
  const fields = compareDocs(template(r.kind, base.content), template(r.kind, r.content))
  if (r.parent !== base.parent)
    fields.unshift({ name: '依据' + forms[record(r.parent).kind].short, a: tag(record(base.parent)), b: tag(record(r.parent)), changed: true })
  if (r.content.title !== base.content.title)
    fields.unshift({ name: '需求标题', a: base.content.title, b: r.content.title, changed: true })
  return fields
}
function diffBody(i, name, type, v) {
  if (type !== 'rich') return section(i, name, '<p>' + esc(v) + '</p>')
  return '<div class="diff-body">' + (v ? renderDoc(v) : '<small>此版本没有该章节</small>') + '</div>'
}
function comparison(r, base, list) {
  const fields = compareFields(r, base)
  const count = fields.filter((f) => f.changed).length
  const caption = (item) => esc(item.author) + '　' + date(item.created, true)
  const options = opts(
    list.filter((item) => item.id !== r.id),
    base.id,
    tag,
  )
  const name = esc(r.content.title || upstream(r, 'req').content.title)
  const versionLabels = ['对比版本　' + tag(base), (list[0] === r ? '当前版本　' : '查看版本　') + tag(r)]
  return `<div class="page frame"><div class="between readhead"><h1>${name}</h1><div class="tools"><small>${count ? '变更 ' + count + ' 项' : '两版内容一致'}</small>
 ${count ? '<label class="tick"><input type="checkbox" id="only">只看变化</label>' : ''}</div></div>
 <div class="compare">
 <div class="version between old"><label>对比版本<select aria-label="对比版本" id="compare">${options}</select></label><small>${caption(base)}</small></div>
 <div class="version between new"><b>${versionLabels[1]}</b><small>${caption(r)}</small></div>
 ${fields.map(({ name, type, a, b, changed }, i) => [a, b].map((v, j) => `<div class="${j ? 'new' : 'old'} ${changed ? 'changed' : 'same'}"><small class="diff-label">${versionLabels[j]}</small>${diffBody(i, name, type, v)}</div>`).join('')).join('')}
 </div></div>`
}
async function loadHistory(num) {
  if (!num) return null
  const sid = s.system.id
  const cache = (s.requirementHistory ??= new Map())
  if (!cache.has(num)) {
    const data = await api('systems/' + sid + '/board/requirements/' + num)
    if (s.system?.id !== sid || s.requirementHistory !== cache)
      throw new Error('当前页面已更新，请重新打开成果')
    for (const r of data.records) {
      const existing = record(r.id)
      if (existing?.hydrated) Object.assign(r, existing)
      s.byId.set(r.id, r)
    }
    cache.set(num, data)
  }
  return cache.get(num)
}

async function loadRecords(...records) {
  const sid = s.system.id
  await Promise.all(
    [...new Set(records.filter((r) => r && !r.hydrated))].map(async (r) => {
      const result = await api('systems/' + sid + '/board/records/' + r.id)
      Object.assign(r, result, { hydrated: true })
    }),
  )
  if (s.system?.id !== sid) throw new Error('系统已切换，请重新打开成果')
}

let detailTicket = 0
async function detail(id, compareId) {
  const summary = record(id)
  if (!summary) return
  const reader = $('#reader')
  const main = $('main')
  const ticket = ++detailTicket
  const isCurrent = () => ticket === detailTicket && reader.isConnected
  const loading = document.createElement('div')
  loading.className = 'page frame'
  loading.setAttribute('role', 'status')
  loading.textContent = '正在读取成果…'
  if (reader.hidden) {
    reader.dataset.top = main.scrollTop
    reader.returnFocus = document.activeElement
    $('#listing').hidden = true
    reader.hidden = false
    reader.append(loading)
  } else {
    reader.querySelector('[role=status]')?.remove()
    // Keep version selection available while withholding the previous conclusion and basis.
    for (const el of reader.querySelectorAll('.paper, .rightpanel .notice, .compare > :not(.version)'))
      el.style.display = 'none'
    reader.prepend(loading)
  }
  try {
    await loadHistory(summary.num)
    if (!isCurrent()) return
    await loadRecords(record(id), record(compareId))
    if (!isCurrent()) return
  } catch (err) {
    if (!isCurrent()) return
    loading.remove()
    if (!reader.children.length) back()
    else
      for (const el of reader.querySelectorAll('.paper, .rightpanel .notice, .compare > :not(.version)'))
        el.style.removeProperty('display')
    throw err
  }
  const r = record(id),
    { num, kind: k } = r,
    spec = forms[k],
    base = record(compareId)
  const list = revisions(num, k),
    last = list[0]
  const editable = spec.edit && can(stageOf(k)) && r === last && (k !== 'req' || s.user.root || s.user.id === (r.maintainer ?? r.uid))
  const scheme = latest(num,'design')
  const compared = spec.edit && list.length > 1
  const pair = last.id + ':' + (r === last ? list[1]?.id : r.id)
  const handoff = {
    req: can('design') && !scheme
      ? button('开始方案设计', 'handoff', 'design:' + num + ':' + r.id, 'primary') : '',
    design: can('dev') && !latest(num, 'devDesign')
      ? button('开始开发设计', 'handoff', 'devDesign:' + num + ':' + r.id, 'primary') : '',
    devDesign: can('dev')
      ? button('登记开发', 'handoff', 'dev:' + num + ':' + r.id, 'primary') : '',
    dev: can('test') ? button('开始测试', 'handoff', 'test:' + num + ':' + r.id, 'primary') : '',
    test: '',
  }[k] || ''
  const actions = base
    ? button('返回' + spec.name, 'detail', r.id, 'soft')
    : (compared ? button('版本对比', 'diff', pair, editable ? 'soft' : 'primary') : '') +
      (k==='design' && can('dev')
        ? button(latest(num,'devDesign')?'按此方案修订开发设计':'AI 开发设计','aiDev',num+':'+r.id,'soft') : '')+
      (k==='devDesign' && r===last && can('dev')
        ? button('AI 编码与自测','aiDev',num+':'+r.parent+':code','soft') : '')+
      (editable && k === 'design' ? button('AI 编辑方案','aiDesign',num+':'+r.parent,'soft') : '') +
      (k === 'req' && can('design')
        ? button(!scheme ? 'AI 新建方案' : scheme.parent === r.id ? 'AI 编辑方案' : '按需求 '+tag(r)+' 修订方案',
          'aiDesign',num+':'+r.id,'soft') : '') +
      (editable && k === 'req' ? button('AI 编辑需求','aiReq',r.id,'soft') : '') +
      (editable ? button(spec.edit, 'edit', k + ':' + num, 'primary') : '') + handoff
  reader.innerHTML = `<div class="headline"><div class="frame docnav">
 <div class="breadcrumbs">${button(s.system.name, 'back')}<span>›</span>${button(menus[s.page], 'back')}<span>›</span>${base ? link(r, number(num)) + '<span>›</span>' : ''}<b>${base ? '版本对比' : spec.name}</b></div>
 <div class="tools">${button('时间', 'timeline', num + ':' + stageOf(k), 'soft')}${button('返回列表', 'back', '', 'soft')}${actions}</div></div></div>
 ${base ? comparison(r, base, list) : '<div class="page frame document">' + paper(r) + sidebar(r, list) + '</div>'}`
  applyReadStyles(reader)
  if (r.knowledge) wireKnowledge(reader, r.id)
  if (r.kind === 'dev') void mountDelivery(reader.querySelector('[data-delivery]'), r.id)
  const trace = $('.git-trace', reader)
  if (trace && k === 'design') {
    void api(route('design-analysis/evidence/' + r.id)).then((proof) => {
      if (!isCurrent() || !trace.isConnected) return
      const uses = proof?.uses?.filter(u => u.sha) || []
      if (uses.length) trace.innerHTML = '<strong>Git 依据 · 静态查阅</strong>' + uses.map(u =>
        '<p>' + (uses.length > 1 ? esc(u.name || repositoryLabel(u.bindingId)) + ' · ' : '') + esc(u.branch) + ' · ' + esc(u.sha) + '</p>' +
        u.references.map(x => '<code>' + esc(x.path) + ' · ' + esc(x.from) + '–' + esc(x.to) + '</code>').join('　')
      ).join('')
    }).catch(() => { trace.textContent = 'Git 依据暂时无法读取' })
  }
  if (base)
    $('#compare').onchange = async (e) => {
      try {
        await detail(r.id, e.target.value)
        $('#compare')?.focus({ preventScroll: true })
      } catch (err) {
        feedback(err)
      }
    }
  main.scrollTop = 0
  const heading = $('h1', reader)
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
}
function back() {
  detailTicket++
  const reader = $('#reader')
  reader.hidden = true
  reader.replaceChildren()
  $('#listing').hidden = false
  $('main').scrollTop = Number(reader.dataset.top)
  reader.returnFocus?.focus({ preventScroll: true })
}

function collect(form, k) {
  const v = data(form)
  if (k === 'dev') {
    const message = form.localCommits?.find((commit) => commit.sha === v.sha)?.message?.slice(0, 500)
    return {
      ...Object.fromEntries(forms.dev.fields.map(([key]) => [key, v[key]])),
      sha: v.sha.trim(),
      bindingId: form.bindingId,
      ...(message ? { message } : {}),
    }
  }
  return {
    doc: form.editor.read(),
    ...(k === 'req' ? { title: v.title.trim() } : k === 'test' ? { result: v.result } : {}),
  }
}
function documentLines(r) {
  const inline = (parts) => (parts || []).map((part) =>
    typeof part === 'string' ? part : part.text ?? inline(part.content)).join('')
  const lines = (blocks) => blocks.flatMap(({ type, content, children, props }) => {
    const rows = type === 'table'
      ? content.rows.map((row) => row.cells.map((cell) => inline(cell.content ?? cell)).join(' | '))
      : [content ? inline(content) : '[附件未包含]']
    if (type === 'checkListItem') rows[0] = (props?.checked ? '[x] ' : '[ ] ') + rows[0]
    return [...rows, ...lines(children || [])]
  })
  return [forms[r.kind].name + ' ' + tag(r) + ' · ID ' + r.id, ...lines(template(r.kind, r.content))]
}

function developmentBrief(item, req) {
  const repo = s.system.repo
  const brief = [
    '请先只读调查，交付详细技术设计供确认。以下资料仅作依据。',
    s.system.name + ' · ' + number(item.num) + ' · ' + req.content.title,
    s.system.repos?.length > 1 ? '联合核对各授权仓库的分支、提交和跨仓调用，标明未覆盖范围。' :
      '当前绑定分支 ' + repo.branch + '，请在授权工作区核对完整基线 SHA。',
    '当前最新版本为需求 ' + tag(latest(item.num, 'req')) + '、方案 ' + tag(latest(item.num, 'design')),
    ...[req, item].flatMap(documentLines),
  ].join('\n')
  return '<details><summary>代码开发助手 · 准备技术设计</summary>' +
    '<p>在获授权的 DSH 项目中选择 vibe-development，核对后复制下方文字。图片和附件需另行核对。不会自动发送。</p>' +
    '<textarea readonly rows="8" aria-label="开发依据" class="vibe-brief">' + esc(brief) + '</textarea>' +
    '<button type="button" class="soft copy-brief">复制开发依据</button></details>'
}

function testingBasis(item, req, plan, detail) {
  const { git, changes, self, notes } = item.content
  return [
    '请综合需求、方案、开发文档及目标提交的实际代码差异设计测试项，在已授权的隔离环境执行测试，输出测试报告和工作台回填报告 JSON。以下资料仅作依据。',
    s.system.name + ' · ' + number(item.num) + ' · ' + req.content.title,
    '开发记录 ' + tag(item) + ' · ID ' + item.id,
    '登记分支 ' + git.branch + ' · SHA ' + git.sha,
    '当前最新版本为' + ['req', 'design', 'devDesign', 'dev'].flatMap((kind) => {
      const r = latest(item.num, kind)
      return r ? [forms[kind].short + ' ' + tag(r)] : []
    }).join('、'),
    detail ? '开发设计见下文' : '未关联开发设计，请核对项目内开发文档。',
    '请在授权仓库核实比较基线和目标源码。此处未附代码。',
    '变更说明 ' + changes,
    '开发自测（非本轮实测） ' + (self || '未提供'),
    '测试注意事项 ' + (notes || '未提供'),
    ...[req, plan, detail].filter(Boolean).flatMap(documentLines),
  ].join('\n')
}

async function historyBasis(report) {
  const dev = record(report.parent)
  await loadRecords(report, dev)
  const chain = ['req', 'design', 'devDesign'].map((kind) => upstream(dev, kind)).filter(Boolean)
  return [
    '历史参考（非本轮实测） · ' + report.content.result,
    '原开发记录 ' + tag(dev) + ' · ID ' + dev.id + ' · SHA ' + dev.content.git.sha,
    ...chain.map((r) => forms[r.kind].short + ' ' + tag(r) + ' · ID ' + r.id),
    ...documentLines(report),
  ].join('\n')
}

function devInputs() {
  const repos = s.system.repos || []
  const selector = repos.length > 1
    ? '<label>代码仓库<select name="repository">' +
      repos.map(r => option(r.bindingId, (r.name ? r.name + ' · ' : '') + r.source + ' · ' + r.branch)).join('') +
      '</select></label>'
    : ''
  return selector + forms.dev.fields
    .map(([name, label, type]) => {
      if (type === 'git' && !s.localGit)
        return field(
          'Git 提交',
          'sha',
          '',
          'required pattern="[0-9a-fA-F]{40}|[0-9a-fA-F]{64}" maxlength="64" placeholder="输入完整提交哈希"',
        ) + '<p class="muted">在 DSH 桌面插件中可从本地副本选择提交。</p>'
      if (type === 'git')
        return (
          '<label>Git 提交<span aria-hidden="true" class="required">*</span> · ' +
          (repos.length > 1 ? '当前仓库' : esc(s.system.repo.branch)) +
          '<select name="sha" required><option value="">正在读取…</option></select></label><div class="tools"><input name="keyword" placeholder="提交说明或完整提交哈希" aria-label="查询提交">' +
          button('查询提交', 'commits', '', 'soft') +
          '</div>'
        )
      return field(
        label,
        name,
        '',
        'rows="3" maxlength="40000" ' + (type === 'required' ? 'required' : ''),
        true,
      )
    })
    .join('')
}
async function edit(key, preferredParent) {
  const [k, n, researchId] = key.split(':'),
    num = Number(n)
  if (k === 'dev' && !s.system.repo) throw new Error('请先在系统管理中绑定 Git 仓库')
  const history = await loadHistory(num)
  const spec = forms[k],
    last = latest(num, k)
  await loadRecords(spec.edit ? last : null)
  let base = last?.version || 0
  const old = spec.edit && last ? last.content : null
  const stage = stageOf(k)
  const parentKind = k === 'dev' && latest(num, 'devDesign') ? 'devDesign' : spec.parent
  const sources = parentKind ? revisions(num, parentKind) : []
  const source = (preferredParent && sources.find((item) => item.id === preferredParent)) || sources[0]
  if (preferredParent && source?.id !== preferredParent) throw new Error('所选依据已变化，请重新打开成果')
  if (parentKind && !source) throw new Error('未找到登记依据，请刷新后重试')
  const slot = researchId
    ? s.calendar.times.find((t) => t.id === Number(researchId))
    : (history?.times.find((t) => t.kind === stage) ?? current(num, stage))
  const caption = last && spec.edit ? spec.edit : spec.action
  let html =
    '<div class="meta">' +
    esc(s.system.name) +
    (num ? '　/　' + esc(number(num)) + '　/　' + esc(title(num)) : '') +
    '　·　' +
    esc(s.user.name) +
    '</div>'
  if (source) {
    html += '<div class="basis-input">'
    html +=
      '<label>依据' +
      forms[source.kind].short +
      '<select name="parent">' +
      opts(
        sources,
        source.id,
        (r) => tag(r) + ' · ' + (r.content.git?.sha.slice(0, 10) || r.author) + ' · ' + date(r.created),
      ) +
      '</select></label>'
    if (k === 'test')
      html +=
        '<label>测试结论<select name="result"><option>未完成</option><option>通过</option><option>未通过</option></select></label>'
    html += '</div>'
  }
  if (k === 'dev' && source.kind === 'design')
    html += '<p class="muted">本需求尚无开发设计，将直接依据方案登记。</p>'
  if (k === 'devDesign')
    html += '<p class="muted">与开发记录共用代码开发排期。提交后生成 V' + (base + 1) + '。</p>'
  if (k === 'devDesign' && last && source.id !== last.parent)
    html += '<p class="notice">上版开发设计依据方案 ' + tag(record(last.parent)) +
      '，当前默认选择最新方案 ' + tag(source) + '，请核对。</p>'
  if (k === 'design' && last && source.id !== last.parent)
    html +=
      '<p class="notice">上版方案依据需求 ' +
      tag(record(last.parent)) +
      '，最新需求为 ' +
      tag(source) +
      '。</p>'
  if (k === 'dev') html += inlineTime(stage, num, slot) + devInputs()
  else {
    if (k === 'req')
      html +=
        '<input name="title" aria-label="需求标题" required maxlength="180" placeholder="输入需求标题" value="' +
        esc(old?.title || slot?.title) +
        '">'
    html += inlineTime(stage, num, slot)
    if (k === 'design' && source && s.analysisEnabled) html += '<aside id="design-analysis" hidden></aside>'
  }
  if (s.system.knowledgeRevision)
    html += '<details class="req-knowledge" id="req-knowledge" open><summary>知识参考 · 待检索</summary>' +
      (k === 'test' ? '<p class="muted">手动检索仅供查阅。使用测试助手时请选择「检索并预览可复制依据」，核对片段后再复制。关联测试项时填写首列编号，如 TC-01。</p>' :
      '<p class="muted">手动检索只发送关键词。生成建议时自动提取业务词，并将授权片段发送给模型。请勿输入敏感信息。</p>') +
      '<div class="tools"><input aria-label="知识关键词" maxlength="64" placeholder="可指定关键词，如 维修工单 车间">' +
      '<button type="button" class="soft">检索知识库</button></div><div class="kb-results"></div></details>'
  if (k !== 'dev') html += '<div id="notebook"></div>'
  const wrap =
    '<div class="' +
    (source ? 'split' : '') +
    '">' +
    (source ? '<div id="source"></div>' : '') +
    '<div id="inputs">' +
    html +
    '</div></div><div id="preview" hidden></div>'
  const f = modal(
    caption,
    wrap,
    spec.submit,
    async (v) => {
      const acknowledge = $('.conflict input', f)
      if (acknowledge && !acknowledge.checked) {
        $('.conflict', f).scrollIntoView({ block: 'start' })
        throw Error('请先核对最新提交，并确认本次内容。')
      }
      const payload = {
        kind: k,
        requestId: f.requestId,
        ...(k==='test' && f.stageProof ? {stageProof:f.stageProof}:{}),
        num: num || undefined,
        base,
        parent: v.parent,
        content: collect(f, k),
        timing: readChange(v, slot, !!slot),
        ...(f.readKnowledge ? { knowledge: f.readKnowledge() } : {}),
        ...(k === 'design' && f.designAnalysisTicket && f.designAnalysisSnapshot === JSON.stringify(f.editor.read())
          ? { designAnalysis: f.designAnalysisTicket } : {}),
      }
      const result = await api(route('records'), payload).catch(async (err) => {
        if (num && err.status === 409 && err.message.includes('已有新版本')) {
          const updated = await api(route('board/requirements/' + num))
          const newest = updated.records.find((r) => r.kind === k)
          if (newest && newest.version > base) {
            await loadRecords(newest)
            if (!f.isConnected) throw err
            const panel = document.createElement('section')
            panel.className = 'conflict'
            panel.innerHTML =
              '<strong>已收到更新 · ' +
              esc(tag(newest)) +
              '　' +
              esc(newest.author) +
              '</strong>' +
              '<details open><summary>查看最新提交</summary><div class="incoming">' +
              esc(newest.content.title) +
              readDoc(k, newest.content) +
              '</div></details>' +
              '<label><input type="checkbox"> 我已核对最新提交，保留下方编辑并作为第 ' +
              (newest.version + 1) +
              (spec.edit ? ' 版' : ' 次记录') +
              '提交</label>'
            $('.conflict', f)?.remove()
            $('#inputs', f).prepend(panel)
            applyReadStyles(panel)
            base = newest.version
            f.resetKnowledge?.()
            f.resetDesignAnalysis?.()
            if (!$('#preview', f).hidden) $('[data-action=preview]', f).click()
            $('.body', f).scrollTop = 0
            panel.scrollIntoView({ block: 'start' })
            err.message = '已有新版本，当前编辑已保留，请核对后再提交。'
          }
        }
        if (err.message.includes('排期已被更新')) {
          const latest = await api(route('schedule')).catch(() => null)
          const item = latest?.times.find(
            (t) => !t.canceled && t.kind === stage && (researchId ? t.id === slot?.id : t.num === num),
          )
          if (latest) err.message += '。最新值　' + timeLine(item)
        }
        throw err
      })
      s.filter = null
      return number(result.num) + ' · ' + spec.name + '已提交'
    },
    {
      cls: k === 'dev' ? 'wide editor' : source ? 'wide editor rich' : 'editor rich',
      focus: source ? '#inputs textarea' : '[name=title]',
      extra:
        (k === 'req'
          ? button('在 DSH 中另开分析会话', 'aiReq', last?.id ?? 0, 'soft')
          : '') +
        (k === 'design' && source && s.analysisEnabled
          ? '<button type="button" class="soft analysis-toggle design-toggle" aria-expanded="false" aria-controls="design-analysis">方案设计助手</button>'
          : '') +
        button('预览', 'preview', k, 'soft') +
        (k !== 'dev'
          ? '<input type="file" multiple class="pick-files" hidden><button type="button" class="soft add-files">图片与附件</button><small class="slash-tip">可粘贴截图 · 单个文件 ≤ 100 MB</small>'
          : '') +
        (source && k !== 'dev' ? button('收起参考', 'fold') : ''),
    },
  )
  wireInline(f, slot)
  f.timeSlot = slot
  if (k !== 'dev') {
    const uploadsPath = route('uploads/' + k + '?name=')
    const cleanupPath = route('discard')
    f.editor = mountEditor(
      $('#notebook', f),
      template(k, old),
      () => {
        dlg.dataset.dirty = '1'
        $('.error', f).textContent = ''
      },
      {
        send: (file) => api(uploadsPath + encodeURIComponent(file.name), file),
        // The server only removes unpublished files. Abandoned uploads also expire.
        discard: (ids) => void api(cleanupPath, { ids }).catch(() => {}),
      },
    )
    if (k === 'design' && source && s.analysisEnabled) mountDesignAnalysis(f, { num, getBase: () => base })
    if (k === 'req')
      $('[name=title]', f).onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault()
          f.editor.focus()
        }
      }
  }
  mountKnowledge(f, num || undefined, () => base, k)
  // The form is interactive while its reference documents load.
  if (k === 'dev') {
    const selector = $('[name=repository]', f)
    f.bindingId = selector?.value || s.system.repo.bindingId
    if (selector) selector.onchange = () => {
      f.bindingId = selector.value
      f.localCommits = []
      $('[name=sha]', f).value = ''
      f.resetKnowledge?.()
      if (s.localGit) {
        $('[name=keyword]', f).value = ''
        lookup(f).catch(feedback)
      }
    }
    if (s.localGit) {
      $('[name=keyword]', f).onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          lookup(f).catch(feedback)
        }
      }
      lookup(f).catch(feedback)
    }
  }
  if (source) {
    const el = $('select[name=parent]', f)
    const blank = k === 'test' && (s.analysisEnabled || s.system.skillStages?.test) ? f.editor.read().blocks : null
    const update = async () => {
      const item = record(el.value),
        req = upstream(item, 'req')
      $('#source', f).textContent = '正在加载所选依据…'
      const plan = upstream(item, 'design')
      const detail = upstream(item, 'devDesign')
      await loadRecords(item, req, plan, detail)
      if (!f.isConnected || String(item.id) !== el.value) return
      f.knowledgeTitle = req.content.title
      if (k === 'test') f.testSha = item.content.git?.sha
      $('#source').scrollTop = 0
      $('#source').innerHTML =
        (k === 'dev' && s.analysisEnabled ? developmentBrief(plan, req) : '') +
        '<small>' +
        forms[item.kind].name +
        '　' +
        tag(item) +
        (item.kind === 'req' ? '' : '　·　需求 ' + tag(req)) +
        '</small><h2>' +
        esc(req.content.title) +
        '</h2>' +
        readDoc(item.kind, item.content) +
        (item.kind !== 'req'
          ? '<details><summary>需求说明书</summary>' + readDoc('req', req.content) + '</details>'
          : '') +
        (detail && detail !== item
          ? '<details><summary>开发设计 ' + tag(detail) + '</summary>' + readDoc('devDesign', detail.content) + '</details>'
          : '') +
        (plan && plan !== item
          ? '<details><summary>设计方案</summary><small>方案 ' + tag(plan) + '</small>' +
            readDoc('design', plan.content) + '</details>'
          : '')
      if (blank && item.content.git?.sha) {
        mountTesting(f, {
          item, blank, basis: testingBasis(item, req, plan, detail),
          reports: revisions(num, 'test').map((r) => ({
            id: r.id, label: tag(r) + ' · ' + r.content.result + ' · 开发' + tag(record(r.parent)),
          })),
          history: (id) => historyBasis(record(id)),
        })
      }
      const copy = $('.copy-brief', f)
      if (copy && k !== 'test') copy.onclick = async () => {
        const area = $('textarea', copy.parentElement)
        try {
          await navigator.clipboard.writeText(area.value)
          copy.textContent = '已复制' + area.getAttribute('aria-label')
        } catch {
          area.select()
          copy.textContent = '请手动复制所选文字'
        }
      }
      applyReadStyles($('#source'))
    }
    el.onchange = () => {
      f.knowledgeTitle = ''
      f.testSha = undefined
      f.resetKnowledge?.()
      f.resetDesignAnalysis?.()
      return update().catch(feedback)
    }
    await update()
  }
}
async function lookup(f) {
  const sel = $('[name=sha]', f)
  const q = $('[name=keyword]', f).value
  const search = (f.commitSearch || 0) + 1
  f.commitSearch = search
  f.resetKnowledge?.()
  sel.innerHTML = option('', '正在读取…')
  $('.error', f).textContent = ''
  try {
    const rows = await api(route('local/commits'), { bindingId: f.bindingId, q })
    if (!f.isConnected || f.commitSearch !== search) return
    f.localCommits = rows
    sel.innerHTML =
      option('', rows.length ? '选择提交' : '没有匹配的提交') +
      rows.map((x) => option(x.sha, x.sha.slice(0, 10) + ' · ' + x.message)).join('')
  } catch (e) {
    if (!f.isConnected || f.commitSearch !== search) return
    sel.innerHTML = option('', '无法获取提交，请检查本地副本')
    throw e
  }
}
let opening = false
export const docActions = {
  handoff(id) {
    const [kind, number, parent] = id.split(':')
    if (!can(stageOf(kind))) throw new Error('没有操作权限')
    return edit(kind + ':' + number, Number(parent))
  },
  aiDev(id,btn){
    const [number,version,mode]=id.split(':')
    const num=Number(number)
    return docActions.aiReq('0',btn,{development:true,num,parent:Number(version),record:latest(num,'devDesign')?.id??null,coding:mode==='code'})
  },
  aiDesign(id,btn) {
    const [num,parent] = id.split(':').map(Number)
    return docActions.aiReq('0',btn,{num,parent,record:latest(num,'design')?.id??null})
  },
  async aiReq(id, btn, design) {
    if (opening) return
    const row = Number(id) ? s.byId.get(Number(id)) : null
    if (Number(id) && !row) throw Error('请刷新后再编辑')
    if (!(design?.development ? s.nativeDevelopment : s.nativeSessions))
      return desktopGuide(btn.textContent, design?.development ? '代码开发' : design ? '方案设计' : '需求管理', design?.num || row?.num)
    const stages=s.system.skillStages
    if (design && (design.development ? stages?.dev || stages?.devDesign : stages?.design) && !s.stageSessions)
      throw Error('请升级 Vibe 插件并重新打开 DSH 工作台')
    const managed = !design && s.system.requirementSkillProtocol === 2
    if (managed && !s.managedRequirement) throw Error('请升级 Vibe 插件并重新打开 DSH 工作台')
    let form
    if (managed && btn.form?.editor) {
      if (!window.confirm('将当前标题和正文带入新的 DSH 会话？原表单保留，排期和知识确认不会转入。')) return
      form = collect(btn.form, 'req')
      if (JSON.stringify(form.doc).includes('/uploads/')) throw Error('含附件的表单请先保存，再从需求详情进入 AI 编辑')
    }
    const repos = s.system.repos ?? [s.system.repo].filter(Boolean)
    if (design && !design.choice && repos.length && s.analysisEnabled && s.nativeDevelopment) {
      if (!s.localPaths) throw Error('请升级 Vibe 桌面插件再使用本机仓库')
      const open = async use => {
        close(true)
        await docActions.aiReq(id, btn, { ...design, choice: true, withoutGit: !use,
          useRepositories: use ? repos.map(r => r.bindingId) : undefined })
      }
      const prompt = modal('本次会话使用代码仓库？',
        repos.map(r => '<p>' + esc(r.name || r.source) + ' · ' + esc(r.branch) + '</p>').join('') +
        '<p class="muted">DSH 会将相关文件名和已提交的代码片段发给 DeepSeek。' +
        (design.development ? '编码时还会发送差异及自测结果。' : '') + '</p>',
        '使用代码仓库', async () => { await open(true); return false },
        { extra: design.development ? '' : '<button type="button" class="soft" id="no-repo">仅按需求</button>' })
      const skip = $('#no-repo', prompt)
      if (skip) skip.onclick = () => open(false).catch(feedback)
      return
    }
    if (design?.development && !design.useRepositories?.length) throw Error('请检查系统仓库和服务端代码分析功能')
    opening = btn.disabled = true
    const original = btn.textContent
    btn.textContent = design ? '正在检查本机副本…' : '正在打开 DSH…'
    const task = {sid:s.system.id, form, num:row?.num, record:row?.id,...design}
    try {
      await openDsh(design?.development?'development-session':design?'design-session':managed?'requirement-managed':'requirement-session',task)
    } finally {
      opening = btn.disabled = false
      btn.textContent = original
    }
  },
  back,
  resultPage: (delta) => {
    s.filter.page = (s.filter.page || 0) + Number(delta)
    board()
    $('#grid [data-action=resultPage]')?.focus()
  },
  scope: (v) => {
    s.filter.scope = Number(v)
    s.filter.page = 0
    board()
    $('.overview [aria-pressed=true]').focus({ preventScroll: true })
  },
  mine: (v) => {
    s.filter.view = v
    s.filter.page = 0
    board()
    $('.filters .selected').focus({ preventScroll: true })
  },
  clear: () => {
    s.filter = null
    s.sharedQuery = ''
    board()
  },
  dates: () => {
    const f = s.filter
    const form = modal(
      '需求更新时间',
      field('开始日期', 'from', f.from, 'type="date"') + field('结束日期', 'to', f.to, 'type="date"'),
      '应用',
      (v) => {
        if (v.from && v.to && v.from > v.to) throw new Error('结束日期不能早于开始日期')
        Object.assign(f, v, { page: 0 })
        return null
      },
      { extra: button('重置', 'resetDate') },
    )
    form.querySelector('[name=to]').max = date(Date.now())
  },
  resetDate: () => all('input[type=date]', dlg).forEach((i) => (i.value = '')),
  detail: (id) => detail(id),
  diff: (id) => detail(...id.split(':')),
  choose: (k) => {
    const rows = eligible(k).filter((g) => !forms[k].edit || !g[k])
    modal(
      forms[k].action,
      '<label>选择需求<select name="num">' +
        rows.map((g) => option(g.num, number(g.num) + ' · ' + g.req.content.title)).join('') +
        '</select></label>',
      '继续',
      async (v) => {
        await edit(k + ':' + v.num)
        return false
      },
    )
  },
  edit: (key) => edit(key),
  fold: (_, btn) => {
    const split = $('.split', dlg)
    btn.textContent = split.classList.toggle('folded') ? '展开参考' : '收起参考'
  },
  commits: (_, btn) => lookup(btn.form),
  preview: (k, btn) => {
    const f = btn.form,
      area = $('#preview'),
      editor = area.previousElementSibling
    if (area.hidden) {
      if (!f.reportValidity()) return
      f.dataset.scroll = $('.body', f).scrollTop
      const content = collect(f, k),
        r = record(data(f).parent)
      area.innerHTML =
        '<small>' +
        forms[k].name +
        ' · 预览</small><h1>' +
        esc(content.title || upstream(r, 'req')?.content.title) +
        '</h1>' +
        (r ? '<p>依据' + forms[r.kind].short + ' ' + tag(r) + '</p>' : '') +
        previewTime(data(f), f.timeSlot) +
        readDoc(k, content) + (f.readKnowledge?.(true) || '')
      applyReadStyles(area)
    }
    const fold = $('[data-action=fold]', f)
    if (fold) fold.hidden = area.hidden
    const analysis = $('.analysis-toggle', f)
    if (analysis) analysis.hidden = area.hidden
    editor.hidden = area.hidden
    area.hidden = !area.hidden
    btn.textContent = area.hidden ? '预览' : '继续编辑'
    $('.body', dlg).scrollTop = area.hidden ? Number(f.dataset.scroll) : 0
  },
}
