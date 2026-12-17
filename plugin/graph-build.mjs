import { analyzeBatches, checkpoint, BatchError } from './graph-batches.mjs'
import { gitDisplay, nodeProbe, runnerDisplay } from './graph-commands.mjs'
import { gitProgress } from './graph-progress.mjs'
import { GraphGitError, gitError, gitOptions } from './graph-diagnostics.mjs'
import { graphTask, checkArtifact, graphInstruction } from './graph-task.mjs'
import { createHash } from 'node:crypto'
import { dshCommand } from './dsh-command.mjs'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

const hash = (value) => createHash('sha256').update(value).digest('hex')

export function runGraphCommand(command, args, { cwd, signal, input, capture = false, node, operation, repo, onProgress, tracker, display } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const group = process.platform !== 'win32'
    const [program, params] = command === 'dsh' ? dshCommand(args) : [command, args]
    const executable = program === 'node' ? (node || process.execPath) : program
    const git = command === 'git' && operation
    const argv = git ? gitOptions(params) : params
    const line = git ? gitDisplay(argv) : display
    const finish = line && tracker?.begin(line)
    const fail = error => {
      finish?.(signal?.aborted && signal.reason?.name !== 'TimeoutError' ? 'stopped' : 'error', error.info?.exit ?? error.code)
      if (line && error instanceof GraphGitError) {
        error.info.command = line
        error.message += ' · 命令 ' + line
      }
      reject(error)
    }
    const child = spawn(executable, argv, {
      cwd, detached: group, stdio: ['pipe', 'pipe', git ? 'pipe' : 'ignore'],
      ...(git ? { env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' } } : {}),
    })
    let stderr = ''
    const parse = onProgress && gitProgress(onProgress)
    child.stderr?.on('data', chunk => {
      stderr = (stderr + chunk.toString()).slice(-8192)
      parse?.(chunk.toString())
    })
    const cancel = () => {
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGTERM')
        else child.kill()
      } catch (error) {
        if (error.code !== 'ESRCH') reject(error)
      }
    }
    signal?.addEventListener('abort', cancel, { once: true })
    let output = ''
    child.stdout.on('data', (chunk) => {
      if (capture && output.length < 16384) output += chunk.toString()
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', error => fail(git ? gitError(operation, error.code, '', repo) : error))
    child.on('close', (code) => {
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) fail(git && signal.reason?.name === 'TimeoutError'
        ? new GraphGitError(operation, 'timeout', undefined, repo) : signal.reason)
      else if (code === 0) { finish?.('ok', code); resolve(output.trim()) }
      else fail(git ? gitError(operation, code, stderr, repo) : Object.assign(new Error('建库命令执行失败'), { code }))
    })
  })
}

export class GraphConfigError extends Error {}

// Probe only for an explicit check or a claimed job, never on the idle worker timer.
export async function graphRuntime(config, paths = (process.env.PATH || '').split(delimiter), tracker) {
  if (!config.builtin) return config
  const ua = config.args[1]
  const { files } = JSON.parse(await readFile(join(ua, 'manifest.json'), 'utf8'))
  if (!files || !Object.keys(files).length) throw new GraphConfigError('UA 清单缺少文件摘要')
  for (const [name, expected] of Object.entries(files)) {
    if (hash(await readFile(join(ua, name))) !== expected)
      throw new GraphConfigError('UA 文件摘要不匹配，请重新完整解压插件')
  }
  const candidates = new Set()
  // Only absolute PATH entries are eligible. Do not search the checkout or run shell shims.
  for (const entry of paths) {
    const dir = entry.replace(/^"(.+)"$/, '$1')
    if (!isAbsolute(dir)) continue
    const file = join(dir, process.platform === 'win32' ? 'node.exe' : 'node')
    if (!/[\\/]runtime[\\/]primary-runtime[\\/]dependencies[\\/]node[\\/]/i.test(file))
      candidates.add(file)
  }
  const failures = new Set()
  for (const command of candidates) {
    if (!(await stat(command).catch(() => null))?.isFile()) continue
    let reason
    try {
      const output = await runGraphCommand(command, [join(import.meta.dirname, 'graph-node-check.cjs'), ua],
        { cwd: ua, capture: true, tracker, display: nodeProbe, signal: AbortSignal.timeout(20000) })
      const match = /^VIBE_NODE (\d+\.\d+\.\d+) (\w+) (OK|OLD|UA|CORE|NO_MANIFEST)(?: ([A-Za-z_0-9]+))?$/m.exec(output)
      if (!match) reason = '探测未返回有效结果'
      else {
        const [, version, arch, stage, code] = match
        const label = version + ' (' + arch + ')'
        if (stage === 'OLD' || Number(version.split('.')[0]) < 24) reason = label + ' 版本过低，需 24 或以上'
        else if (stage === 'OK') return { ...config, command, inventory: hash(JSON.stringify(files)), runtime: '本机 Node.js ' + version }
        else if (stage === 'NO_MANIFEST') reason = label + ' 无法读取 UA 清单'
        else reason = label + (stage === 'CORE' ? ' UA 核心模块' : ' UA 入口') + '加载失败 ' + (code || '')
      }
    } catch (error) {
      reason = error.name === 'TimeoutError' ? '探测超时' : '启动或执行失败'
      if (typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code)) reason += ' ' + error.code
    }
    failures.add(reason)
  }
  throw new GraphConfigError('本机 Node.js ' + (failures.size ? [...failures].join('、') + ' · 命令 ' + nodeProbe : '未找到，请将 Node.js 24 或以上版本加入 PATH 后重启 DSH'))
}

