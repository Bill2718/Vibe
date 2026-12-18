import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

const graphLimit = 50 * 1024 * 1024
const hash = value => createHash('sha256').update(value).digest('hex')
const filenames = ['knowledge-graph.json', 'domain-graph.json']

function issue(code, message) {
  return Object.assign(new Error(message), { code })
}

async function inspect(path) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

function safeDirectory(info) {
  if (!info.isDirectory() || info.isSymbolicLink())
    throw issue('unsafe', '知识库目录必须是实际目录，请选择链接指向的目录')
}

async function locate(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0'))
    throw issue('invalid', '请输入本机知识库目录的绝对路径')
  const path = resolve(directory)
  const info = await inspect(path)
  if (!info) throw issue('missing', '知识库目录不存在，请重新选择')
  safeDirectory(info)
  const root = await realpath(path)
  if (await inspect(join(root, filenames[0])) || await inspect(join(root, filenames[1]))) return root
  for (const name of ['.ua', '.understand-anything']) {
    const candidate = join(root, name)
    const entry = await inspect(candidate)
    if (entry) {
      safeDirectory(entry)
      return candidate
    }
  }
  return root
}

function sameFile(first, second) {
  return !!second && first.dev === second.dev && first.ino === second.ino &&
    first.size === second.size && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs
}

const unstable = () => issue('unstable', '图谱文件正在更新，请稍后重新检查')

async function snapshot(path, seen) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || !sameFile(seen, opened)) throw unstable()
    const bytes = Buffer.alloc(Number(seen.size) + 1)
    let count = 0
    while (count < bytes.length) {
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count)
      if (!bytesRead) break
      count += bytesRead
    }
    if (count !== Number(seen.size) || !sameFile(seen, await handle.stat({ bigint: true })))
      throw unstable()
    return bytes.subarray(0, count)
  } finally {
    await handle.close()
  }
}

export async function readLocalGraph(directory) {
  let output, inputs, buffers
  try {
    output = await locate(directory)
    inputs = []
    for (const name of filenames) {
      const path = join(output, name)
      const info = await inspect(path)
      if (!info) throw issue('missing', name === filenames[1]
        ? '未找到业务领域图谱，请执行 /understand-domain'
        : '未找到结构知识图谱，请执行 /understand')
      if (!info.isFile() || info.isSymbolicLink()) throw issue('unsafe', '图谱文件必须是普通文件')
      if (info.size > BigInt(graphLimit)) throw issue('invalid', '图谱文件超过 50 MB')
      inputs.push({ path, info })
    }
    buffers = await Promise.all(inputs.map(({ path, info }) => snapshot(path, info)))
    for (const { path, info } of inputs) {
      if (!sameFile(info, await inspect(path))) throw unstable()
    }
  } catch (error) {
    if (['missing', 'invalid', 'unstable', 'mismatch', 'partial', 'unsafe'].includes(error.code)) throw error
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw unstable()
    if (error.code === 'ELOOP') throw issue('unsafe', '图谱文件必须是普通文件')
    if (error.code === 'EACCES' || error.code === 'EPERM') throw issue('unsafe', '当前账号无权读取知识库目录或图谱文件')
    throw issue('invalid', '无法读取知识库目录，请检查目录及文件是否可用')
  }
  let graphs
  try {
    graphs = buffers.map(bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')))
  } catch {
    throw issue('invalid', '图谱 JSON 损坏或尚未生成完成')
  }
  const [structural, domain] = graphs
  if (graphs.some(value =>
    value?.analysis?.status === 'partial' || value?.analysisStatus === 'partial'))
    throw issue('partial', '知识库尚未完整分析，请完成建库后重新检查')
  if (!Array.isArray(structural?.nodes) || !structural.nodes.length || !Array.isArray(structural?.edges))
    throw issue('invalid', '结构知识图谱为空或格式无效')
  const sha = structural.project?.gitCommitHash
  if (typeof sha !== 'string' || !/^[a-f\d]{40}(?:[a-f\d]{24})?$/i.test(sha) ||
    typeof domain?.project?.gitCommitHash !== 'string' ||
    sha.toLowerCase() !== domain.project.gitCommitHash.toLowerCase())
    throw issue('mismatch', '结构图谱和业务图谱缺少一致的提交版本，请完成业务领域分析')
  let graph
  try {
    graph = projectBusinessGraph(domain)
    if (!graph.nodes.length) throw Error()
  } catch (error) {
    if (error.message === '业务知识含有无法发布的内容')
      throw issue('unsafe', '业务知识安全检查未通过，请检查图谱内容')
    throw issue('invalid', '业务领域图谱为空或格式无效')
  }
  return { directory: output, graph, sha: sha.toLowerCase(), digest: buffers.map(hash).join(':') }
}

function bindingFile(home, origin, uid, sid, binding) {
  const scope = hash(JSON.stringify([origin, uid, sid, binding]))
  return join(home, 'graph-directories', scope + '.json')
}

export async function saveBinding(home, origin, uid, sid, binding, directory) {
  await mkdir(join(home, 'graph-directories'), { recursive: true, mode: 0o700 })
  await writeFile(bindingFile(home, origin, uid, sid, binding), JSON.stringify(directory), {
    mode: 0o600, flag: 'wx',
  })
}

export async function loadBinding(home, origin, uid, sid, binding) {
  if (!binding) return null
  try {
    const value = JSON.parse(await readFile(bindingFile(home, origin, uid, sid, binding), 'utf8'))
    return typeof value === 'string' && isAbsolute(value) ? value : null
  } catch {
    return null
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
