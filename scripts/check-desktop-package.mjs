// Run beside install-desktop.mjs in an extracted package. No active user profile is changed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { graphRuntime, readGraphWorkerConfig } from './plugin/graph-build.mjs'
import { inspectEnvironment } from './plugin/graph-environment.mjs'
import { desktopNode } from './plugin/desktop-node.mjs'
import { dshCommand } from './plugin/dsh-command.mjs'

const root = mkdtempSync(join(tmpdir(), 'Vibe 安装-'))
try {
  const cwd = import.meta.dirname
  const env = { ...process.env, DSH_HOME: root, UA_NO_UPDATE_CHECK: '1', npm_config_offline: 'true',
    npm_config_registry: 'http://127.0.0.1:1', npm_config_cache: join(root, 'cache') }
  const home = join(root, 'profiles', 'desktop')
  mkdirSync(home, { recursive: true })
  const installer = () => execFileSync(process.execPath, ['install-desktop.mjs'], { cwd, env, stdio: 'pipe' })
  assert.throws(installer, /DSH/)
  const manifest = join(home, 'package.json')
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'other']
  writeFileSync(manifest, JSON.stringify({ dependencies: {other: '1.2.3'}, dsh: { profile: { bundles } } }))
  const lock = join(home, 'pnpm-lock.yaml')
  writeFileSync(lock, "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      other: { version: 1.2.3 }\n")
  installer()
  installer()
  const profile = JSON.parse(readFileSync(manifest))
  assert.deepEqual(profile.dsh.profile.bundles, [...bundles, '@vibe/workbench'])
  assert.equal(profile.dependencies.other, '1.2.3')
  assert.match(readFileSync(lock, 'utf8'), /1\.2\.3/)
  assert.equal(realpathSync(join(home, 'node_modules/@vibe/workbench')), realpathSync(join(cwd, 'plugin')))
  const config = await readGraphWorkerConfig(home)
  assert.ok(config.builtin)
  assert.equal((await graphRuntime(config)).command, process.execPath)
  const nodeRoot = join(root, 'runtime/primary-runtime/dependencies/node')
  mkdirSync(join(nodeRoot, 'bin'), { recursive: true })
  for (const [platform, file] of [['darwin', 'bin/node'], ['win32', 'bin/node.exe'], ['win32', 'node.exe']]) {
    writeFileSync(join(nodeRoot, file), '')
    assert.equal(desktopNode(root, platform), join(nodeRoot, file))
  }
  const ua = config.args[1]
  const { checks } = await inspectEnvironment(home, 1, {}, [])
  assert.deepEqual(checks.slice(0, 2), [{ name: '建库引擎', ok: true }, { name: 'UA 加载', ok: true, detail: 'DSH Node.js ' + process.versions.node }])
  // UA uses web-tree-sitter. Hardened DSH builds reject dlopen of foreign
  // native addons, so exercise the exact parser path used during indexing.
  const { TreeSitterPlugin, builtinLanguageConfigs } = await import('./plugin/vendor/ua/packages/core/dist/index.js')
  const parser = new TreeSitterPlugin(builtinLanguageConfigs)
  await parser.init()
  for (const ext of ['ts','tsx','js','py','go','rs','java','rb','php','swift','kt','scala','c','cpp','dart','cs']) {
    assert.equal(parser.analyzeFileStrict('sample.' + ext, '\n').status, 'succeeded', ext)
  }
  const parsed = parser.analyzeFile('example.ts', 'function add(x: number, y: number) { return x + y }')
  assert.equal(parsed.functions[0].name, 'add')
  const bin = join(root, 'node_modules/@deepseek-ai/dsh/lib')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(root, 'dsh.cmd'), '')
  writeFileSync(join(bin, 'bin.js'), '')
  const args = ['--profile', 'headless', 'a & b | %x%']
  assert.deepEqual(dshCommand(args, 'win32', [root]), ['node', [join(bin, 'bin.js'), ...args]])
  const source = join(root, 'source')
  mkdirSync(source)
  writeFileSync(join(source, 'index.js'), 'export const hello = 1')
  writeFileSync(join(source, 'model.glb'), Buffer.alloc(64))
  execFileSync(process.execPath, [join(ua, 'skills/understand/scan-project.mjs'), source,
    join(root, 'scan.json'), '--exclude-analysis-data', '--exclude', '**/*.glb,**/*.blend,dist/**'], { cwd, env })
  assert.equal(JSON.parse(readFileSync(join(root, 'scan.json'))).totalFiles, 1)
  console.log('PASS', process.platform, process.arch, 'install, upgrade, UA WASM parsers and scan')
} finally {
  rmSync(root, { recursive: true, force: true })
}
