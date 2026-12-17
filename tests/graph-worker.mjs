import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildGraph, projectBusinessGraph, runGraphCommand } from '../plugin/graph-build.mjs'

const root = await mkdtemp(join(tmpdir(), 'vibe-graph-worker-'))
try {
  // Capture the actual headless instructions without contacting a model.
  if (process.platform !== 'win32') {
    for (const path of ['skills/understand', 'dist', 'packages/core/dist', '.ua'])
      await mkdir(join(root, path), { recursive: true })
    for (const file of ['skills/understand/SKILL.md', 'dist/index.js', 'packages/core/dist/index.js'])
      await writeFile(join(root, file), '')
    await writeFile(join(root, '.ua/knowledge-graph.json'), JSON.stringify({ nodes: [{}] }))
    await writeFile(join(root, 'dsh'), '#!/bin/sh\nprintf "%s" "$3" > task.txt\n', { mode: 0o700 })
    const runner = fileURLToPath(new URL('../plugin/graph-dsh.mjs', import.meta.url))
    for (const mode of ['full', 'incremental']) {
      execFileSync(process.execPath, [runner, root, 'structural', mode], {
        cwd: root,
        env: { ...process.env, PATH: root + ':' + process.env.PATH },
      })
      const task = await readFile(join(root, 'task.txt'), 'utf8')
      assert.ok(task.includes('--exclude **/*.glb,**/*.blend,dist/**'))
      assert.equal(task.includes('--full'), mode === 'full')
    }
  }
  const source = join(root, 'source')
  const directory = join(root, 'work')
  await mkdir(source)
  const git = (args) => runGraphCommand('git', args, { cwd: source, capture: true })
  await git(['init', '-q', '-b', 'main'])
  await git(['config', 'user.name', 'Fixture'])
  await git(['config', 'user.email', 'fixture@example.test'])
  const change = async (content) => {
    await writeFile(join(source, 'order.txt'), content)
    await git(['add', 'order.txt'])
    await git(['commit', '-qm', content])
  }
  await change('start')
  let domainText = '采购申请提交后进入审批'
  const graph = (sha) => ({
    project: { gitCommitHash: sha },
    nodes: [
      {
        id: 'domain:orders',
        type: 'domain',
        name: '采购',
        domainMeta: { businessRules: ['申请人必须具有提交权限'] },
      },
      {
        id: 'flow:orders:submit',
        type: 'flow',
        name: '提交申请',
        summary: domainText,
        domainMeta: { entryPoint: 'POST /api/orders' },
      },
      {
        id: 'step:orders:submit',
        type: 'step',
        name: '发起审批',
        filePath: 'internal/order.ts',
        lineRange: [1, 8],
      },
    ],
    edges: [
      { source: 'domain:orders', target: 'flow:orders:submit', type: 'contains_flow' },
      { source: 'flow:orders:submit', target: 'step:orders:submit', type: 'flow_step', weight: 0.1 },
    ],
  })

  const invocations = []
  const run = async (command, args, options) => {
    if (command === 'git') {
      if (args.includes('fetch'))
        return runGraphCommand('git', ['fetch', '--no-tags', '--', source, 'refs/heads/main'], options)
      return runGraphCommand(command, args, options)
    }
    const [stage, mode] = args
    invocations.push([stage, mode])
    const sha = await runGraphCommand('git', ['rev-parse', 'HEAD'], { cwd: options.cwd, capture: true })
    const output = join(options.cwd, '.ua')
    await mkdir(output, { recursive: true })
    await writeFile(
      join(output, (stage === 'domain' ? 'domain' : 'knowledge') + '-graph.json'),
      JSON.stringify(graph(sha)),
    )
  }

  const input = {
    directory,
    runner: { command: '/fixture/runner', args: [] },
    job: {
      trigger: 'initialize',
      sha: null,
      repo: { source: 'https://fixture.invalid/purchase', branch: 'main' },
    },
    progress: async () => {},
    publish: async (payload) => payload,
    run,
  }
  const first = await buildGraph(input)
  assert.equal(first.graph.nodes.length, 3)
  assert.equal(first.graph.edges.find((edge) => edge.type === 'flow_step').order, 1)
  assert.doesNotMatch(JSON.stringify(first.graph), /internal|POST|order.ts/)
  assert.deepEqual(invocations.splice(0), [
    ['structural', 'full'],
    ['domain', 'full'],
  ])

  input.job = { ...input.job, trigger: 'update', sha: first.sha }
  assert.deepEqual(await buildGraph(input), { unchanged: true })
  assert.deepEqual(invocations, [])
  await change('update')
  domainText = '采购申请提交后先冻结预算，再进入审批'
  await assert.rejects(buildGraph({...input,publish:async()=>{throw Error('offline')}}))
  const second = await buildGraph(input)
  await assert.rejects(readFile(join(directory, '.git/vibe-graph-upload.json')), {code:'ENOENT'})
  assert.deepEqual(invocations.splice(0), [
    ['structural', 'incremental'],
    ['domain', 'incremental'],
  ])
  assert.notEqual(second.sha, first.sha)
  assert.match(JSON.stringify(second.graph), /冻结预算/)
  assert.equal(
    JSON.parse(await readFile(join(directory, '.git/vibe-graph-baseline.json'), 'utf8')).sha,
    second.sha,
  )

  assert.throws(
    () =>
      projectBusinessGraph({
        nodes: [{ id: 'leak', type: 'flow', name: '内部地址 https://fixture.invalid/private' }],
        edges: [],
      }),
    /无法发布/,
  )
  assert.throws(
    () =>
      projectBusinessGraph({
        nodes: [{ id: 'source', type: 'flow', name: '重置 reservedBudget' }],
        edges: [],
      }),
    /无法发布/,
  )
  input.job.sha = second.sha
  await change('invalid')
  domainText = 'POST /api/private'
  await assert.rejects(buildGraph(input), { reason: 'validation' })
  await assert.rejects(readFile(join(directory, '.git/vibe-graph-baseline.json')), { code: 'ENOENT' })
  console.log('Graph worker repository, baseline, incremental update and safe projection passed')
} finally {
  await rm(root, { force: true, recursive: true })
}

