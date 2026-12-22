// Locations are one-based sibling paths in the current document. Apply changes in
// order, so subsequent paths refer to the document after preceding changes.
const pathField = {
  type:'array', minItems:1, items:{type:'integer', minimum:1},
  description:'context 的 location.path，一基路径，例如 [3,2] 表示第 3 块的第 2 个子块',
}
const blocksField = {type:'array',items:{type:'object',additionalProperties:true}}
export const editsField = {
  type:'array', minItems:1,
  description:'按顺序执行局部修改。replaceText 定位唯一原文（可用 path 缩小范围），replaceBlock 替换指定块，replaceSection 保留指定标题并替换正文。其他块原样保留。每次结构调整后的路径以调整后文档为准。',
  items:{
    type:'object', additionalProperties:false, required:['op'],
    properties:{
      op:{type:'string',enum:['replaceText','replaceBlock','replaceSection']},
      path:pathField,
      row:{type:'integer',minimum:1,description:'表格行序号，从 1 开始，包含表头'},
      column:{type:'integer',minimum:1,description:'表格列序号，从 1 开始'},
      from:{type:'string'},
      to:{type:'string'},
      blocks:blocksField,
    },
  },
}
const check = (ok, message) => { if (!ok) throw Error(message) }

function inlineRuns(content) {
  if (!Array.isArray(content)) return null
  const result = []
  function walk(items) {
    for (const item of items) {
      if (item?.type === 'text' && typeof item.text === 'string') result.push(item)
      else if (item?.type === 'link' && Array.isArray(item.content)) { if (!walk(item.content)) return false }
      else return false
    }
    return true
  }
  return walk(content) ? result : null
}
const runText = runs => runs.map(run=>run.text).join('')
const tableCells = block => (block.content?.rows ?? []).flatMap(row =>
  (row.cells ?? []).map(cell => inlineRuns(cell.content ?? cell)).filter(Boolean))

function textGroups(blocks) {
  const groups = []
  function visit(siblings) {
    let adjacent = []
    function flush() {
      if (adjacent.length) groups.push(adjacent)
      adjacent = []
    }
    for (const block of siblings) {
      const runs = inlineRuns(block.content)
      if (runs?.length) adjacent.push(runs)
      else flush()
      if (block.type === 'table') {
        for (const cell of tableCells(block)) groups.push([cell])
      }
      if (block.children?.length) {
        flush()
        visit(block.children)
      }
    }
    flush()
  }
  visit(blocks)
  return groups
}

// Preserve unchanged text runs and their styles. Insertions inherit the style
// of the run containing the edit, and untouched prefixes/suffixes stay put.
function patchRuns(runs, start, end, previous, replacement) {
  let prefix = 0, suffix = 0
  while (prefix < previous.length && prefix < replacement.length &&
    previous[prefix] === replacement[prefix]) prefix++
  while (suffix < previous.length-prefix && suffix < replacement.length-prefix &&
    previous[previous.length-1-suffix] === replacement[replacement.length-1-suffix]) suffix++
  start += prefix
  end -= suffix
  const value = replacement.slice(prefix, replacement.length-suffix)
  if (start === end && !value) return
  let position = 0, inserted = false
  for (const run of runs) {
    const length = run.text.length
    const last = position + length
    if ((start === end ? last >= start : last > start) && position <= end) {
      const a = Math.max(0,start-position), b = Math.min(length,end-position)
      if (!inserted) {
        run.text = run.text.slice(0,a) + value + run.text.slice(b)
        inserted = true
      } else if (b > a) run.text = run.text.slice(0,a) + run.text.slice(b)
    }
    position = last
  }
}