export async function readGraphWorkerConfig(home) {
  const path = join(home, 'graph-worker.json')
  try {
    const { mode } = await stat(path)
    if (mode & 0o022) throw new GraphConfigError('graph-worker.json 权限不符合要求，请管理员检查写权限')
    const value = JSON.parse(await readFile(path, 'utf8'))
    if (
      !value ||
      !isAbsolute(value.command ?? '') ||
      !Array.isArray(value.args) ||
      value.args.some((arg) => typeof arg !== 'string') ||
      (value.systems !== undefined &&
        (!Array.isArray(value.systems) ||
          value.systems.some((sid) => !Number.isSafeInteger(sid) || sid <= 0)))
    )
      throw new GraphConfigError('graph-worker.json 配置无效，请核对 command、args 和 systems')
    return { ...value, builtin: false }
  } catch (error) {
    if (error instanceof GraphConfigError) throw error
    if (error.code === 'ENOENT') {
      const ua = join(import.meta.dirname, 'vendor', 'ua')
      const manifest = await readFile(join(ua, 'manifest.json'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return null
        throw new GraphConfigError('当前插件无法读取 vendor/ua/manifest.json，请检查访问权限')
      })
      if (manifest === null) return null
      let metadata
      try {
        metadata = JSON.parse(manifest)
        if (!metadata || typeof metadata !== 'object') throw Error()
      } catch {
        throw new GraphConfigError('当前插件的 vendor/ua/manifest.json 格式无效')
      }
      const { platform, platforms = [platform], version } = metadata
      if (!Array.isArray(platforms) || !platforms.includes(process.platform + '-' + process.arch))
        throw new GraphConfigError('当前插件不支持 DSH 运行平台 ' + process.platform + '-' + process.arch)
      return {
        builtin: true,
        version,
        args: [join(import.meta.dirname, 'graph-dsh.mjs'), ua],
      }
    }
    throw new GraphConfigError('无法读取或解析 graph-worker.json，请检查文件权限和 JSON 格式')
  }
}

