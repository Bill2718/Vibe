import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildGraph, runGraphCommand } from '../plugin/graph-build.mjs'
import { buildDeadline, trackBuild } from '../plugin/graph-progress.mjs'
import { checkpoint } from '../plugin/graph-batches.mjs'

const minute = 60000
let now = minute
const job = { id: 1, trigger: 'initialize', repo: { source: 'https://test.invalid/orders', branch: 'main' } }
const track = () => trackBuild({ system: { id: 2 }, job }, () => now)
const t = track()
t.stage('analysis')
const clock = buildDeadline(t.data, 150)
for (let i = 0; i < 3; i++) {
  now += 40 * minute
  t.event('tool/result')
  clock.check(now)
  assert.ok(!clock.signal.aborted)
}
clock.check(151 * minute)
assert.ok(clock.signal.aborted)
const idle = track()
idle.stage('sync')
const timer = buildDeadline(idle.data)
now += 31 * minute
idle.contact(true)
timer.check(now)
assert.ok(timer.signal.aborted)
console.log('PASS rolling timeout beyond 90 min, hard cap, idle heartbeat')
const ua = process.env.VIBE_TEST_UA
if (!ua) { console.log('Set VIBE_TEST_UA to the unpacked plugin/vendor/ua for batch integration'); process.exit(0) }
const root = await mkdtemp(join(tmpdir(), 'vibe-plan-'))
try {
  const source = join(root, 'private-source'), directory = join(root, 'work')
  await mkdir(source)
  const git = (...args) => runGraphCommand('git', args, { cwd: source, capture: true })
  await git('init', '-q', '-b', 'main')
  for (let n = 0; n < 125; n++) await writeFile(join(source, 'private-order-' + n + '.js'), 'export const x = ' + n)
  await git('add','.')
  await git('-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','initial')
  const sha = await git('rev-parse','HEAD')
  const folder = join(directory, '.ua', 'intermediate')
  const read = async name => JSON.parse(await readFile(join(folder, name + '.json'),'utf8'))
  const save = (name, value) => writeFile(join(folder, name + '.json'), JSON.stringify(value))
  let stop = true, domain = true, finalized = 0, tracker
  const calls = []
  const graphAgent = { async run({ text }) {
    const batch = /ONLY UA file-analyzer batch (\d+)/.exec(text)
    if (batch) {
      if (stop && calls.length === 2) throw Error('interrupted')
      const id = Number(batch[1])
      calls.push(id)
      const { files } = (await read('batches')).batches.find(b => b.batchIndex === id)
      const nodes = files.map(({path}) => ({id:'file:' + path, summary:'测试模块', tags:['测试'], complexity:'simple'}))
      await save('semantic-' + id, { nodes, edges:[] })
    } else if (text.includes('AFTER phase 2')) {
      const graph = await read('assembled-graph')
      assert.equal(graph.nodes.length,125)
      finalized++
      await save('../knowledge-graph', { ...graph, project: { gitCommitHash:sha } })
    } else {
      assert.match(text,/understand-domain/)
      if (domain) throw Error('domain interrupted')
      await save('../domain-graph', { project:{gitCommitHash:sha},nodes:[{id:'domain:orders',type:'domain',name:'采购'}],edges:[] })
    }
  } }
  const build = () => {
    tracker = trackBuild({ system:{id:2}, job })
    return buildGraph({ directory, job, graphAgent, tracker, signal:new AbortController().signal,
      runner:{ command:process.execPath, args:['',ua], native:true, model:{model:'local'} },
      progress: async s => tracker.stage(s), publish: async p => p,
      run: (cmd, args, opts) => runGraphCommand(cmd, args.includes('fetch') ? ['fetch', '--', source, 'refs/heads/main'] : args, opts) })
  }
  await assert.rejects(build(), e => {assert.equal(e.cause.message,'interrupted'); return true})
  assert.ok(tracker.data.batch.eta)
  assert.doesNotMatch(JSON.stringify(tracker.data),/private-order|private-source/)
  assert.equal((await checkpoint(directory,'different model')).resume,false)
  await save('batch-' + calls[1],{nodes:[],edges:[]})
  stop = false
  await assert.rejects(build(), e => {assert.equal(e.cause.message,'domain interrupted'); return true})
  assert.equal(tracker.data.batch.reused,1)
  assert.equal(tracker.data.batch.files,125)
  assert.equal(calls[2],calls[1])
  domain = false
  assert.equal((await build()).sha,sha)
  assert.equal(finalized,1)
  console.log('PASS real UA scan, prepare, receipt checks, tamper recovery, merge, resume after domain failure, 125 files',calls.length - 1,'batches')
} finally { await rm(root,{recursive:true,force:true}) }
