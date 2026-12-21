import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { writeZip } from './package-zip.mjs'
import { files, hash, install, manifests, root, sums } from './windows-pack/common.mjs'
import { base, baseName, prepare } from './windows-pack/dist.mjs'

const prefix = 'Vibe-Windows-Toolkit-' + base.id
const out = resolve(process.env.VIBE_PACKAGE_OUT || join(root, 'output', prefix))
mkdirSync(out, { recursive: true })
const temp = mkdtempSync(join(out, '.pack-'))
try {
  const kit = join(root, 'scripts/windows-pack')
  const zip = resolve(process.argv[2] || join(root, '.local/windows-pack', base.id, baseName))
  prepare(join(temp, 'check'), root, zip)
  const tool = join(temp, 'tools')
  manifests(kit, tool)
  install(tool, '--omit=dev', '--no-bin-links')
  const entries = new Map(),
    manifest = {}
  function add(name, file, payload = true) {
    if (payload) manifest[name] = hash(readFileSync(file))
    entries.set(prefix + '/' + (payload ? 'payload/' : '') + name, { file, compress: !name.endsWith('.zip') })
  }
  for (const name of [
    'build.cmd',
    'build-dist.cmd',
    'scripts/package-windows.mjs',
    'scripts/package-zip.mjs',
    'scripts/package-plugin.mjs',
    ...files(kit, (_, n) => n === 'node_modules' || n.startsWith('.')).map((n) => 'scripts/windows-pack/' + n),
  ])
    add(name, join(root, name))
  const local = '.local/windows-pack/' + base.id + '/'
  add(local + baseName, zip)
  for (const f of files(tool)) add(local + 'tools/' + f, join(tool, f))
  writeFileSync(join(temp, 'install.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(
    join(temp, 'setup.cmd'),
    '@echo off\r\npushd "%~dp0" || exit /b 1\r\nchcp 65001 >nul\r\nnode setup.mjs %*\r\nset "rc=%errorlevel%"\r\npopd\r\npause\r\nexit /b %rc%\r\n',
  )
  for (const f of ['setup.cmd', 'install.json']) add(f, join(temp, f), false)
  add('setup.mjs', join(kit, 'setup.mjs'), false)
  add('README.md', join(root, 'docs/windows-dist.md'), false)
  await writeZip(join(out, prefix + '.zip'), entries)
  writeFileSync(join(out, prefix + '.zip.sha256'), sums(out, [prefix + '.zip']))
  console.log(join(out, prefix + '.zip'))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
