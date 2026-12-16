import { z } from 'zod'
import { check, Problem } from './core.ts'
import { safeUrl } from './legacy-schema.ts'

const color = z.enum([
  'default',
  'gray',
  'brown',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
])
const alignment = z.enum(['left', 'center', 'right', 'justify'])
const styles = z
  .strictObject({
    bold: z.boolean(),
    italic: z.boolean(),
    underline: z.boolean(),
    strike: z.boolean(),
    code: z.boolean(),
    textColor: color,
    backgroundColor: color,
  })
  .partial()
const text = z.strictObject({ type: z.literal('text'), text: z.string(), styles })
const inline = z.array(
  z.discriminatedUnion('type', [
    text,
    z.strictObject({ type: z.literal('link'), href: z.string().refine(safeUrl), content: z.array(text) }),
  ]),
)
const cell = z.strictObject({
  type: z.literal('tableCell'),
  content: inline,
  props: z
    .strictObject({
      rowspan: z.int().min(1).max(500),
      colspan: z.int().min(1).max(40),
      textColor: color,
      backgroundColor: color,
      textAlignment: alignment,
    })
    .partial(),
})
const table = z.strictObject({
  type: z.literal('tableContent'),
  columnWidths: z.array(z.number().min(0).max(4096).nullish()).max(40).optional(),
  headerRows: z.int().nonnegative().optional(),
  headerCols: z.int().nonnegative().optional(),
  rows: z
    .array(z.strictObject({ cells: z.array(cell).max(40) }))
    .min(1)
    .max(500),
})
export type AttachmentRef = { sid: number; id: string; type: 'image' | 'file' }
const fileBlock = z.strictObject({
  type: z.enum(['image', 'file']),
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .optional(),
  props: z.strictObject({
    name: z.string().max(255),
    url: z.string(),
    caption: z.string().max(4000).optional(),
    backgroundColor: color.optional(),
    textAlignment: alignment.optional(),
    previewWidth: z.number().positive().max(65536).optional(),
  }),
  children: z.array(z.unknown()).optional(),
})
const block = z.strictObject({
  type: z.enum([
    'paragraph',
    'heading',
    'bulletListItem',
    'numberedListItem',
    'checkListItem',
    'toggleListItem',
    'quote',
    'codeBlock',
    'divider',
    'table',
  ]),
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .optional(),
  props: z
    .strictObject({
      level: z.int().min(1).max(6),
      checked: z.boolean(),
      start: z.int(),
      language: z.string().max(80),
      isToggleable: z.boolean(),
      textColor: color,
      backgroundColor: color,
      textAlignment: alignment,
    })
    .partial()
    .optional(),
  content: z.unknown().optional(),
  children: z.array(z.unknown()).optional(),
})
const envelope = z.strictObject({
  type: z.literal('blocknote'),
  version: z.literal(1),
  blocks: z.array(z.unknown()).min(1),
})
const hasText = (content: z.infer<typeof inline>) =>
  content.some((part) => (part.type === 'text' ? part.text.trim() : part.content.some((t) => t.text.trim())))

// Track covered positions so a merged cell cannot leave a gap or overlap another cell.
function checkTable({ rows, columnWidths, headerRows = 0, headerCols = 0 }: z.infer<typeof table>) {
  const width = rows[0].cells.reduce((n, c) => n + (c.props.colspan ?? 1), 0)
  if (
    !width ||
    width > 40 ||
    headerRows > rows.length ||
    headerCols > width ||
    (columnWidths && columnWidths.length !== width)
  )
    throw Error()
  const covered = Array(width).fill(0)
  let body = false
  for (const [i, row] of rows.entries()) {
    let col = 0
    for (const c of row.cells) {
      while (covered[col] > i) col++
      const right = col + (c.props.colspan ?? 1),
        bottom = i + (c.props.rowspan ?? 1)
      if (right > width || bottom > rows.length) throw Error()
      if (i >= headerRows && col >= headerCols && hasText(c.content)) body = true
      for (; col < right; col++) {
        if (covered[col] > i) throw Error()
        covered[col] = bottom
      }
    }
    if (covered.some((until) => until <= i)) throw Error()
  }
  return body
}

export function parseBlockNote(input: unknown, files: AttachmentRef[] = []) {
  try {
    const doc = envelope.parse(input)
    const ids = new Set<string>()
    let meaningful = false,
      remaining = 12000
    function visit(nodes: unknown[], depth: number) {
      if (depth > 24 || (remaining -= nodes.length) < 0) throw Error()
      for (const node of nodes) {
        const type = (node as { type?: string })?.type
        const b = type === 'image' || type === 'file' ? fileBlock.parse(node) : block.parse(node)
        if (b.id) {
          if (ids.has(b.id)) throw Error()
          ids.add(b.id)
        }
        if (b.type === 'image' || b.type === 'file') {
          const match = /^\/vibe\/api\/systems\/([1-9]\d*)\/files\/([a-f0-9-]{36})$/.exec(b.props.url)
          check(match, '请上传图片或附件，或删除空文件块', 400)
          files.push({ sid: Number(match[1]), id: z.uuid().parse(match[2]), type: b.type })
          meaningful = true
        } else if (b.type === 'table') {
          if (checkTable(table.parse(b.content))) meaningful = true
        } else if (b.type === 'divider') {
          if (b.content !== undefined) throw Error()
        } else {
          const content = inline.parse('content' in b ? b.content : undefined)
          if (b.type !== 'heading' && hasText(content)) meaningful = true
        }
        if (b.children?.length) visit(b.children, depth + 1)
      }
    }
    visit(doc.blocks, 0)
    check(meaningful, '请填写文档正文、表格内容或上传图片与附件后再提交。', 400)
    return doc
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, '文档格式无效，请检查链接、列表或表格内容。')
  }
}
