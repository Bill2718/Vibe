// V0.3 stored plain forms and ProseMirror trees. Project them in memory only.
const text = (text, styles = {}) => ({ type: 'text', text, styles })
const separator = () => text('\n')
function inline(nodes = []) {
  const out = []
  for (const node of nodes) {
    const styles = {}
    let href
    for (const mark of node.marks || []) {
      if (mark.type === 'link') href = mark.attrs.href
      else if (mark.type === 'highlight') styles.backgroundColor = 'yellow'
      else styles[mark.type] = true
    }
    const part = text(node.type === 'hardBreak' ? '\n' : node.text, styles)
    if (href) out.push({ type: 'link', href, content: [part] })
    else out.push(part)
  }
  return out
}
function lines(nodes = []) {
  return nodes.flatMap((n, i) => [
    ...(i ? [separator()] : []),
    ...(['paragraph', 'heading', 'codeBlock'].includes(n.type) ? inline(n.content) : lines(n.content)),
  ])
}
function legacyTable(rows) {
  let headerRows = 0
  for (const r of rows) {
    if (!r.content.every((c) => c.type === 'tableHeader')) break
    headerRows++
  }
  return {
    type: 'table',
    content: {
      type: 'tableContent',
      headerRows,
      rows: rows.map((r) => ({
        cells: r.content.map((c) => ({
          type: 'tableCell',
          props: { colspan: c.attrs?.colspan || 1, rowspan: c.attrs?.rowspan || 1 },
          content: lines(c.content),
        })),
      })),
    },
  }
}
function convert(node) {
  const { type, content, attrs } = node
  if (type === 'table') return [legacyTable(content)]
  if (type === 'horizontalRule') return [{ type: 'divider' }]
  if (type === 'blockquote') return [{ type: 'quote', content: lines(content) }]
  if (['orderedList', 'bulletList', 'taskList'].includes(type)) {
    return content.map((item, i) => ({
      type: { orderedList: 'numberedListItem', bulletList: 'bulletListItem', taskList: 'checkListItem' }[
        type
      ],
      props:
        type === 'taskList'
          ? { checked: !!item.attrs?.checked }
          : type === 'orderedList' && !i && attrs?.start > 1
            ? { start: attrs.start }
            : {},
      content: inline(item.content[0].content),
      children: item.content.slice(1).flatMap(convert),
    }))
  }
  const props =
    type === 'heading'
      ? { level: attrs.level }
      : type === 'codeBlock' && attrs?.language
        ? { language: attrs.language }
        : {}
  return [{ type, props, content: inline(content) }]
}
export function fromProseMirror(doc) {
  return doc.content.flatMap(convert)
}
