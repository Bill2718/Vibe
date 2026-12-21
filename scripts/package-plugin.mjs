import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  lstatSync,
  rmSync,
} from 'node:fs'
import { join, resolve, basename, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeZip } from './package-zip.mjs'
import { tmpdir } from 'node:os'

const root = fileURLToPath(new URL('../', import.meta.url))
const run = (cwd, program, ...args) => execFileSync(program, args, { cwd, encoding: 'utf8' }).trim()
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const sum = data => createHash('sha256').update(data).digest('hex')
const scratch = mkdtempSync(join(tmpdir(), 'vibe-pack-'))
const out = resolve(process.env.VIBE_PACKAGE_OUT || join(root, 'output', 'first-delivery'))
const name = 'Vibe-Plugin-' + read(join(root, 'plugin/package.json')).version + '-universal'
const stage = join(scratch, name)

function copy(from, to, filter) {
  cpSync(from, to, {
    recursive: true,
    filter: path => {
      if (basename(path) === '.DS_Store' || (filter && !filter(path))) return false
      if (lstatSync(path).isSymbolicLink()) throw Error('Unexpected runtime symlink: ' + path)
      return true
    },
  })
}

try {
  const sources = [
    'plugin',
    'editor/templates.js',
    'editor/legacy.js',
    'server/snapshot.mjs',
    'node_modules/typescript',
    'node_modules/yaml',
    'docs/migrations.md',
    'docs/guide/enterprise-knowledge.md',
    'docs/guide/code-delivery.md',
    'docs/guide/testing.md',
  ]
  for (const source of sources) {
    const from = join(root, source)
    copy(from, join(stage, source), path => {
      const rel = relative(from, path).split(sep).join('/')
      if (source === 'node_modules/typescript')
        return !rel || rel === 'lib' || rel === 'lib/typescript.js' || !rel.includes('/') && rel !== 'bin'
      if (source === 'plugin')
        return !['vendor', 'node_modules'].includes(rel.split('/')[0])
      return true
    })
  }
  for (const script of ['install-desktop.mjs', 'check-desktop-package.mjs', 'set-server.mjs'])
    copy(join(root, 'scripts', script), join(stage, script))
  writeFileSync(join(stage, 'README.md'), readFileSync(join(root, 'docs/plugin-install.md'), 'utf8').replaceAll('](guide/', '](docs/guide/').replaceAll('](migrations.md)', '](docs/migrations.md)'))
  writeFileSync(join(stage, 'install.command'), readFileSync(join(root, 'scripts/install.command'), 'utf8').replaceAll('\r\n','\n'), { mode: 0o755 })
  writeFileSync(join(stage, 'set-server.cmd'), '@echo off\r\nchcp 65001 >nul\r\ncall "%~dp0install.cmd" --set-server\r\nif not errorlevel 1 pause\r\n')
  writeFileSync(join(stage, 'install.cmd'), readFileSync(join(root, 'scripts/install.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'))
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ type: 'module', private: true }))

  const files = {}
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else files[relative(stage, path).split(sep).join('/')] = sum(readFileSync(path))
    }
  }
  walk(stage)
  writeFileSync(join(stage, 'manifest.json'), JSON.stringify({ files }, null, 2))
  run(stage, 'node', '--input-type=module', '-e',
    "await import('./plugin/host.mjs');await import('./plugin/session.mjs')")
  run(stage, 'node', 'check-desktop-package.mjs')
  mkdirSync(out, { recursive: true })
  const zip = join(out, name + '.zip')
  const entries = new Map([...Object.keys(files), 'manifest.json'].map(rel => [
    name + '/' + rel, { file: join(stage, rel), mode: rel === 'install.command' ? 0o755 : 0o644 },
  ]))
  await writeZip(join(scratch, name + '.zip'), entries)
  copy(join(scratch, name + '.zip'), zip)
  writeFileSync(zip + '.sha256', sum(readFileSync(zip)) + '  ' + basename(zip) + '\n')
  console.log(zip)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
