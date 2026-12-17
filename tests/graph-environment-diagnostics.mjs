import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const home = await mkdtemp(join(tmpdir(), 'vibe-diagnostics-'))
try {
  const plugin = join(home, 'plugin')
  await cp(new URL('../plugin/', import.meta.url), plugin, { recursive: true })
  const { inspectEnvironment } = await import(pathToFileURL(join(plugin, 'graph-environment.mjs')))
  const ua = join(plugin, 'vendor', 'ua')
  await mkdir(ua, { recursive: true })
  const manifest = join(ua, 'manifest.json')
  async function fails(pattern) {
    const result = await inspectEnvironment(home, 1, {}, [])
    assert.equal(result.ready, false)
    assert.match(result.checks[0].detail, pattern)
    assert.ok(!result.checks[0].detail.includes(home))
  }
  await fails(/缺少 vendor/)
  await writeFile(manifest, '{')
  await fails(/格式无效/)
  await writeFile(manifest, '{"platforms":[]}')
  await fails(/不支持 DSH/)
  const { graphRuntime, readGraphWorkerConfig } = await import(pathToFileURL(join(plugin, 'graph-build.mjs')))
  const files = {}
  for (const file of ['dist/index.js', 'packages/core/dist/index.js']) {
    await mkdir(dirname(join(ua, file)), { recursive: true })
    await writeFile(join(ua, file), '')
    files[file] = createHash('sha256').update('').digest('hex')
  }
  await writeFile(manifest, JSON.stringify({ platforms: [process.platform + '-' + process.arch], files }))
  const builtin = await readGraphWorkerConfig(home)
  await assert.rejects(graphRuntime(builtin, []), /本机 Node.js 未找到/)
  const entry = join(ua, 'dist/index.js')
  const invalid = "throw Object.assign(new Error('private diagnostic'), { code: 'ERR_MODULE_NOT_FOUND' })"
  await writeFile(entry, invalid)
  const brokenFiles = { ...files, 'dist/index.js': createHash('sha256').update(invalid).digest('hex') }
  await writeFile(manifest, JSON.stringify({ platforms: [process.platform + '-' + process.arch], files: brokenFiles }))
  await fails(/UA 入口加载失败 ERR_MODULE_NOT_FOUND/)
  await writeFile(entry, '')
  await writeFile(manifest, JSON.stringify({ platforms: [process.platform + '-' + process.arch], files }))
  const paths = [dirname(process.execPath)]
  await assert.rejects(graphRuntime(builtin, ['.', 'relative']), /本机 Node.js 未找到/)
  const local = await graphRuntime(builtin, paths)
  assert.equal(local.runtime, '本机 Node.js ' + process.versions.node)
  assert.equal(local.command, process.execPath)
  const bundled = join(home, 'runtime/primary-runtime/dependencies/node/bin')
  await mkdir(bundled, { recursive: true })
  const executable = process.platform === 'win32' ? 'node.exe' : 'node'
  await writeFile(join(bundled, executable), 'invalid executable')
  await assert.rejects(graphRuntime(builtin, [bundled]), /本机 Node.js 未找到/)
  await writeFile(join(home, executable), 'invalid executable')
  await assert.rejects(graphRuntime(builtin, [home]), /启动或执行失败/)
  assert.equal((await graphRuntime(builtin, [home, ...paths])).command, process.execPath)
  if (process.platform !== 'win32') {
    const legacy = join(home, 'legacy')
    await mkdir(legacy)
    await writeFile(join(legacy, 'node'), '#!/bin/sh\necho VIBE_NODE 22.1.0 x64 OLD\n', { mode: 0o700 })
    await assert.rejects(graphRuntime(builtin, [legacy]), /22.1.0 .*版本过低/)
    assert.equal((await graphRuntime(builtin, [legacy, ...paths])).command, process.execPath)
  }
  await writeFile(join(ua, 'dist/index.js'), 'changed')
  await fails(/摘要不匹配/)
  const config = join(home, 'graph-worker.json')
  await writeFile(config, '{', { mode: 0o600 })
  await fails(/graph-worker.json/)
  if (process.platform !== 'win32') {
    await writeFile(config, JSON.stringify({ command: process.execPath, args: [], systems: [2] }))
    await fails(/未包含当前系统/)
  }
  console.log('PASS graph environment diagnostics')
} finally {
  await rm(home, { recursive: true, force: true })
}
