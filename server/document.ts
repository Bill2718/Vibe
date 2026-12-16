import { parseBlockNote, type AttachmentRef } from './blocknote.ts'
import { schema, safeUrl } from './legacy-schema.ts'
import { check, Problem } from './core.ts'
import { TableMap } from '@tiptap/pm/tables'

// Restrict structure and attribute types before constructing ProseMirror nodes.
// Never store caller-supplied HTML or pass arbitrary attributes to a renderer.
export function parseDocument(input: unknown, files: AttachmentRef[] = []) {
  if ((input as { type?: string })?.type === 'blocknote') return parseBlockNote(input, files)
  let remaining = 12000
  function guard(value: unknown, depth: number) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 24 || --remaining < 0)
      throw Error()
    const { type, attrs, marks, content, text } = value as Record<string, unknown>
    if (typeof type !== 'string' || (text !== undefined && typeof text !== 'string')) throw Error()
    if (attrs !== undefined) {
      if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) throw Error()
      for (const [key, v] of Object.entries(attrs)) {
        if (v == null) continue
        switch (key) {
          case 'href':
            if (!safeUrl(v)) throw Error()
            break
          case 'level':
            if (v !== 2 && v !== 3) throw Error()
            break
          case 'start':
            if (!Number.isSafeInteger(v) || Math.abs(Number(v)) > 1e8) throw Error()
            break
          case 'rowspan':
          case 'colspan':
            if (!Number.isInteger(v) || Number(v) < 1 || Number(v) > 64) throw Error()
            break
          case 'checked':
            if (typeof v !== 'boolean') throw Error()
            break
          case 'colwidth':
            if (
              !Array.isArray(v) ||
              v.length > 64 ||
              !v.every((w) => Number.isInteger(w) && w >= 0 && w <= 4096)
            )
              throw Error()
            break
          case 'language':
          case 'type':
          case 'align':
            if (typeof v !== 'string' || v.length > 80) throw Error()
            break
          default:
            throw Error()
        }
      }
    }
    for (const list of [marks, content])
      if (list !== undefined) {
        if (!Array.isArray(list)) throw Error()
        for (const child of list) guard(child, depth + 1)
      }
  }
  try {
    guard(input, 0)
    const doc = schema.nodeFromJSON(input)
    if (doc.type !== schema.topNodeType) throw Error()
    doc.check()
    let meaningful = false
    doc.descendants((node) => {
      if (node.type.name === 'table') {
        if (
          node.childCount > 500 ||
          node.content.content.some((r) => r.childCount > 40) ||
          TableMap.get(node).problems
        )
          throw Error()
      }
      if (node.type.name === 'heading' || node.type.name === 'tableHeader') return false
      if (node.isText && node.text?.trim()) meaningful = true
    })
    check(meaningful, '请填写文档正文或表格内容后再提交。', 400)
    return doc.toJSON()
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, '文档格式无效，请检查链接、列表或表格内容。')
  }
}
