import { fromProseMirror } from './legacy.js'
const runs = (value) => (value ? [{ type: 'text', text: value, styles: {} }] : [])
const paragraph = (value) => ({ type: 'paragraph', content: runs(value) })
const heading = (name) => ({ type: 'heading', props: { level: 2 }, content: runs(name) })
const table = (headers, rows) => ({
  type: 'table',
  content: {
    type: 'tableContent',
    headerRows: 1,
    rows: [headers, ...rows].map((values) => ({
      cells: values.map((v) => ({ type: 'tableCell', props: {}, content: runs(v) })),
    })),
  },
})
export function template(k, c) {
  if (c?.doc?.type === 'blocknote') return c.doc.blocks
  if (c?.doc) return fromProseMirror(c.doc)
  const blocks = []
  const add = (name, value) => {
    if (!c || value) blocks.push(heading(name), paragraph(value))
  }
  const rows = c?.cases || []
  if (k === 'req') {
    add('需求背景', c?.background)
    add('需求目标', c?.goal)
    add('详细需求', c?.detail)
    for (const item of c?.sections || []) add(item.heading, item.paragraph)
    if (!c || rows.length)
      blocks.push(
        heading('验收标准'),
        table(['验收场景', '预期结果'], c ? rows.map((r) => [r.scene, r.expected]) : [['', '']]),
      )
    if (c?.notes) add('其他说明', c.notes)
  } else if (k === 'design') {
    add('业务设计', c?.business)
    add('技术设计', c?.technical)
    add('界面说明', c?.ui)
    add('实施任务', c?.tasks)
    add('测试建议', c?.verify)
  } else if (k === 'devDesign') {
    for (const name of ['开发目标与范围', '详细技术设计', '模块及代码结构设计', '数据库详细设计',
      '接口详细设计', '核心业务逻辑', '异常处理及安全设计']) add(name)
    blocks.push(heading('开发任务分解'), table(['任务', '涉及模块', '交付内容'], [['', '', '']]))
    blocks.push(heading('自测设计'), table(['自测场景', '操作步骤', '预期结果'], [['', '', '']]))
  } else {
    add('测试环境', c?.environment)
    if (!c || rows.length)
      blocks.push(
        heading('测试项'),
        c
          ? table(
              ['测试项', '预期结果', '实际结果'],
              rows.map((r) => [r.scene, r.expected, r.actual]),
            )
          : table(
              ['测试项', '操作步骤', '预期结果', '实际结果', '结论'],
              Array.from({ length: 3 }, () => Array(5).fill('')),
            ),
      )
    add('问题与备注', c?.issues)
  }
  return blocks.length ? blocks : [paragraph()]
}

// BlockNote assigns IDs and fills defaults. Compare authored content independently
// of generated IDs, JSONB key order, and the empty trailing line added for typing.
const defaults = {
  textColor: 'default',
  backgroundColor: 'default',
  textAlignment: 'left',
  isToggleable: false,
  checked: false,
  colspan: 1,
  rowspan: 1,
  headerCols: 0,
  headerRows: 0,
  language: 'text',
}
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const key of Object.keys(value).sort()) {
    const v = value[key]
    if (
      v == null ||
      key === 'id' ||
      v === defaults[key] ||
      (key === 'columnWidths' && v.every((n) => n == null))
    )
      continue
    const result = normalize(v)
    if (typeof result === 'object' && !Object.keys(result).length) continue
    out[key] = result
  }
  return out
}
const plain = (items) => items?.map((t) => t.text ?? plain(t.content)).join('') || ''
function groups(blocks) {
  const result = [],
    seen = new Map()
  for (const [i, node] of blocks.entries()) {
    if (
      i > 0 &&
      i === blocks.length - 1 &&
      node.type === 'paragraph' &&
      !node.content?.length &&
      !node.children?.length
    )
      continue
    if (node.type === 'heading' || !result.length) {
      const title = node.type === 'heading' ? plain(node.content) : ''
      const occurrence = (seen.get(title) || 0) + 1
      seen.set(title, occurrence)
      result.push({ key: JSON.stringify([title, occurrence]), blocks: [] })
    }
    result.at(-1).blocks.push(node)
  }
  return result
}
export function compareDocs(oldDoc, newDoc) {
  const before = groups(oldDoc),
    after = groups(newDoc)
  const old = new Map(before.map((group, i) => [group.key, { ...group, i }]))
  const current = new Set(after.map((g) => g.key))
  const pairs = []
  let previousIndex = -1,
    cursor = 0
  function deletedUntil(limit) {
    for (; cursor < limit; cursor++) {
      const group = before[cursor]
      if (!current.has(group.key)) pairs.push({ a: group.blocks, changed: true })
    }
  }
  for (const group of after) {
    const match = old.get(group.key)
    if (match) deletedUntil(match.i)
    const a = match?.blocks,
      b = group.blocks
    pairs.push({
      a,
      b,
      changed: !a || match.i < previousIndex || JSON.stringify(normalize(a)) !== JSON.stringify(normalize(b)),
    })
    if (match) previousIndex = match.i
  }
  deletedUntil(before.length)
  return pairs.map(({ a, b, changed }) => ({
    changed,
    type: 'rich',
    a,
    b,
  }))
}
