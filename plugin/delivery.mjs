import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readdir, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { requestVibe } from './vibe-record.mjs'
import { operate } from './local-git.mjs'

const run = promisify(execFile)
const check = (value, message, status = 409) => {
  if (!value) throw Object.assign(new Error(message), { status })
}
const shaPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const bindingPattern = /^[a-f0-9-]{36}$/
const git = async (cwd, ...args) => {
  return (
    await run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'submodule.recurse=false',
        ...args,
      ],
      {
        cwd,
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false' },
      },
    )
  ).stdout.trim()
}

export async function prepareDelivery({ target, session, user, sid, recordId, action, home, fixtures, workspace: selectedWorkspace, fallback = false, recheck = false }) {
  check(['push', 'verify'].includes(action), '未知交付操作', 400)
  const endpoint = 'systems/' + sid + '/delivery/' + recordId
  const call = (body) => requestVibe(target.origin, session, user, endpoint, body)
  const delivery = await call()
  const { repo, sha, branch } = delivery
  check(delivery[action === 'push' ? 'canPush' : 'canVerify'], '需要相应岗位权限', 403)
  check(
    repo &&
      bindingPattern.test(repo.bindingId) &&
      shaPattern.test(sha) &&
      branch === 'vibe-delivery/' + repo.bindingId + '/' + recordId,
    '交付资料无效',
  )
  const url = new URL(repo.source)
  check(
    ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    '仓库地址无效',
  )
  let source = repo.source
  if (fixtures) {
    const match = /^https?:\/\/fixture\.invalid\/([a-zA-Z0-9_-]+)$/.exec(source)
    check(match, '测试环境不访问外部仓库', 422)
    source = join(fixtures, match[1])
  }
  const ref = 'refs/heads/' + branch
  if (action === 'push') {
    const local = await operate({
      target,
      session,
      user,
      sid,
      home,
      fixtures,
      action: 'status',
      body: { bindingId: repo.bindingId },
    })
    const parent = join(home, 'development', String(user), String(sid))
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => [])
    const candidates = [
      ...(local.path ? [local.path] : []),
      ...entries.filter((entry) => entry.isDirectory()).map((entry) => join(parent, entry.name)),
    ]
    let workspace
    for (const candidate of candidates) {
      if ((await git(candidate, 'cat-file', '-t', sha).catch(() => null)) === 'commit') {
        workspace = candidate
        break
      }
    }
    check(workspace, '本机没有登记的提交，请在完成开发的电脑上交付')
    const current = await call()
    check(current.canPush && current.repo?.bindingId === repo.bindingId && current.repo?.source === repo.source && current.sha === sha && current.branch === branch, '岗位权限或仓库绑定已变化')
    try {
      const previous = await git(workspace, 'ls-remote', '--', source, ref)
      check(!previous || previous === sha + '\t' + ref, '远端交付分支已存在且指向其他提交')
      if (!previous)
        await git(
          workspace,
          'push',
          '--no-follow-tags',
          '--force-with-lease=' + ref + ':',
          '--',
          source,
          sha + ':' + ref,
        )
      check(
        (await git(workspace, 'ls-remote', '--exit-code', '--', source, ref)) === sha + '\t' + ref,
        '远端交付分支与登记提交不一致',
      )
    } catch (error) {
      if (error.status) throw error
      throw Object.assign(new Error('推送交付分支失败，请检查个人 Git 写权限与远端分支'), { status: 409 })
    }
    await call({ action, sha })
    return { sha, branch }
  }
  check(['pushed', 'verified'].includes(delivery.status), '开发代码尚未交付测试')
  const local = selectedWorkspace ? { path: selectedWorkspace } : await operate({
    target, session, user, sid, home, fixtures, action: 'status', body: { bindingId: repo.bindingId },
  }).catch(error => {
    if (error.status === 401 || error.status === 403) throw error
    return { error: error.message }
  })
  const verifyRemote = async (cwd) => {
    check((await git(cwd, 'ls-remote', '--exit-code', '--', source, ref)) === sha + '\t' + ref,
      '远端交付分支与登记提交不一致')
  }
  const verifyLocal = async (path) => {
    check(await realpath(await git(path, 'rev-parse', '--show-toplevel')) === await realpath(path),
      '本地测试目录不是目标 Git 工作区')
    const normalize = value => value.replace(/\/+$/, '').replace(/\.git$/, '')
    const origin = await git(path, 'config', '--get', 'remote.origin.url')
    check(origin === source || (/^https?:\/\//.test(origin) && /^https?:\/\//.test(source) && normalize(origin) === normalize(source)),
      '本地测试仓库身份与登记仓库不符')
    const actual = await git(path, 'rev-parse', 'HEAD')
    check(actual === sha, '测试目录版本不符：目标 ' + sha + '，实际 ' + actual)
    check(!await git(path, 'status', '--porcelain', '--untracked-files=all'), '测试目录有未提交修改')
  }
  const confirm = async () => {
    const current = await call()
    check(current.canVerify && current.repo?.bindingId === repo.bindingId && current.repo?.source === repo.source &&
      current.sha === sha && current.branch === branch && ['pushed', 'verified'].includes(current.status),
      '交付版本或岗位权限已变化')
    if (!recheck) await call({ action, sha })
  }
  let localError
  if (local.path) {
    try {
      await verifyLocal(local.path)
      await verifyRemote(local.path)
      await verifyLocal(local.path)
    } catch (error) {
      localError = error.status ? error.message : '无法核验本地测试目录或远端交付分支'
    }
    if (!localError) {
      await confirm()
      return { path: await realpath(local.path), sha, branch, reused: true }
    }
  }
  check(!recheck && fallback, (localError || local.error || '本机未关联测试仓库') +
    '。请更新或选择正确目录，或明确确认使用隔离副本')
  const parent = join(home, 'test-delivery', String(user), String(sid))
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const path = await mkdtemp(join(parent, recordId + '-'))
  try {
    await git(path, 'init', '--quiet')
    await git(path, 'remote', 'add', 'origin', source)
    await git(path, 'fetch', '--no-tags', '--no-recurse-submodules', '--', source, ref)
    check((await git(path, 'rev-parse', 'FETCH_HEAD')) === sha, '交付分支已发生变化，请核对登记提交')
    await git(path, 'checkout', '--quiet', '--detach', sha)
    await verifyLocal(path)
    await verifyRemote(path)
    await confirm()
    return { path: await realpath(path), sha, branch, reused: false }
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    if (error.status) throw error
    throw Object.assign(new Error('无法获取测试提交，请检查 Git 读权限与交付分支'), { status: 409 })
  }
}

