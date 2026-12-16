import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check, Problem, home } from './core.ts'

const run = promisify(execFile)
const binding = z.object({
  source: z.string().trim().min(1).max(1000),
  branch: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_][\w./-]{0,159}$/),
})
export type Repo = z.infer<typeof binding> & { dir: string; sha: string; updated: string; bindingId?: string }
// Append a helper for this command and host only. Git still tries configured helpers first.
async function git(args: string[], cwd = home, source = '') {
  const local = isAbsolute(source)
  const github = !local && URL.parse(source)?.origin === 'https://github.com'
  const credentials = github ? ['-c', 'credential.https://github.com.helper=!gh auth git-credential'] : []
  try {
    const result = await run(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...credentials, ...args],
      {
        cwd,
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          LANG: 'C',
          GH_PROMPT_DISABLED: '1',
          GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          HTTPS_PROXY: process.env.HTTPS_PROXY,
          https_proxy: process.env.https_proxy,
          NO_PROXY: process.env.NO_PROXY,
          no_proxy: process.env.no_proxy,
          GIT_ALLOW_PROTOCOL: local ? 'file' : 'https',
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    )
    return result.stdout.trim()
  } catch (error) {
    // Raw git diagnostics can include URLs, paths and account names.
    const {
      stderr = '',
      code,
      killed,
    } = error as { stderr?: string; code?: number | string; killed?: boolean }
    const fail = (message: string) => new Problem(422, message)
    if (killed || /timed out/i.test(stderr)) throw fail('Git 连接超时，请检查网络和代理后重试。')
    if (code === 'ENOENT') throw fail('找不到 Git 或本地副本目录，请检查 Git 安装和仓库路径。')
    if (args[0] === 'check-ref-format') throw fail('分支名格式无效，请填写完整的分支名。')
    if (args[0] === 'ls-remote' && code === 2)
      throw fail('仓库可访问，但未找到该分支。请核对分支名和大小写。')
    if (args[0] === 'merge-base') throw fail('提交不在当前分支历史中，无法登记或快进同步。')
    if (/SSL|certificate/i.test(stderr))
      throw fail('无法验证仓库的 HTTPS 证书，请检查服务端的证书和代理设置。')
    if (/resolve host|resolve proxy|failed to connect|connection reset|network is unreachable/i.test(stderr))
      throw fail('无法连接仓库服务器，请检查域名、网络和代理设置。')
    if (local) throw fail('无法读取本地 Git 仓库，请检查仓库目录和访问权限。')
    if (
      /authentication|could not read|repository not found|access denied|returned error: (401|403|404)/i.test(
        stderr,
      )
    )
      throw fail(
        github
          ? '无法访问此 GitHub 仓库。请核对地址和账号权限，并由管理员在服务端配置 GitHub 凭据后重试。'
          : '无法访问此仓库，请核对 HTTPS 地址和服务端 Git 凭据的读取权限。',
      )
    throw fail('Git 操作失败，请检查仓库和本地副本。原有绑定未更改。')
  }
}
async function validate(data: unknown) {
  const v = binding.parse(data)
  await git(['check-ref-format', '--branch', v.branch])
  const local = isAbsolute(v.source)
  if (local) {
    const path = await realpath(v.source).catch(() => null)
    const allowed = await Promise.all(
      [join(home, 'sources'), ...(process.env.VIBE_GIT_ROOTS || '').split(':').filter(Boolean)].map((p) =>
        realpath(p).catch(() => null),
      ),
    )
    check(
      path && allowed.some((p) => p && (path === p || path.startsWith(p + sep))),
      '请选择允许目录中的本地仓库',
      422,
    )
    v.source = path
    // Never execute commands in the user's source checkout.
  } else {
    const url = URL.parse(v.source)
    check(
      url?.protocol === 'https:' && !url.password && !url.username && !url.search && !url.hash,
      '请使用不含凭据的 HTTPS 地址或授权本地路径',
      422,
    )
    v.source = url.href
  }
  return v
}
export async function probe(data: unknown) {
  const { source, branch } = await validate(data)
  const out = await git(
    ['ls-remote', '--exit-code', '--heads', '--', source, 'refs/heads/' + branch],
    home,
    source,
  )
  return { source, branch, sha: out.split(/\s/)[0] }
}
export function directory(repo: Pick<Repo, 'dir'>) {
  return join(home, 'repos', repo.dir)
}
export async function download(data: unknown, dir = randomUUID()) {
  const info = await probe(data)
  const repo: Repo = { ...info, dir, updated: new Date().toISOString() }
  await mkdir(join(home, 'repos'), { recursive: true })
  const path = directory(repo)
  try {
    await git(
      ['clone', '--single-branch', '--no-local', '--branch', info.branch, '--', info.source, path],
      home,
      info.source,
    )
    repo.sha = await git(['rev-parse', 'HEAD'], path)
    repo.updated = new Date().toISOString()
    return repo
  } catch (e) {
    await rm(path, { recursive: true, force: true })
    throw e
  }
}
export async function sync(repo: Repo, dir = randomUUID()) {
  await validate(repo)
  const cwd = directory(repo)
  check(
    (await git(['remote', 'get-url', 'origin'], cwd)) === repo.source,
    '本地副本来源已变更，请重新绑定',
    409,
  )
  check(
    (await git(['branch', '--show-current'], cwd)) === repo.branch &&
      !(await git(['status', '--porcelain'], cwd)) &&
      (await git(['rev-parse', 'HEAD'], cwd)) === repo.sha,
    '本地分支或提交已变更，或存在未提交的改动，请先处理',
    409,
  )
  const staged = await download(repo, dir)
  try {
    await git(['merge-base', '--is-ancestor', repo.sha, staged.sha], directory(staged))
  } catch (error) {
    await rm(directory(staged), { recursive: true, force: true })
    throw error
  }
  if (staged.sha === repo.sha) {
    await rm(directory(staged), { recursive: true, force: true })
    return { ...repo, updated: staged.updated, bindingId: repo.bindingId || repo.dir }
  }
  return { ...staged, bindingId: repo.bindingId || repo.dir }
}
export async function commits(repo: Repo, filter = '') {
  const out = await git(
    [
      'log',
      '-100',
      '--format=%H%x09%as%x09%s',
      ...(filter ? ['--fixed-strings', '--grep=' + filter] : []),
      repo.sha,
      '--',
    ],
    directory(repo),
  )
  return out
    ? out.split('\n').map((row) => {
        const [sha, date, ...rest] = row.split('\t')
        return { sha, date, message: rest.join(' ') }
      })
    : []
}
export async function snapshot(repo: Repo, sha: string) {
  const cwd = directory(repo)
  await git(['merge-base', '--is-ancestor', sha, repo.sha], cwd)
  const message = await git(['log', '-1', '--format=%s', sha, '--'], cwd)
  return { sha, message, branch: repo.branch, repoId: repo.bindingId || repo.dir }
}
