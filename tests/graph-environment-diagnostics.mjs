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
  assert.equal((await graphRuntime(builtin, [])).command, process.execPath)
  const old = process.versions.electron
  const resources = process.resourcesPath
  try {
    process.versions.electron = 'test'
    process.resourcesPath = home
    const paths = [dirname(process.execPath)]
    await assert.rejects(graphRuntime(builtin, ['.', 'relative']), /DSH Node.js 未找到，本机 Node.js 未找到/)
    const fallback = await graphRuntime(builtin, paths)
    assert.equal(fallback.runtime, '本机 Node.js ' + process.versions.node)
    assert.equal(fallback.command, process.execPath)
    const broken = join(home, 'runtime/primary-runtime/dependencies/node/bin', process.platform === 'win32' ? 'node.exe' : 'node')
    await mkdir(dirname(broken), { recursive: true })
    await writeFile(broken, 'invalid executable')
    assert.equal((await graphRuntime(builtin, paths)).command, process.execPath)
    await assert.rejects(graphRuntime(builtin, []), /DSH Node.js 启动/)
    await writeFile(join(ua, 'dist/index.js'), 'changed')
    await fails(/摘要不匹配/)
  } finally {
    if (!old) delete process.versions.electron
    else process.versions.electron = old
    if (!resources) delete process.resourcesPath
    else process.resourcesPath = resources
  }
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
