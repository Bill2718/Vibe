// Run beside install-desktop.mjs in an extracted package. No active user profile is changed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktopNode } from './plugin/desktop-node.mjs'

const root = mkdtempSync(join(tmpdir(), 'Vibe 安装-'))
try {
  const cwd = import.meta.dirname
  const env = { ...process.env, DSH_HOME: root, npm_config_offline: 'true',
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
  assert.ok(!existsSync(join(cwd, 'plugin', 'vendor', 'ua')))
  const { installSkills } = await import('./plugin/skill-provider.mjs')
  let provider
  installSkills({skills: {registerProvider: factory => { provider = factory() }}})
  const entries = await provider.list()
  assert.equal(entries.length, 5)
  for (const skill of ['design', 'detailed-design', 'development', 'requirement', 'testing']) {
    const entry = entries.find(e => e.name === 'vibe-' + skill)
    assert.equal(entry?.provider, 'vibe-workbench')
    assert.ok((await provider.get(entry)).content.trim())
    assert.ok(existsSync(join(cwd, 'plugin', 'skills', 'vibe-' + skill, 'SKILL.md')))
  }
  assert.ok(existsSync(join(cwd, 'docs', 'guide', 'enterprise-knowledge.md')))
  assert.ok(!existsSync(join(cwd, 'docs', 'graph-worker.md')))
  const ts = await import('typescript')
  assert.equal(ts.default.createSourceFile('sample.ts', 'const x = 1', ts.default.ScriptTarget.ESNext).statements.length, 1)
  const nodeRoot = join(root, 'runtime/primary-runtime/dependencies/node')
  mkdirSync(join(nodeRoot, 'bin'), { recursive: true })
  for (const [platform, file] of [['darwin', 'bin/node'], ['win32', 'bin/node.exe'], ['win32', 'node.exe']]) {
    writeFileSync(join(nodeRoot, file), '')
    assert.equal(desktopNode(root, platform), join(nodeRoot, file))
  }
  console.log('PASS', process.platform, process.arch, 'install, upgrade, bundled skills and runtime dependencies')
} finally {
  rmSync(root, { recursive: true, force: true })
}
