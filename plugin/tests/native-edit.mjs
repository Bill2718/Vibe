import assert from 'node:assert/strict'
import {designDraft} from '../design-session.mjs'
import {makeDraft} from '../session.mjs'
const content=designDraft({},{action:'draft',business:'11',technical:'技术原文',ui:'页面',tasks:'实施',verify:'验证'})
const changes=[{from:'11\n技术设计',to:'111\n技术设计'}]
const result=designDraft({content},{action:'edit',changes}, blocks=>blocks.flatMap(b=>b.content))
assert.equal(result.doc.blocks[1].content[0].text,'111')
assert.deepEqual(result.doc.blocks.slice(2),content.doc.blocks.slice(2))
assert.equal(content.doc.blocks[1].content[0].text,'11')
const req=makeDraft(null,{action:'draft',title:'工单',background:'背景说明',goal:'控制',detail:'规范',cases:[{scene:'缺货',expected:'提示'},{scene:'延期',expected:'提示'}]})
const patched=makeDraft(req,{action:'edit',changes:[{row:2,column:'expected',from:'提示',to:'通知'}]})
assert.equal(JSON.stringify(patched).match(/通知/g).length,1)
assert.equal(JSON.stringify(patched).match(/提示/g).length,1)
assert.throws(()=>makeDraft(req,{action:'edit',changes:[{from:'提示',to:'通知'}]}))
console.log('PASS screenshot cross-heading edit, scoped duplicate cell and original intact')
const {editBlocks}=await import('../document-edit.mjs')
const tableEdit=editBlocks(req.doc,[{op:'replaceText',path:[req.doc.blocks.length],row:3,column:2,from:'提示',to:'通知'}])
assert.deepEqual(tableEdit,patched.doc)
const {fullDraft}=await import('../full-document.mjs')
const input={type:'blocknote',version:1,blocks:[
 {type:'paragraph',content:[{type:'text',text:'11'}]},
 {type:'heading',props:{level:2},content:[{type:'text',text:'技术设计'}]},
 {type:'paragraph',content:[{type:'link',href:'https://example.com',content:[{type:'text',text:'链接'}]}]},
]}
const normalized=fullDraft({design:true},{action:'edit',doc:input}).doc
assert.deepEqual(normalized.blocks[0].content[0].styles,{})
assert.deepEqual(normalized.blocks[1].content[0].styles,{})
assert.deepEqual(normalized.blocks[2].content[0].content[0].styles,{})
assert.equal(input.blocks[0].content[0].styles,undefined)
