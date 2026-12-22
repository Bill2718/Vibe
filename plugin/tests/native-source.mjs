import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectSnapshot, collectEvidence } from '../source-reader.mjs'
import { designDraft } from '../design-session.mjs'

const cwd = mkdtempSync(join(tmpdir(), 'vibe-source-'))
const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim()
try {
  git('init', '-q')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'user.name', 'Fixture')
  mkdirSync(join(cwd, 'src'))
  mkdirSync(join(cwd, 'other'))
  const long = 'ordinary text '.repeat(800)
  const lines = [...Array.from({length:64},(_, i)=>'line ' + (i+1)), long,
    'safe hello', 'password = hidden ' + long, 'last']
  writeFileSync(join(cwd,'src','implementation.js'), lines.join('\n'))
  writeFileSync(join(cwd,'src','credential.js'), 'hidden')
  writeFileSync(join(cwd,'other','outside.js'), 'outside')
  git('add', '.')
  git('commit','-qm','baseline')
  const repo = {sha:git('rev-parse','HEAD'),branch:git('symbolic-ref','--short','HEAD')}
  const inspect = action=>inspectSnapshot(cwd, repo, action, ['src'])
  const first = await inspect({path:'src/implementation.js',from:1})
  assert.deepEqual(first.evidence[0].next,{from:61,offset:0})
  const state={evidence:[]}
  const stored=collectEvidence(state,first.evidence)
  assert.equal(collectEvidence(state,first.evidence)[0].reference,stored[0].id)
  assert.equal(collectEvidence(state,first.evidence,48000,true)[0].content,stored[0].content)
  const overlap=collectEvidence(state,(await inspect({path:'src/implementation.js',from:55})).evidence)
  // Read the long line on its own to check that the continuation is lossless.
  let next={from:65,offset:0}, text=''
  while(next?.from===65) {
    const {evidence:[page]}=await inspect({path:'src/implementation.js',...next})
    text+=page.content.split('\n')[0]
    next=page.next
  }
  assert.equal(text,long)
  const safe=await inspect({path:'src/implementation.js',from:67})
  assert.equal(safe.evidence[0].content,'[已隐藏]\nlast')
  assert.deepEqual((await inspect({path:'src/credential.js',from:1})).evidence,[])
  assert.deepEqual((await inspect({path:'other/outside.js',from:1})).evidence,[])
  assert.deepEqual((await inspect({path:'../outside.js',from:1})).evidence,[])
  writeFileSync(join(cwd,'src','implementation.js'),'uncommitted')
  assert.match((await inspect({path:'src/implementation.js',from:1})).evidence[0].content,/line 1/)
  git('add','.'); git('commit','-qm','different')
  await assert.rejects(inspect({path:'src/implementation.js',from:1}), /基线已变化/)
  const doc={type:'blocknote',version:1,blocks:[{type:'paragraph',content:[{type:'text',text:'任意完整方案',styles:{}}]}]}
  assert.deepEqual(designDraft({sid:1},{action:'edit',doc}),{doc})
  console.log('PASS authorized snapshot continuation, redaction, duplicate references, baseline and full design')
} finally { rmSync(cwd,{recursive:true,force:true}) }
