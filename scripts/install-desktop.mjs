// Run from the extracted distribution, after closing DSH.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const plugin = fileURLToPath(new URL('./plugin', import.meta.url))
const ua = join(plugin, 'vendor', 'ua')
const { platforms, files } = JSON.parse(readFileSync(join(ua, 'manifest.json')))
if (!platforms.includes(process.platform + '-' + process.arch)) throw Error('当前平台未包含在此包中')
for (const [path, digest] of Object.entries(files)) {
  if (createHash('sha256').update(readFileSync(join(ua, path))).digest('hex') !== digest)
    throw Error('文件校验失败，请完整解压插件包')
}
await import('./plugin/host.mjs')
await import('./plugin/session.mjs')
await import('./plugin/vendor/ua/dist/index.js')
const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop')
const config = join(home, 'package.json')
const lock = join(home, 'pnpm-lock.yaml')
const original = existsSync(config) && readFileSync(config, 'utf8')
const profile = original && JSON.parse(original)
const bundles = profile?.dsh?.profile?.bundles
if (!Array.isArray(bundles) || !bundles.includes('@deepseek-ai/dsh-web-app'))
  throw Error('请先启动一次 DSH 桌面版，进入工作区后完全退出，再安装插件')
const name = '@vibe/workbench'
const scope = join(home, 'node_modules', '@vibe')
const target = join(scope, 'workbench')
const previous = lstatSync(target, { throwIfNoEntry: false })
if (previous && !previous.isSymbolicLink()) throw Error('已有非链接安装，请先核对原安装目录')
const spec = 'link:' + plugin.replaceAll('\\', '/')
profile.dependencies ??= {}
profile.dependencies[name] = spec
if (!bundles.includes(name)) bundles.push(name)
const updates = [[config, original, JSON.stringify(profile, null, 2) + '\n']]
if (existsSync(lock)) {
  const { parseDocument } = createRequire(join(ua, 'package.json'))('yaml')
  const before = readFileSync(lock, 'utf8')
  const doc = parseDocument(before)
  if (doc.errors.length || !doc.hasIn(['importers', '.'])) throw Error('无法安全更新 DSH 锁文件')
  doc.setIn(['importers', '.', 'dependencies', name], {
    specifier: spec, version: 'link:' + relative(home, plugin).replaceAll('\\', '/'),
  })
  updates.push([lock, before, doc.toString()])
}
const id = randomUUID()
mkdirSync(scope, { recursive: true })
const temp = target + '.' + id
symlinkSync(plugin, temp, process.platform === 'win32' ? 'junction' : 'dir')
const changed = []
let moved = false
try {
  for (const [file, before, after] of updates) {
    if (before === after) continue
    writeFileSync(file + '.' + id + '.bak', before, { mode: 0o600, flag: 'wx' })
    writeFileSync(file + '.' + id, after, { mode: 0o600, flag: 'wx' })
    renameSync(file + '.' + id, file)
    changed.push(file)
  }
  if (previous) {
    renameSync(target, temp + '.old')
    moved = true
  }
  renameSync(temp, target)
} catch (error) {
  if (moved) renameSync(temp + '.old', target)
  for (const file of changed) renameSync(file + '.' + id + '.bak', file)
  unlinkSync(temp)
  throw error
}
if (moved) unlinkSync(temp + '.old')
console.log('Vibe 已安装，请保留解压目录并启动 DSH。', home)