// Do not block subsequent tools merely because a test wrote build artifacts.
// Full cleanliness, remote reference and permissions are rechecked on report.
export async function checkTestHead(path, sha) {
  check(path && (await realpath(path)) === path && (await git(path, 'rev-parse', 'HEAD')) === sha,
    '测试目录或版本变化，请重新核验交付')
}

export async function checkDeliveryWorkspace(options) {
  check(options.workspace, '缺少已核验的测试目录')
  return prepareDelivery({ ...options, action: 'verify', fallback: false, recheck: true })
}

export async function handleDelivery(req, res, options) {
  try {
    check(
      req.method === 'POST' &&
        req.headers['x-vibe'] === '1' &&
        req.headers['content-type']?.split(';')[0] === 'application/json',
      '请求来源无效',
      403,
    )
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      check(raw.length <= 4096, '请求过长', 413)
    }
    const body = JSON.parse(raw)
    check(options.action !== 'push' || body?.confirm === true, '请确认推送至独立交付分支', 400)
    const result = await prepareDelivery({ ...options, fallback: options.action === 'verify' && body?.isolated === true })
    res
      .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(result))
  } catch (error) {
    res
      .writeHead(error.status || 502, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify({ error: error.status ? error.message : '本机交付操作失败' }))
  }
}
