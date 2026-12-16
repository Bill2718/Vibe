import assert from 'node:assert/strict'
import { BlockNoteEditor } from '@blocknote/core'
import { parseDocument } from '../server/document.ts'
import { template, compareDocs } from '../editor/templates.js'

const documentOf = (blocks) => ({ type: 'blocknote', version: 1, blocks })
const roundTrip = (blocks) => {
  const editor = BlockNoteEditor.create({
    initialContent: blocks,
    tables: { headers: true, splitCells: true, cellBackgroundColor: true, cellTextColor: true },
  })
  return JSON.parse(JSON.stringify(documentOf(editor.document)))
}
for (const kind of ['req', 'design', 'devDesign', 'test'])
  assert.throws(() => parseDocument(roundTrip(template(kind))), /正文/)
const legacyReq = {
  background: '背景',
  goal: '目标',
  detail: '多行\n说明',
  sections: [{ heading: '说明', paragraph: '用途' }],
  cases: [{ scene: '场景', expected: '预期' }],
  notes: '备注',
}
for (const [kind, legacy, expected] of [
  ['req', legacyReq, ['背景', '目标', '多行\n说明', '用途', '场景', '预期', '备注']],
  [
    'design',
    { business: '业务', technical: '实现', ui: '界面', tasks: '任务', verify: '回归' },
    ['业务', '实现', '界面', '任务', '回归'],
  ],
  [
    'test',
    { environment: '预发', cases: [{ scene: '库存', expected: '下限', actual: '告警' }], issues: '问题说明' },
    ['预发', '库存', '下限', '告警', '问题说明'],
  ],
]) {
  const original = template(kind, legacy)
  const doc = parseDocument(roundTrip(original))
  const text = JSON.stringify(doc)
  for (const field of expected) assert.ok(text.includes(JSON.stringify(field).slice(1, -1)))
  assert.ok(compareDocs(original, doc.blocks).every((pair) => !pair.changed))
  assert.deepEqual(template(kind, { doc }), doc.blocks)
}
const old = template('req', legacyReq)
const next = structuredClone(old)
next.splice(2, 0, {
  type: 'heading',
  props: { level: 3 },
  content: [{ type: 'text', text: '新增章节', styles: {} }],
})
assert.equal(compareDocs(old, next).filter((p) => p.changed).length, 1)
assert.equal(compareDocs(next, old).filter((p) => p.changed).length, 1)

const text = (text, marks = []) => ({ type: 'text', text, marks })
const para = (...content) => ({ type: 'paragraph', content })
const pm = (...content) => ({ type: 'doc', content })
const linked = (url) => pm(para(text('说明', [{ type: 'link', attrs: { href: url } }])))
const pmDoc = parseDocument(
  pm(
    { type: 'heading', attrs: { level: 2 }, content: [text('历史方案')] },
    para(
      text('重点', [{ type: 'bold' }, { type: 'highlight' }]),
      ...linked('https://example.org/notes').content[0].content,
    ),
    {
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: true }, content: [para(text('已核对'))] }],
    },
    {
      type: 'table',
      content: ['tableHeader', 'tableCell'].map((type) => ({
        type: 'tableRow',
        content: [{ type, content: [para(text(type === 'tableHeader' ? '测试项' : '查看详情'))] }],
      })),
    },
    { type: 'blockquote', content: [para(text('引用'))] },
    { type: 'horizontalRule' },
    { type: 'codeBlock', content: [text('demo()')] },
  ),
)
const migrated = template('design', { doc: pmDoc })
const written = parseDocument(roundTrip(migrated))
assert.deepEqual(
  written.blocks.map((b) => b.type),
  ['heading', 'paragraph', 'checkListItem', 'table', 'quote', 'divider', 'codeBlock'],
)
assert.equal(written.blocks[1].content[0].styles.bold, true)
assert.equal(written.blocks[1].content[0].styles.backgroundColor, 'yellow')
assert.equal(written.blocks[1].content[1].href, 'https://example.org/notes')
assert.equal(written.blocks[2].props.checked, true)
assert.equal(written.blocks[3].content.rows[1].cells[0].content[0].text, '查看详情')
assert.ok(compareDocs(migrated, written.blocks).every((p) => !p.changed))
assert.throws(() => parseDocument(linked('javascript:alert(1)')), /格式/)
const bad = structuredClone(written)
bad.blocks[1].content[1].href = 'javascript:alert(1)'
assert.throws(() => parseDocument(bad), /格式/)
assert.throws(() => parseDocument(pm({ type: 'unknown' })), /格式/)
assert.throws(() => parseDocument(documentOf([{ type: 'unknown' }])), /格式/)
const broken = roundTrip(template('test'))
broken.blocks[3].content.rows[1].cells.pop()
assert.throws(() => parseDocument(broken), /格式/)
const richTable = roundTrip(template('test'))
const cells = richTable.blocks[3].content.rows[1].cells
cells[0].props.colspan = 2
cells[0].props.backgroundColor = 'green'
cells[0].content = [{ type: 'text', text: '检查', styles: {} }]
cells.pop()
assert.doesNotThrow(() => parseDocument(richTable))
assert.doesNotThrow(() => parseDocument(roundTrip(parseDocument(richTable).blocks)))
console.log(
  'PASS BlockNote round-trip, empty templates, legacy forms and ProseMirror, revision comparison, links, merged and malformed tables',
)
const mediaUrl = '/vibe/api/systems/4/files/861f9519-b497-4b31-8c0b-1fc5ed41d7c6'
const media = [
  { type: 'image', props: { name: '示例.png', url: mediaUrl, caption: '截图', previewWidth: 640 } },
  { type: 'file', props: { name: '附件.csv', url: mediaUrl } },
]
const refs = []
assert.deepEqual(
  parseDocument(roundTrip(media), refs)
    .blocks.slice(0, 2)
    .map((b) => b.type),
  ['image', 'file'],
)
assert.deepEqual(
  refs.map((r) => [r.sid, r.type]),
  [
    [4, 'image'],
    [4, 'file'],
  ],
)
for (const url of [
  '',
  'https://example.org/img.png',
  'data:image/png;base64,AAA',
  '/vibe/api/me',
  mediaUrl + '/other',
]) {
  assert.throws(
    () => parseDocument(documentOf([{ type: 'image', props: { name: '截图', url } }])),
    /上传|格式/,
  )
}
console.log('PASS native image/file blocks and rejection of external or invalid sources')