export function replaceText(blocks, from, to) {
  check(Array.isArray(blocks) && typeof from==='string' && from.length &&
    typeof to==='string', '请提供非空原文 from 和新文字 to')
  const matches = []
  for (const group of textGroups(blocks)) {
    const text = group.map(runText).join('\n')
    for (let start=text.indexOf(from); start>=0; start=text.indexOf(from,start+1)) {
      matches.push({group,start})
      if (matches.length>1) throw Error('原文出现多次，请用 path 缩小范围或提供更长的唯一原文')
    }
  }
  check(matches.length===1, '未找到原文，请重新读取 context 并核对文字，或使用 location.path 替换指定块')
  const {group,start}=matches[0]
  const end=start+from.length
  const pieces=[]
  let position=0
  for (const runs of group) {
    const text=runText(runs), last=position+text.length
    if (last>=start && position<=end) {
      const a=Math.max(0,start-position), b=Math.min(text.length,end-position)
      pieces.push({runs,a,b,previous:text.slice(a,b)})
    }
    position=last+1
  }
  if (pieces.length===1) {
    const {runs,a,b,previous}=pieces[0]
    patchRuns(runs,a,b,previous,to)
    return
  }
  // The newline between blocks is part of the searchable text. Keep existing
  // block boundaries intact and only change their content. Structural edits use
  // replaceBlock or replaceSection.
  const previousLines=from.split('\n'), nextLines=to.split('\n')
  check(previousLines.length===nextLines.length,
    '跨块替换需保留原有换行数量。若需要调整段落结构，请按 path 使用 replaceBlock 或 replaceSection')
  let index=0
  for (const {runs,a,b,previous} of pieces) {
    const count=previous.split('\n').length
    patchRuns(runs,a,b,previous,nextLines.slice(index,index+count).join('\n'))
    index+=count
  }
}

export function locations(doc) {
  const result=[]
  function visit(blocks,parent=[]) {
    for(const [index,block] of blocks.entries()) {
      const path=[...parent,index+1]
      const text=block.type==='table' ? tableCells(block).map(runText).join(' ｜ ')
        : runText(inlineRuns(block.content) ?? []) || block.props?.name || block.props?.caption || ''
      result.push({path,type:block.type,text:text.slice(0,160)})
      if (block.children?.length) visit(block.children,path)
    }
  }
  if (Array.isArray(doc?.blocks)) visit(doc.blocks)
  return result
}

function locate(blocks,path) {
  check(Array.isArray(path) && path.length &&
    path.every(n=>Number.isSafeInteger(n)&&n>0), '请使用 context 返回的一基 location.path')
  let siblings=blocks,block,index
  for (const [depth,n] of path.entries()) {
    index=n-1
    block=siblings?.[index]
    check(block, '块路径不存在，请重新读取 context，核对调整后的位置')
    if (depth<path.length-1) siblings=block.children
  }
  return {siblings,index,block}
}
function validBlocks(blocks) {
  check(Array.isArray(blocks) && blocks.every(block=>block && typeof block==='object' &&
    typeof block.type==='string' && (!block.children || Array.isArray(block.children))),
  '请在 blocks 中提供完整 BlockNote 块')
}
export function editBlocks(doc,edits) {
  check(doc?.type==='blocknote' && doc.version===1 && Array.isArray(doc.blocks) &&
    Array.isArray(edits) && edits.length, '请基于当前完整文档提供局部 edits')
  const copy=structuredClone(doc)
  for(const edit of edits) {
    check(edit && ['replaceText','replaceBlock','replaceSection'].includes(edit.op), '未知局部编辑操作')
    const {op,path,from,to,blocks}=edit
    if (op==='replaceText') {
      check(blocks===undefined,'文字替换不能混用 blocks')
      const target=path===undefined ? copy.blocks : [locate(copy.blocks,path).block]
      if (edit.row!==undefined || edit.column!==undefined) {
        const {row,column}=edit
        check(path && target[0].type==='table' && [row,column].every(n=>Number.isSafeInteger(n)&&n>0),'请指定表格路径及行列序号')
        const cell=target[0].content.rows[row-1]?.cells?.[column-1]
        check(cell,'表格坐标不存在，请核对当前表格')
        replaceText([{type:'paragraph',content:cell.content ?? cell}],from,to)
      } else replaceText(target,from,to)
      continue
    }
    check(edit.row===undefined && edit.column===undefined && from===undefined && to===undefined,'块或章节替换不能混用 from/to')
    validBlocks(blocks)
    const {siblings,index,block}=locate(copy.blocks,path)
    if(op==='replaceBlock') {
      siblings.splice(index,1,...structuredClone(blocks))
      continue
    }
    check(block.type==='heading','replaceSection 必须定位标题块')
    if (block.children?.length) {
      block.children=structuredClone(blocks)
      continue
    }
    const level=block.props?.level ?? 1
    let end=index+1
    while (end<siblings.length && !(siblings[end].type==='heading' &&
      (siblings[end].props?.level ?? 1)<=level)) end++
    siblings.splice(index+1,end-index-1,...structuredClone(blocks))
  }
  check(copy.blocks.length,'文档没有剩余内容，请至少保留一个块')
  return copy
}
