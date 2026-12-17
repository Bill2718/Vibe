import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const steps = {
  'ls-remote': '检查远程分支', init: '初始化本地仓库', fetch: '下载代码', checkout: '检出代码',
  'rev-parse': '解析提交', 'ls-tree': '检查文件树', 'update-ref': '更新本地引用',
  mktree: '合并目录树', 'commit-tree': '创建联合提交', log: '读取提交记录', status: '检查本地改动',
}
const local = { config: '检查仓库配置', mkdir: '创建工作目录', workspace: '检查本地工作区', clean: '清理上次建库产物' }
const reasons = {
  auth: '认证失败或无仓库读取权，请检查本机 Git 凭据和访问权限',
  repo: '仓库不存在或账号无权访问，请核对仓库地址和权限',
  branch: '找不到基准分支，请核对远端分支',
  tls: '证书验证或加密连接失败，请检查企业证书和代理',
  network: '网络连接或传输中断，请检查内网、代理和 Git 服务',
  long: '路径过长，请缩短本机建库路径或仓库内文件名',
  invalid: '文件名或路径不受本机支持，请检查仓库中的文件名',
  permission: '本地目录读写被拒绝，请检查目录权限及安全软件',
  space: '磁盘空间不足，请清理本机空间',
  lock: '文件被占用或存在锁文件，请检查其他 Git 进程',
  dirty: '本地副本有未提交改动，请先备份并检查工作区',
  reserved: '仓库包含保留目录 .ua 或 .understand-anything',
  config: '仓库地址或分支格式无效，请核对系统绑定',
  missing: '找不到 Git 或工作目录，请检查 Git 安装及目录状态',
  timeout: '操作超时，请检查网络和仓库大小',
  lfs: '大文件下载失败，请检查 Git LFS 安装、权限和网络',
  fetch: '远程下载失败，请检查仓库服务及本地存储',
  checkout: '检出失败，请检查文件名冲突、文件占用或检出过滤器',
  unknown: '未识别具体原因，请按操作和退出码排查',
}

// Raw stderr can contain authorization headers, private paths and remote-supplied text.
function classify(op, code, text) {
  if (code === 'ENOTDIR' || code === 'EEXIST') return 'invalid'
  if (code === 'ENOENT') return 'missing'
  if (code === 'ENAMETOOLONG' || /too long|路径过长|文件名太长/i.test(text)) return 'long'
  if (code === 'ENOSPC' || /no space left|disk full/i.test(text)) return 'space'
  if (/authentication failed|could not read (username|password)|access denied|HTTP (?:401|403)|error: (?:401|403)|permission denied \(publickey\)/i.test(text)) return 'auth'
  if (/repository .*not found|repository not found|error: 404/i.test(text)) return 'repo'
  if (/couldn't find remote ref|remote branch .*not found/i.test(text) || (op === 'ls-remote' && code === 2)) return 'branch'
  if (/certificate|SSL|schannel|TLS/i.test(text)) return 'tls'
  if (/git-lfs|smudge filter lfs/i.test(text)) return 'lfs'
  if (/invalid path|invalid filename|invalid argument/i.test(text)) return 'invalid'
  if (code === 'EBUSY' || /index\.lock|cannot lock ref|being used by another process/i.test(text)) return 'lock'
  if (['EACCES', 'EPERM', 'EROFS'].includes(code) || /permission denied|read-only file system|access is denied/i.test(text)) return 'permission'
  if (/timed out|timeout/i.test(text)) return 'timeout'
  if (/could not resolve|connect to|connection|early EOF|RPC failed|curl [0-9]+|HTTP 5\d\d/i.test(text)) return 'network'
  return op === 'fetch' || op === 'checkout' ? op : 'unknown'
}

function describe({ op, kind, exit, repo }) {
  const step = Object.hasOwn(steps, op) ? steps[op] + ' (git ' + op + ')' : Object.hasOwn(local, op) && local[op]
  if (!step || !Object.hasOwn(reasons, kind)) return
  return (Number.isSafeInteger(repo) ? '仓库 ' + repo + ' · ' : '') + step + '失败' +
    (Number.isInteger(exit) ? '，退出码 ' + exit : '') + '。' + reasons[kind]
}

export class GraphGitError extends Error {
  constructor(op, kind, code, repo) {
    const info = { op, kind, exit: Number.isInteger(code) ? code : undefined, repo }
    super(describe(info))
    this.info = info
  }
}

export function gitError(op, code, stderr = '', repo) {
  return new GraphGitError(op, classify(op, code, stderr), code, repo)
}

export function gitOptions(args, platform = process.platform) {
  return platform === 'win32' ? ['-c', 'core.longpaths=true', ...args] : args
}

// The worker directory is scoped by service origin, authenticated user and system.
// Keep the most recent failures outside the checkout, even across desktop restarts.
export function graphDiagnostics() {
  const recent = new Map()
  const file = dir => join(dir, 'git-diagnostics.json')
  async function load(dir) {
    if (recent.has(dir)) return recent.get(dir)
    const data = await readFile(file(dir), 'utf8').then(JSON.parse).catch(() => [])
    return Array.isArray(data) ? data.slice(0, 20) : []
  }
  return {
    async save(dir, id, error) {
      const rows = [{ id, time: new Date().toISOString(), ...error.info }, ...await load(dir)].slice(0, 20)
      if (recent.size >= 64) recent.delete(recent.keys().next().value)
      recent.set(dir, rows)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(file(dir), JSON.stringify(rows, null, 2), { mode: 0o600 })
    },
    async annotate(dir, data) {
      const jobs = data.jobs ?? [data.job ?? data]
      if (!jobs.some(job => job.status === 'failed')) return
      const rows = await load(dir)
      for (const job of jobs) {
        if (job.status !== 'failed') continue
        const row = rows.find(r => r?.id === job.id)
        if (row && describe(row)) job.stage = describe(row) + (row.command ? ' · 命令 ' + row.command : '')
      }
    },
  }
}
