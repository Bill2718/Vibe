// Business fields stay outside the model-provided document.
export const docField = {
  type: 'object', required: ['type', 'version', 'blocks'], additionalProperties: false,
  description: '按用户要求提供完整新版 BlockNote 文档，保留所需的全部内容，允许重排、改写或删除。不得截断或省略未改部分。',
  properties: {
    type: {type:'string',enum:['blocknote']}, version: {type:'integer',enum:[1]},
    blocks: {type:'array',minItems:1,items:{type:'object',additionalProperties:true}},
  },
}

export const fullInstruction = '修改可选 edits 按 locations 路径局部或整节调整（同传 revision），也可传完整 doc。每次只选一种。定位失败时看返回的结构，改用明确路径或整稿，勿反复试换行。无变化时说明现状。未完成的修改不能提交。以最新整稿为基础自由组织内容、表格、样式及已授权附件。只在完整成稿后提交预览。出现版本冲突立即停止，保留草稿，由用户决定后续处理。'

// BlockNote input may omit empty style maps. The storage contract requires
// them, including on inline links and table cells. Never mutate the caller.
export function normalizeDocument(input) {
  const doc = structuredClone(input)
  function inline(parts) {
    if (typeof parts === 'string') return parts ? [{type:'text',text:parts,styles:{}}] : []
    if (!Array.isArray(parts)) return parts
    return parts.map(part => {
      if (typeof part === 'string') return {type:'text',text:part,styles:{}}
      if (part?.type === 'text') part.styles ??= {}
      if (part?.type === 'link') part.content = inline(part.content)
      return part
    })
  }
  function visit(blocks) {
    if (!Array.isArray(blocks)) return
    for (const b of blocks) {
      if (!b) continue
      if (b.type === 'table' && Array.isArray(b.content?.rows)) {
        for (const row of b.content.rows) if (Array.isArray(row?.cells))
          row.cells = row.cells.map(cell => {
            if (Array.isArray(cell) || typeof cell === 'string')
              return {type:'tableCell',props:{},content:inline(cell)}
            if (cell?.type === 'tableCell') {
              cell.props ??= {}
              cell.content = inline(cell.content)
            }
            return cell
          })
      } else if (b.content !== undefined) b.content = inline(b.content)
      if (b.children) visit(b.children)
    }
  }
  visit(doc?.blocks)
  return doc
}

export function fullDraft(t, args) {
  const doc = args.doc
  if (!['edit','draft'].includes(args.action) || doc?.type !== 'blocknote' || doc.version !== 1 ||
      !Array.isArray(doc.blocks) || !doc.blocks.length ||
      ['edits','changes','cases','business','technical','ui','tasks','verify','background','goal','detail'].some(k => args[k] !== undefined))
    throw Error('请单独传入完整 doc，不要混用分段或替换参数')
  const title = args.title ?? t.content?.title
  if (!t.design && (typeof title !== 'string' || !title.trim())) throw Error('请填写需求标题')
  const ids = new Set()
  function validate(blocks, depth) {
    if (!Array.isArray(blocks) || depth > 24) throw Error('文档层级无效')
    for (const block of blocks) {
      if (!block?.type || (block.id && ids.has(block.id))) throw Error('文档块无效或编号重复')
      if (block.id) ids.add(block.id)
      if (block.children) validate(block.children, depth+1)
      if (attachment(block) && !block.props?.url?.startsWith('/vibe/api/systems/'+t.sid+'/files/'))
        throw Error('请使用本系统已授权的图片或附件')
      if (block.type === 'table' && (!block.content?.rows?.length || !block.content.rows.every(r => Array.isArray(r.cells) && r.cells.length)))
        throw Error('表格不完整')
    }
  }
  validate(doc.blocks,0)
  return { ...(t.design ? {} : {title:title.trim()}), doc: normalizeDocument(doc) }
}

const attachment = block => ['image','file'].includes(block.type)
const inline = parts => (parts ?? []).map(part => typeof part === 'string' ? part :
  part.type === 'link' ? inline(part.content) + ' (' + part.href + ')' : part.text ?? '').join('')