const { createGraphWorker } = await import('../plugin/graph-worker.mjs')
const { randomUUID } = await import('node:crypto')
const workerHome = await mkdtemp(join(tmpdir(), 'vibe-graph-transport-'))
try {
  await writeFile(
    join(workerHome, 'graph-worker.json'),
    JSON.stringify({ command: '/fixture/runner', args: [], systems: [8] }),
    { mode: 0o600 },
  )
  const target = new URL('https://fixture.invalid')
  const bindingId = randomUUID()
  const calls = []
  const member = {
    user: { id: 7 },
    systems: [{ id: 8, enabled: true, graphOwner: true, sourceAccess: true, repo: { bindingId } }],
  }
  let published
  const finished = new Promise((resolve) => {
    published = resolve
  })
  const agent = createGraphWorker({
    home: workerHome,
    getTarget: () => target,
    sessions: new Map([['desktop', 'session=fixture']]),
    fetchApi: async (url, { method, headers, body }) => {
      assert.equal(url.origin, target.origin)
      assert.equal(headers.cookie, 'session=fixture')
      const action = url.pathname.split('/').at(-1)
      calls.push(action)
      if (action === 'me') return Response.json(member)
      assert.equal(method, 'POST')
      assert.equal(headers['x-vibe'], '1')
      assert.equal(headers.origin, target.origin)
      const payload = JSON.parse(body)
      assert.equal(payload.sid, 8)
      if (action === 'claim') assert.deepEqual(payload, { sid: 8 })
      if (action === 'claim')
        return Response.json({
          job: { id: 9, lease: randomUUID(), repo: { bindingId }, sha: 'a'.repeat(40), trigger: 'update' },
        })
      return Response.json({ version: 4 })
    },
    build: async ({ directory, publish }) => {
      assert.ok(directory.endsWith('/' + bindingId))
      await publish({ unchanged: true })
      published()
    },
  })
  await agent.kick()
  await finished
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ['me', 'heartbeat', 'claim', 'complete'])
  member.systems[0].repo.bindingId = randomUUID()
  await agent.kick()
  assert.deepEqual(calls.slice(4), ['me', 'heartbeat', 'claim'])
  console.log('Graph worker login, authenticated requests and repository mismatch rejection passed')
} finally {
  await rm(workerHome, { force: true, recursive: true })
}
