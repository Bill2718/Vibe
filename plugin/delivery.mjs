import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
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
  const credentials = args.some((arg) => arg.startsWith('https://github.com/'))
    ? ['-c', 'credential.https://github.com.helper=!gh auth git-credential']
    : []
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
        ...credentials,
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

export async function prepareDelivery({ target, session, user, sid, recordId, action, home, fixtures }) {
  check(['push', 'verify'].includes(action), '未知交付操作', 400)
  const endpoint = 'systems/' + sid + '/delivery/' + recordId
  const call = (body) => requestVibe(target.origin, session, user, endpoint, body)
  const delivery = await call()
  const { repo, sha, branch } = delivery
  check(delivery[action === 'push' ? 'canPush' : 'canVerify'], '需要相应岗位及源码授权', 403)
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
    check(current.canPush && current.repo?.bindingId === repo.bindingId, '仓库权限或绑定已变化')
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
  const parent = join(home, 'test-delivery', String(user), String(sid))
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const path = await mkdtemp(join(parent, recordId + '-'))
  try {
    await git(path, 'init', '--quiet')
    await git(path, 'fetch', '--no-tags', '--no-recurse-submodules', '--', source, ref)
    check((await git(path, 'rev-parse', 'FETCH_HEAD')) === sha, '交付分支已发生变化，请核对登记提交')
    await git(path, 'checkout', '--quiet', '--detach', sha)
    await call({ action, sha })
    return { path, sha, branch }
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    if (error.status) throw error
    throw Object.assign(new Error('无法获取测试提交，请检查 Git 读权限与交付分支'), { status: 409 })
  }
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
    const result = await prepareDelivery(options)
    res
      .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(result))
  } catch (error) {
    res
      .writeHead(error.status || 502, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify({ error: error.status ? error.message : '本机交付操作失败' }))
  }
}
