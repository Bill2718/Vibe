import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

export const root = resolve(import.meta.dirname, '../..')
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
export const sums = (dir, files) => files.map((f) => hash(readFileSync(join(dir, f))) + '  ' + f + '\n').join('')
export const win = process.platform === 'win32'
export const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'bsdtar'
export const npm = (cwd, ...args) => {
  const cli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  if (win && !existsSync(cli)) throw Error('请安装带 npm 的 Node.js 官方 Windows x64 版本')
  return run(cwd, win ? process.execPath : 'npm', ...(win ? [cli] : []), ...args)
}
export function run(cwd, exe, ...args) {
  try {
    return execFileSync(exe, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, COPYFILE_DISABLE: '1', NODE_PATH: '', VIBE_PACKAGE_OUT: join(cwd, 'artifacts') },
    }).trim()
  } catch (e) {
    throw Error((e.stderr || e.stdout || e.message).toString().slice(-2000))
  }
}
export function install(dir, ...args) {
  npm(
    dir,
    'ci',
    '--prefer-offline',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
    '--fetch-retries=1',
    '--fetch-timeout=60000',
    ...args,
  )
}
export function files(dir, skip = () => false, prefix = '') {
  const items = []
  for (const d of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const name = prefix + d.name
    if (skip(name, d.name)) continue
    if (d.isDirectory()) items.push(...files(dir, skip, name + '/'))
    else if (d.isFile()) items.push(name)
    else throw Error('不支持链接或特殊文件 ' + name)
  }
  return items.sort()
}
const privateFile = /^(?:\.|node_modules$|vibe\.env$|.*\.(?:key|pem|pfx|sqlite|log|bak|zip)$)/i
const generated = /^web\/(editor-chunks(?:\/|$)|editor\.bundle\.)|^plugin\/vendor(?:\/|$)/
export function snapshot(dir, dist, plugin, skills) {
  function collect(copy) {
    const names = ['package.json', 'package-lock.json']
    const dirs = new Set()
    if (dist) names.push('scripts/package-zip.mjs')
    if (dist) for (const name of ['server', 'skills', 'editor', 'web', 'deploy']) dirs.add(name)
    if (skills) {
      dirs.add('skills')
      dirs.add('server')
      names.push('scripts/package-skills.mjs')
    }
    if (plugin) {
      dirs.add('plugin')
      names.push(
        'editor/templates.js',
        'editor/legacy.js',
        'server/snapshot.mjs',
        'docs/migrations.md',
        'docs/plugin-install.md',
        'docs/guide/enterprise-knowledge.md',
        'docs/guide/code-delivery.md',
        'docs/guide/testing.md',
        ...[
          'package-plugin.mjs',
          'package-zip.mjs',
          'install.command',
          'install.cmd',
          'install-desktop.mjs',
          'set-server.mjs',
          'check-desktop-package.mjs',
        ].map((n) => 'scripts/' + n),
      )
    }
    for (const folder of dirs) {
      for (const f of files(
        join(root, folder),
        (rel, n) => privateFile.test(n) || generated.test(folder + '/' + rel),
      )) {
        if (
          folder !== 'deploy' &&
          !/^(?:icons\/LICENSE|.+\.(?:[mc]?[jt]s|sql|md|ya?ml|css|html|svg|png|jpe?g|woff2?|ico|webp|json|gif|txt|wasm|map))$/i.test(
            f,
          )
        )
          throw Error('未识别资源，请核对文件类型 ' + folder + '/' + f)
        names.push(folder + '/' + f)
      }
    }
    const digests = {},
      seen = new Set()
    for (const name of [...new Set(names)].sort()) {
      const canonical = name.normalize().toLowerCase()
      if (seen.has(canonical)) throw Error('文件名冲突 ' + name)
      seen.add(canonical)
      let src = root
      for (const part of name.split('/')) {
        src = join(src, part)
        if (lstatSync(src).isSymbolicLink()) throw Error('不允许链接 ' + name)
      }
      const data = readFileSync(src)
      digests[name] = hash(data)
      if (copy) {
        mkdirSync(dirname(join(dir, name)), { recursive: true })
        writeFileSync(join(dir, name), data)
      }
    }
    return hash(JSON.stringify(digests))
  }
  const id = collect(true)
  if (id !== collect(false)) throw Error('快照期间文件已修改，请重新打包')
  return id
}

export function deployId(dir) {
  const path = join(dir, 'deploy')
  return hash(JSON.stringify(files(path, (_, n) => privateFile.test(n)).map((f) => [f, hash(lf(join(path, f)))])))
}

export function manifests(from, to) {
  mkdirSync(to, { recursive: true })
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(from, f), join(to, f))
}