function businessText(value, maxLength = 1500) {
  const normalized = String(value ?? '')
    .normalize('NFKC')
    .trim()
  if (
    normalized.length > maxLength ||
    /\b[a-z]+[A-Z][a-zA-Z0-9]*\b|\b[a-z]+_[a-z_]+\b|\b(?:function|const|let|class|def|return)\s+[a-zA-Z_$]|=>|[{}]|-----BEGIN |\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[A-Za-z0-9_-]{16,}/.test(
      normalized,
    ) ||
    /[`<>]|[\x00-\x1f\x7f]|(?:https?:\/\/|\b(?:GET|POST|PATCH|PUT|DELETE)\s+\/|\b(?:SELECT|INSERT|DELETE|UPDATE)\b.{0,100}\b(?:FROM|INTO|SET|WHERE)\b|\b(?:api[_ -]?key|access[_ -]?token|password)\s*[:=]|\b[a-z0-9_.-]+[\\/][a-z0-9_./-]+|\/[a-z0-9_.-]+\/[a-z0-9_./-]+|\b[\w-]+\.(?:ts|tsx|js|mjs|jsx|py|go|java|json|yaml|sql|sh)\b)/i.test(
      normalized,
    )
  )
    throw new Error('业务知识含有无法发布的内容')
  return normalized
}

export function projectBusinessGraph(raw) {
  if (!Array.isArray(raw?.nodes) || !Array.isArray(raw?.edges)) throw new Error('领域图格式无效')
  const ids = new Map()
  const nodes = raw.nodes.map((node) => {
    if (!['domain', 'flow', 'step'].includes(node.type) || typeof node.id !== 'string' || ids.has(node.id))
      throw new Error('领域图节点无效')
    const id = hash(node.id).slice(0, 24)
    ids.set(node.id, id)
    return {
      id,
      type: node.type,
      name: businessText(node.name, 160),
      summary: businessText(node.summary),
      tags: (node.tags ?? []).map((item) => businessText(item, 100)),
      rules: (node.domainMeta?.businessRules ?? []).map((item) => businessText(item, 800)),
    }
  })
  const stepOrders = new Map()
  const edges = raw.edges
    .slice()
    .sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))
    .map((edge) => {
      if (
        !ids.has(edge.source) ||
        !ids.has(edge.target) ||
        !['contains_flow', 'flow_step', 'cross_domain'].includes(edge.type)
      )
        throw new Error('领域图关系无效')
      let order = 0
      if (edge.type === 'flow_step') {
        order = (stepOrders.get(edge.source) ?? 0) + 1
        stepOrders.set(edge.source, order)
      }
      return {
        source: ids.get(edge.source),
        target: ids.get(edge.target),
        type: edge.type,
        order,
        description: businessText(edge.description, 800),
      }
    })
  return { nodes, edges }
}

export async function buildGraph({
  directory,
  job,
  runner,
  graphAgent,
  tracker,
  progress,
  publish,
  signal,
  run = runGraphCommand,
}) {
  let reason = 'git'
  let operation = 'config'
  let repoIndex
  try {
    const { source, branch } = job.repo
    const repos = job.repos ?? [job.repo]
    const joint = repos.length > 1
    for (const { source, branch } of repos) {
      const url = new URL(source)
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^[a-zA-Z0-9_][a-zA-Z0-9_.\/-]{0,159}$/.test(branch) ||
        branch.includes('..')
      )
        throw new Error('仓库来源或分支无效')
    }
    operation = 'mkdir'
    await mkdir(directory, { recursive: true, mode: 0o700 })
    operation = 'workspace'
    const git = (args, input) =>
      run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=never', ...args], {
        cwd: directory,
        onProgress: ['fetch', 'checkout'].includes(args[0]) ? tracker?.git : undefined,
        input, signal, tracker, repo: repoIndex, operation: args[0] === '-c' ? 'commit-tree' : args[0],
        capture: true,
      })
    await progress('sync')
    await git(['init', '--quiet'])
    // Assemble immutable trees without copying worktrees or modifying any remote.
    const commits = []
    const trees = []
    const prefixes = []
    for (const [index, repo] of repos.entries()) {
      if (joint) repoIndex = index + 1
      tracker?.repository(index + 1)
      await git(['fetch', '--progress', '--no-tags', '--no-recurse-submodules', '--', repo.source, 'refs/heads/' + repo.branch])
      const revision = await git(['rev-parse', 'FETCH_HEAD^{commit}'])
      tracker?.activity('仓库 ' + (index + 1) + ' 下载完成')
      commits.push({ bindingId: repo.bindingId, sha: revision })
      if (joint) {
        const tree = await git(['rev-parse', revision + '^{tree}'])
        const prefix = 'repo-' + hash(repo.bindingId).slice(0, 16)
        prefixes.push(prefix)
        trees.push('040000 tree ' + tree + '\t' + prefix)
        await git(['update-ref', 'refs/vibe/' + prefix, revision])
      }
    }
    repoIndex = undefined
    let sha = commits[0].sha
    if (joint) {
      const tree = await git(['mktree'], trees.sort().join('\n') + '\n')
      const label = 'Vibe ' + hash(JSON.stringify(commits.slice().sort((a,b) => a.bindingId.localeCompare(b.bindingId))))
      const head = await git(['rev-parse', '--verify', 'HEAD']).catch(() => null)
      sha = head && await git(['log', '-1', '--format=%s']) === label && await git(['rev-parse', 'HEAD^{tree}']) === tree
        ? head
        : await git(['-c', 'user.name=Vibe', '-c', 'user.email=graph@vibe.invalid', '-c', 'commit.gpgSign=false',
            'commit-tree', tree, ...(head ? ['-p', head] : []), '-m', label])
    }
    const upload = graph => publish({ graph, sha, ...(joint ? { commits } : {}) })
    const configDigest = hash(JSON.stringify(joint ? ['joint-v1', runner] : runner))
    const timings = join(directory, '.git', 'vibe-timings.json')
    const baselinePath = join(directory, '.git', 'vibe-graph-baseline.json')
    const baseline = await readFile(baselinePath, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    const artifacts = ['.ua', '.understand-anything']
    const clean = await git(['status', '--porcelain', '--untracked-files=no'])
    if (clean) throw new GraphGitError('workspace', 'dirty')
    const graphDirectory = (
      await Promise.all(
        artifacts.map(async (name) =>
          (await stat(join(directory, name, 'knowledge-graph.json')).catch(() => null))?.isFile()
            ? name
            : null,
        ),
      )
    ).find(Boolean)
    const candidate = join(directory, '.git', 'vibe-graph-upload.json')
    const pending = await readFile(candidate, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    const context = hash(JSON.stringify([sha, configDigest, job.repo.bindingId, source, branch, job.sha]))
    const point = runner.native && await checkpoint(directory, context)
    if (
      pending?.context === context &&
      pending.digest === hash(JSON.stringify(pending.graph ?? null)) &&
      pending.graph?.nodes?.length &&
      graphDirectory &&
      (await git(['rev-parse', 'HEAD'])) === sha
    ) {
      reason = 'unknown'
      await progress('upload')
      tracker?.activity('已恢复校验通过的上传快照')
      const result = await upload(pending.graph)
      if (point) await point.clear()
      await writeFile(baselinePath, JSON.stringify({ sha, configDigest }), { mode: 0o600 })
      await rm(candidate, { force: true })
      return result
    }
    await rm(candidate, { force: true })
    let full =
      !['update', 'scheduled'].includes(job.trigger) ||
      !graphDirectory ||
      baseline?.sha !== job.sha ||
      (joint && await git(['rev-parse', 'HEAD']) !== job.sha) ||
      baseline?.configDigest !== configDigest
    if (!full && sha === job.sha) return await publish({ unchanged: true })
    if (runner.native && !full) {
      const stat = await git(['diff', '--shortstat', job.sha, sha, '--'])
      if (Number.parseInt(stat, 10) >= 100) full = true
    }
    const history = await readFile(timings, 'utf8').then(JSON.parse).catch(() => null)
    if (tracker && history?.configDigest === configDigest && history.full === full)
      tracker.data.history = history.ms
    const tree = await git(['ls-tree', '--name-only', sha, '--', ...artifacts])
    if (tree) throw new GraphGitError('workspace', 'reserved')
    operation = 'clean'
    if (full && !point?.resume) for (const name of artifacts) await rm(join(directory, name), { force: true, recursive: true })
    tracker?.stage('checkout')
    await git(['checkout', '--progress', '--detach', sha])
    tracker?.activity('代码已检出')
    // An interrupted candidate must never become the next incremental baseline.
    await rm(baselinePath, { force: true })
    reason = 'model'
    for (const stage of ['structural', 'domain']) {
      await progress(stage === 'structural' ? 'analysis' : 'domain')
      signal?.throwIfAborted()
      const mode = full ? 'full' : 'incremental'
      if (runner.native) {
        if (stage === 'structural' && point.ready) {
          tracker?.activity('断点续建 · 已复用校验通过的结构图')
          continue
        }
        const session = async (text, label) => {
          signal.throwIfAborted()
          const invoke = () => graphAgent.run({
            cwd: directory, text, model: runner.model, signal, onEvent: tracker?.event, begin: tracker?.begin,
          })
          if (tracker) await tracker.trace('DSH 原生会话 · ' + label, invoke)
          else await invoke()
          signal.throwIfAborted()
        }
        const batched = stage === 'structural' && full && await analyzeBatches({
          directory, runner, run, session, point, tracker, signal,
        })
        tracker?.activity(batched ? '批次已合并，正在生成架构和导览' : '正在创建桌面原生会话')
        const text = await graphTask(runner.args[1], stage, mode, batched)
        await session(text, batched ? 'UA · 完成结构图' : graphInstruction(stage, mode))
        const count = await checkArtifact(directory, stage)
        if (stage === 'structural') {
          const graph = JSON.parse(await readFile(join(directory, '.ua', 'knowledge-graph.json'), 'utf8'))
          if (graph.project?.gitCommitHash !== sha || graph.analysisStatus === 'partial')
            throw new BatchError('结构图版本或完整性校验未通过')
          if (batched) {
            const report = await run(runner.command, [join(runner.args[1], 'skills/understand/validate-full-analysis.mjs'),
              directory, join(directory, '.ua/knowledge-graph.json')], { cwd: directory, signal, capture: true, tracker,
              display: 'node <UA>/validate-full-analysis.mjs . .ua/knowledge-graph.json' })
            if (!report.includes('(complete)')) throw new BatchError('批次覆盖校验未通过')
          }
          if (joint) {
            const roots = new Set(graph.nodes.map(n => n.filePath?.replaceAll('\\', '/').replace(/^\.\//, '').split('/')[0]))
            if (prefixes.some(p => !roots.has(p))) throw new BatchError('结构图没有覆盖全部仓库')
          }
          await point.analyzed()
        }
        tracker?.activity((stage === 'domain' ? '业务图谱' : '结构图') + '已生成，共 ' + count + ' 个节点')
      } else {
        const args = [...runner.args, stage, mode]
        await run(runner.command, args, { cwd: directory, signal, tracker, display: runnerDisplay(runner.command, args) })
      }
    }
    reason = 'validation'
    await progress('validate')
    if (
      (await git(['rev-parse', 'HEAD'])) !== sha ||
      (await git(['status', '--porcelain', '--untracked-files=no']))
    )
      throw new Error('建库过程修改了仓库')
    const artifactDirectory = (
      await stat(join(directory, '.understand-anything')).catch(() => null)
    )?.isDirectory()
      ? '.understand-anything'
      : '.ua'
    const readArtifact = async (name) => {
      const file = join(directory, artifactDirectory, name)
      const info = await stat(file)
      if (!info.isFile() || info.size > 50 * 1024 * 1024) throw new Error('图谱文件无效')
      return JSON.parse(await readFile(file, 'utf8'))
    }
    const structural = await readArtifact('knowledge-graph.json')
    const raw = await readArtifact('domain-graph.json')
    if (structural.analysis?.status === 'partial' || structural.analysisStatus === 'partial')
      throw new Error('代码结构图尚未分析完成')
    if (joint) {
      const covered = new Set(structural.nodes?.map(node =>
        node.filePath?.replaceAll('\\', '/').replace(/^\.\//, '').split('/')[0]))
      if (prefixes.some(prefix => !covered.has(prefix))) throw new Error('结构图没有覆盖全部仓库')
    }
    if (structural.project?.gitCommitHash !== sha || raw.project?.gitCommitHash !== sha)
      throw new Error('图谱与当前提交不一致')
    const graph = projectBusinessGraph(raw)
    if (!graph.nodes.length) throw new Error('业务知识图谱为空')
    reason = 'unknown'
    await progress('upload')
    await writeFile(candidate, JSON.stringify({ context, graph, digest: hash(JSON.stringify(graph)) }), {
      mode: 0o600,
    })
    signal?.throwIfAborted()
    const response = await upload(graph)
    if (point) await point.clear().catch(() => {})
    if (tracker && !point?.resume) {
      const ms = Object.fromEntries(tracker.data.steps.filter(s => s.end && s.start).map(s => [s.id, s.end - s.start]))
      await writeFile(timings, JSON.stringify({ configDigest, full, ms }), { mode: 0o600 }).catch(() => {})
    }
    await rm(candidate, { force: true })
    await writeFile(baselinePath, JSON.stringify({ sha, configDigest }), { mode: 0o600 })
    return response
  } catch (cause) {
    let failure = cause
    if (reason === 'git' && !signal?.aborted && !(cause instanceof GraphGitError)) {
      if (operation === 'config') failure = new GraphGitError('config', 'config')
      else if (cause?.code) failure = gitError(operation, cause.code)
    }
    throw Object.assign(new Error('知识库任务失败', { cause: failure }), { reason })
  }
}
