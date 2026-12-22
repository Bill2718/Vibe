import assert from 'node:assert/strict'
import { editBlocks, locations, replaceText } from '../document-edit.mjs'
import { fullDraft } from '../full-document.mjs'

const run=(text,styles={})=>({type:'text',text,styles})
const paragraph=(id,text)=>({id,type:'paragraph',content:[run(text)]})
const heading=(id,text,level=2)=>({id,type:'heading',props:{level},content:[run(text,{bold:true})]})
const original={type:'blocknote',version:1,blocks:[
  heading('h1','业务设计'),
  paragraph('p1','11'),
  {id:'h2',type:'heading',props:{level:2},content:[run('技术',{bold:true}),run('设计',{italic:true})]},
  {id:'p2',type:'paragraph',content:[run('旧 ',{bold:true}),run('内容',{italic:true}),run('，保留。')]},
  {id:'image',type:'image',props:{name:'架构图',url:'/vibe/api/systems/1/files/1'}},
  heading('sub','子节',3),
  paragraph('subbody','旧子节'),
  heading('h3','界面说明'),
  {id:'nest',type:'paragraph',content:[run('保留')],children:[paragraph('inner','重复')]},
  {id:'table',type:'table',content:{type:'tableContent',rows:[{cells:[{type:'tableCell',props:{},content:[run('重复')]}]}]}},
]}
const snapshot=structuredClone(original)
const changed=editBlocks(original,[{op:'replaceText',from:'11\n技术设计',to:'111\n技术设计'}])
assert.equal(changed.blocks[1].content[0].text,'111')
assert.deepEqual(changed.blocks[2],original.blocks[2])
assert.deepEqual(changed.blocks.slice(3),original.blocks.slice(3))
assert.deepEqual(original,snapshot)
const styled=editBlocks(original,[{op:'replaceText',path:[4],from:'旧 内容',to:'旧 新内容'}])
assert.equal(styled.blocks[3].content.map(r=>r.text).join(''),'旧 新内容，保留。')
assert.deepEqual(styled.blocks[3].content.map(r=>r.styles),original.blocks[3].content.map(r=>r.styles))
assert.deepEqual(styled.blocks[3].content.at(-1),original.blocks[3].content.at(-1))
assert.throws(()=>editBlocks(original,[{op:'replaceText',from:'重复',to:'更改'}]),/出现多次/)
assert.throws(()=>editBlocks(original,[{op:'replaceText',from:'不存在',to:'更改'}]),/未找到原文/)
const nested=editBlocks(original,[{op:'replaceText',path:[9,1],from:'重复',to:'修改子块'}])
assert.equal(nested.blocks[8].children[0].content[0].text,'修改子块')
assert.deepEqual(nested.blocks[9],original.blocks[9])
assert.deepEqual(locations(original).find(row=>row.text==='重复'),{path:[9,1],type:'paragraph',text:'重复'})
assert.throws(()=>editBlocks(original,[{op:'replaceText',from:'11\n技术设计',to:'新标题'}]),/跨块替换/)
const section=editBlocks(original,[{op:'replaceSection',path:[3],blocks:[paragraph('replacement','新章节正文')]}])
assert.deepEqual(section.blocks.map(b=>b.id),['h1','p1','h2','replacement','h3','nest','table'])
assert.deepEqual(section.blocks[2],original.blocks[2])
assert.deepEqual(section.blocks.slice(4),original.blocks.slice(7))
assert.deepEqual(fullDraft({sid:1,design:true},{action:'edit',doc:section}),{doc:section})
const block=editBlocks(original,[{op:'replaceBlock',path:[9,1],blocks:[paragraph('new','新子块')]}])
assert.equal(block.blocks[8].children[0].id,'new')
assert.deepEqual(block.blocks[9],original.blocks[9])
const direct=structuredClone(original.blocks)
replaceText(direct,'11\n技术设计','111\n技术设计')
assert.equal(direct[1].content[0].text,'111')
assert.deepEqual(direct[2],original.blocks[2])
assert.deepEqual(original,snapshot)
assert.throws(()=>editBlocks(original,[{op:'replaceText',path:[100],from:'a',to:'b'}]),/块路径不存在/)
assert.throws(()=>editBlocks(original,[{op:'replaceSection',path:[2],blocks:[]}]),/必须定位标题块/)
console.log('PASS unique cross-style and cross-block replacement, location index, section replacement, original structure preservation')
