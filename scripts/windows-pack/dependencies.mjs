import { existsSync } from 'node:fs'
import { join, posix } from 'node:path'
import { files, install, json, manifests } from './common.mjs'

export function checkLock(lock) {
  if (lock.lockfileVersion !== 3 || !lock.packages) throw Error('请使用 npm v3 格式锁文件')
  for (const [path, p] of Object.entries(lock.packages)) {
    if (!path) continue
    if (
      !/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(path) ||
      path.split('/').some((n) => n === '.' || n === '..') ||
      p.link ||
      !p.integrity ||
      !/^https?:\/\//.test(p.resolved) ||
      new URL(p.resolved).username ||
      new URL(p.resolved).password
    )
      throw Error('仅支持 npm 源且有完整性摘要的依赖 ' + path)
  }
}

function permits(values, wanted) {
  return (
    !values ||
    (!values.includes('!' + wanted) &&
      (values.every((v) => v.startsWith('!')) || values.includes(wanted) || values.includes('any')))
  )
}
export function linuxDependencies(source, target, baseLock) {
  manifests(source, target)
  const lock = json(join(target, 'package-lock.json')).packages
  install(target, '--os=linux', '--cpu=x64', '--libc=glibc', '--omit=dev', '--include=optional', '--no-bin-links')
  const actual = json(join(target, 'node_modules/.package-lock.json')).packages
  const links = new Map(),
    executables = new Set(),
    changes = []
  for (const [path, p] of Object.entries(lock)) {
    if (!path || p.dev) continue
    const supported = permits(p.os, 'linux') && permits(p.cpu, 'x64') && permits(p.libc, 'glibc')
    if (!supported && p.optional && !actual[path]) continue
    if (!supported || actual[path]?.integrity !== p.integrity || actual[path]?.version !== p.version)
      throw Error('Linux x64 依赖缺失或不匹配 ' + path + '@' + p.version)
    const info = json(join(target, path, 'package.json'))
    const trusted = path === 'node_modules/esbuild' && baseLock[path]?.integrity === p.integrity
    if (
      !trusted &&
      (p.hasInstallScript ||
        ['preinstall', 'install', 'postinstall'].some((k) => info.scripts?.[k]) ||
        existsSync(join(target, path, 'binding.gyp')))
    )
      throw Error('需额外验证安装脚本或原生模块 ' + path + '@' + p.version)
    if (baseLock[path]?.integrity !== p.integrity) changes.push(path + '@' + p.version)
    for (const [name, rel] of Object.entries(p.bin || {})) {
      const binary = posix.join(path, rel)
      if (
        rel.includes('\\') ||
        !/^[\w.-]+$/.test(name) ||
        /^\.+$/.test(name) ||
        !binary.startsWith(path + '/') ||
        !existsSync(join(target, binary))
      )
        throw Error('无效 Linux 命令 ' + binary)
      const bin = path.slice(0, path.lastIndexOf('node_modules/')) + 'node_modules/.bin'
      if (links.has(bin + '/' + name)) throw Error('命令冲突 ' + name)
      links.set(bin + '/' + name, posix.relative(bin, binary))
      executables.add(binary)
    }
  }
  for (const path of Object.keys(actual)) if (!lock[path] || lock[path].dev) throw Error('非生产依赖 ' + path)
  for (const [path, p] of Object.entries(baseLock))
    if (path && !p.dev && (!lock[path] || lock[path].dev) && permits(p.os, 'linux') && permits(p.cpu, 'x64'))
      changes.push('-' + path)
  const elf = 'node_modules/@esbuild/linux-x64/bin/esbuild'
  if (actual['node_modules/esbuild']) {
    if (actual['node_modules/@esbuild/linux-x64']?.integrity !== baseLock['node_modules/@esbuild/linux-x64'].integrity)
      throw Error('需要验证 Linux esbuild 版本')
    executables.add(elf)
  }
  const paths = files(join(target, 'node_modules')).map((f) => 'node_modules/' + f)
  for (const path of paths) {
    if (path === elf) continue
    if (/\.(node|dll|exe|dylib|so(\.\d+)*)$/i.test(path)) throw Error('需验证原生文件 ' + path)
  }
  return { paths, links, executables, changes }
}