export function previewDocument(content) {
  const lines = content.title ? [content.title] : []
  function visit(blocks) {
    for (const block of blocks) {
      if (block.type === 'table') {
        for (const row of block.content.rows) lines.push(row.cells.map(cell => inline(cell.content ?? cell)).join(' ｜ '))
      } else if (attachment(block)) {
        lines.push([block.type === 'image' ? '图片' : '附件',block.props.name,block.props.caption,block.props.url].filter(Boolean).join(' '))
      } else lines.push(inline(block.content))
      if (block.children?.length) visit(block.children)
    }
  }
  visit(content.doc.blocks)
  return lines.join('\n')
}

export function revisionSummary(before, after) {
  if (!before?.doc || !after?.doc) return ''
  function collect(content) {
    const files = new Map()
    function walk(blocks) {
      for (const b of blocks) {
        if (attachment(b)) files.set(b.props.url,b.props.name || b.props.url)
        if (b.children) walk(b.children)
      }
    }
    walk(content.doc.blocks)
    return files
  }
  const old = collect(before), next = collect(after)
  const changes = []
  for (const [url,name] of old) if (!next.has(url)) changes.push('移除附件 '+name)
  for (const [url,name] of next) if (!old.has(url)) changes.push('新增附件 '+name)
  if (before.title !== after.title) changes.push('标题已修改')
  const counts = new Map()
  for (const block of before.doc.blocks) {
    const key = JSON.stringify(block)
    counts.set(key,(counts.get(key) ?? 0)+1)
  }
  let common = 0
  for (const block of after.doc.blocks) {
    const key = JSON.stringify(block)
    if (counts.get(key)) { common++; counts.set(key,counts.get(key)-1) }
  }
  const added = after.doc.blocks.length-common, removed = before.doc.blocks.length-common
  if (added || removed) changes.push('顶层内容块新增或改写 '+added+'，移除或替换 '+removed)
  return changes.join('，')
}

// Optional transport for long tool outputs. Intermediate blocks never become a preview.
export const partField = {
  type:'object', additionalProperties:false, required:['index','total','blocks'],
  description:'仅在长文无法一次输出时使用。按顶层块顺序分批传 doc，每批标明序号 index（从 1 起）、总批数 total、整稿总块数 blocks。标题、评审、用例等其他字段只在最后一批传入。',
  properties:{index:{type:'integer',minimum:1},total:{type:'integer',minimum:2},blocks:{type:'integer',minimum:2}},
}

export function assembleDraft(task, args, turn) {
  const previous = task.multipart
  task.multipart = undefined
  if (args.part === undefined) return {args}
  const {index,total,blocks} = args.part ?? {}
  const {doc,action} = args
  if (![index,total,blocks].every(Number.isSafeInteger) || index < 1 || index > total || total < 2 ||
      total > blocks || blocks > 12000 || doc?.type !== 'blocknote' || doc.version !== 1 ||
      !Array.isArray(doc.blocks) || !doc.blocks.length) throw Error('分批信息无效，请从第一批重新发送')
  const batch = index === 1 ? {turn,action,total,blocks,base:task.base,next:1,parts:[],bytes:0} : previous
  if (!batch || batch.turn !== turn || batch.base !== task.base || batch.action !== action ||
      batch.total !== total || batch.blocks !== blocks || index !== batch.next)
    throw Error('分批顺序或依据已变化，请从第一批重新发送')
  batch.bytes += Buffer.byteLength(JSON.stringify(doc.blocks))
  batch.parts.push(...structuredClone(doc.blocks))
  if (batch.bytes >= 510*1024 || batch.parts.length + total-index > blocks)
    throw Error('分批内容过长或块数不符，未生成预览')
  if (index < total) {
    task.multipart = batch
    return {pending:true,next:++batch.next,received:batch.parts.length,status:'尚未成稿，继续传下一批'}
  }
  if (batch.parts.length !== blocks) throw Error('分批缺少正文，未生成预览')
  return {args:{...args,doc:{...doc,blocks:batch.parts}}}
}
