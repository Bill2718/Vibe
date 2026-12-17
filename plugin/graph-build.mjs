import { desktopNode } from './desktop-node.mjs'
import { createHash } from 'node:crypto'
import { dshCommand } from './dsh-command.mjs'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const hash = (value) => createHash('sha256').update(value).digest('hex')

export function runGraphCommand(command, args, { cwd, signal, input, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const group = process.platform !== 'win32'
    const [program, params] = command === 'dsh' ? dshCommand(args) : [command, args]
    const executable = program === 'node' ? desktopNode() : program
    const child = spawn(executable, params, { cwd, detached: group, stdio: ['pipe', 'pipe', 'ignore'] })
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
    child.on('error', reject)
    child.on('close', (code) => {
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) reject(signal.reason)
      else if (code === 0) resolve(output.trim())
      else reject(new Error('建库命令执行失败'))
    })
  })
}

export async function readGraphWorkerConfig(home) {
  const path = join(home, 'graph-worker.json')
  try {
    const { mode } = await stat(path)
    if (mode & 0o022) throw new Error('建库配置必须仅允许管理员写入')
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
      throw new Error('建库配置无效')
    return { ...value, builtin: false }
  } catch (error) {
    if (error.code === 'ENOENT') {
      const ua = join(import.meta.dirname, 'vendor', 'ua')
      const manifest = await readFile(join(ua, 'manifest.json'), 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!manifest) return null
      const { platform, platforms = [platform], version } = JSON.parse(manifest)
      if (!Array.isArray(platforms) || !platforms.includes(process.platform + '-' + process.arch))
        throw new Error('请选择当前平台的插件包')
      return {
        builtin: true,
        version,
        command: desktopNode(),
        args: [join(import.meta.dirname, 'graph-dsh.mjs'), ua],
      }
    }
    throw error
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
  progress,
  publish,
  signal,
  run = runGraphCommand,
}) {
  let reason = 'git'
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
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const git = (args, input) =>
      run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=never', ...args], {
        cwd: directory,
        input, signal,
        capture: true,
      })
    await progress('sync')
    await git(['init', '--quiet'])
    // Assemble immutable trees without copying worktrees or modifying any remote.
    const commits = []
    const trees = []
    const prefixes = []
    for (const repo of repos) {
      await git(['fetch', '--no-tags', '--no-recurse-submodules', '--', repo.source, 'refs/heads/' + repo.branch])
      const revision = await git(['rev-parse', 'FETCH_HEAD^{commit}'])
      commits.push({ bindingId: repo.bindingId, sha: revision })
      if (joint) {
        const tree = await git(['rev-parse', revision + '^{tree}'])
        const prefix = 'repo-' + hash(repo.bindingId).slice(0, 16)
        prefixes.push(prefix)
        trees.push('040000 tree ' + tree + '\t' + prefix)
        await git(['update-ref', 'refs/vibe/' + prefix, revision])
      }
    }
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
    const baselinePath = join(directory, '.git', 'vibe-graph-baseline.json')
    const baseline = await readFile(baselinePath, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    const artifacts = ['.ua', '.understand-anything']
    const clean = await git(['status', '--porcelain', '--untracked-files=no'])
    if (clean) throw new Error('建库目录存在未提交变更')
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
    if (
      pending?.context === context &&
      pending.digest === hash(JSON.stringify(pending.graph ?? null)) &&
      pending.graph?.nodes?.length &&
      graphDirectory &&
      (await git(['rev-parse', 'HEAD'])) === sha
    ) {
      reason = 'unknown'
      await progress('upload')
      const result = await upload(pending.graph)
      await writeFile(baselinePath, JSON.stringify({ sha, configDigest }), { mode: 0o600 })
      await rm(candidate, { force: true })
      return result
    }
    await rm(candidate, { force: true })
    const full =
      !['update', 'scheduled'].includes(job.trigger) ||
      !graphDirectory ||
      baseline?.sha !== job.sha ||
      (joint && await git(['rev-parse', 'HEAD']) !== job.sha) ||
      baseline?.configDigest !== configDigest
    if (!full && sha === job.sha) return await publish({ unchanged: true })
    const tree = await git(['ls-tree', '--name-only', sha, '--', ...artifacts])
    if (tree) throw new Error('仓库包含保留的图谱目录')
    if (full) for (const name of artifacts) await rm(join(directory, name), { force: true, recursive: true })
    await git(['checkout', '--quiet', '--detach', sha])
    // An interrupted candidate must never become the next incremental baseline.
    await rm(baselinePath, { force: true })
    reason = 'model'
    await progress('analysis')
    await run(runner.command, [...runner.args, 'structural', full ? 'full' : 'incremental'], {
      cwd: directory,
      signal,
    })
    await progress('domain')
    await run(runner.command, [...runner.args, 'domain', full ? 'full' : 'incremental'], {
      cwd: directory,
      signal,
    })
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
    const response = await upload(graph)
    await rm(candidate, { force: true })
    await writeFile(baselinePath, JSON.stringify({ sha, configDigest }), { mode: 0o600 })
    return response
  } catch (cause) {
    throw Object.assign(new Error('知识库任务失败', { cause }), { reason })
  }
}
