import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  writeFileSync,
  lstatSync,
  rmSync,
} from 'node:fs'
import { join, resolve, dirname, basename, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
const root = fileURLToPath(new URL('../', import.meta.url))
const commit = '2725787e5aa0e0a403211d26462c9d2e09428577'
const platforms = ['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64', 'linux-x64']
const run = (cwd, program, ...args) => execFileSync(program, args, { cwd, encoding: 'utf8' }).trim()
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const sum = (data) => createHash('sha256').update(data).digest('hex')
const scratch = mkdtempSync(join(tmpdir(), 'vibe-pack-'))
const repo = resolve(process.env.VIBE_UA_SOURCE || join(scratch, 'upstream'))
const out = resolve(process.env.VIBE_PACKAGE_OUT || join(root, 'output', 'first-delivery'))
const name = 'Vibe-Plugin-' + read(join(root, 'plugin/package.json')).version + '-universal'
const stage = join(scratch, name)
const src = join(repo, 'understand-anything-plugin'),
  dest = join(stage, 'plugin', 'vendor', 'ua')
const copy = (from, to, filter) =>
  cpSync(from, to, {
    recursive: true,
    filter: (path) => {
      if (basename(path) === '.DS_Store' || (filter && !filter(path))) return false
      if (lstatSync(path).isSymbolicLink()) throw Error('Unexpected runtime symlink: ' + path)
      return true
    },
  })
const licenses = []
const copied = new Map()
function dependency(parent, name, optional = false, base = dest) {
  const candidates = [
    join(parent, 'node_modules', name),
    join(dirname(parent), name),
    join(dirname(parent), '..', name),
  ]
  const path = candidates.find((p) => existsSync(join(p, 'package.json')))
  if (!path) {
    if (optional) return
    throw Error('Missing runtime dependency: ' + name)
  }
  const dir = realpathSync(path)
  const pkg = read(join(dir, 'package.json'))
  if (copied.get(name) === pkg.version) return
  const target = join(copied.has(name) ? base : dest, 'node_modules', name)
  licenses.push({
    name: pkg.name,
    version: pkg.version,
    license: pkg.license ?? (name === '@understand-anything/core' ? 'MIT' : 'see package'),
    path: relative(dest, target),
  })
  copied.set(relative(dest, target).slice('node_modules/'.length), pkg.version)
  if (name === '@understand-anything/core') {
    copy(join(dir, 'dist'), join(target, 'dist'))
    copy(join(dir, 'package.json'), join(target, 'package.json'))
  } else
    copy(dir, target, (p) => {
      const rel = relative(dir, p)
      if (/^(node_modules|\.git|\.github|test|tests|examples)(\/|$)/.test(rel)) return false
      if (rel.startsWith('prebuilds/') && !platforms.includes(rel.split('/')[1])) return false
      if (
        name.includes('tree-sitter') &&
        (/\.(cc|c|o|h|a)$/.test(rel) || rel.startsWith('build/Release/obj.target'))
      )
        return false
      return true
    })
  for (const child of Object.keys(pkg.dependencies ?? {})) dependency(dir, child, false, target)
  for (const child of Object.keys(pkg.peerDependencies ?? {})) dependency(dir, child, true, target)
}
try {
  if (!process.env.VIBE_UA_SOURCE) {
    run(scratch, 'git', 'init', '-q', repo)
    run(repo, 'git', 'fetch', '--depth=1', 'https://github.com/KnowifyLab/Understand-Anything.git', commit)
    run(repo, 'git', 'checkout', '-q', '--detach', commit)
  }
  if (
    run(repo, 'git', 'rev-parse', 'HEAD') !== commit ||
    run(repo, 'git', 'status', '--porcelain', '--untracked-files=no')
  )
    throw Error('Expected clean pinned UA checkout')
  if (!process.env.VIBE_UA_SOURCE || !existsSync(join(src, 'dist/index.js'))) {
    run(repo, 'pnpm', 'install', '--frozen-lockfile', '--filter', '@understand-anything/skill...')
    for (const pkg of ['core', 'skill']) run(repo, 'pnpm', '--filter', '@understand-anything/' + pkg, 'build')
  }
  for (const f of [
    'plugin',
    'editor/templates.js',
    'editor/legacy.js',
    'server/snapshot.mjs',
    'node_modules/typescript',
    'docs/graph-worker.md',
    'docs/guide/code-delivery.md',
    'docs/guide/testing.md',
  ])
    copy(
      join(root, f),
      join(stage, f),
      (p) => !p.startsWith(join(root, 'plugin/vendor')) && !p.startsWith(join(root, 'plugin/node_modules')),
    )
  for (const script of ['install-desktop.mjs', 'check-desktop-package.mjs', 'set-server.mjs'])
    copy(join(root, 'scripts', script), join(stage, script))
  copy(join(root, 'docs/plugin-install.md'), join(stage, 'README.md'))
  copy(join(root, 'scripts/install.command'), join(stage, 'install.command'))
  writeFileSync(join(stage, 'set-server.cmd'), '@echo off\r\nchcp 65001 >nul\r\ncall "%~dp0install.cmd" --set-server\r\nif not errorlevel 1 pause\r\n')
  writeFileSync(join(stage, 'install.cmd'), readFileSync(join(root, 'scripts/install.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'))
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ type: 'module', private: true }))
  for (const f of [
    'package.json',
    'dist',
    'skills',
    'agents',
    'hooks',
    'scripts',
    'packages/core/dist',
    'packages/core/package.json',
  ])
    copy(join(src, f), join(dest, f))
  for (const f of ['LICENSE', 'pnpm-lock.yaml']) copy(join(repo, f), join(dest, f))
  // Use only the precompiled runtime. Upstream authoring instructions may fetch packages.
  for (const skill of ['understand', 'understand-domain']) {
    const file = join(dest, 'skills', skill, 'SKILL.md')
    const content = readFileSync(file, 'utf8')
    const hint = 'Use the absolute plugin root provided by Vibe as PLUGIN_ROOT. Use only its bundled scripts and compiled modules. If any are missing, stop and request a complete Vibe package. Never install or download dependencies.\n\n'
    const patched = skill === 'understand'
      ? content.replace(/1\.5\. \*\*Ensure the plugin is built[\s\S]*?(?=1\.7\. \*\*Resolve)/, hint)
      : content.replace(/\*\*Important:\*\* do \*\*not\*\* assume the plugin root[\s\S]*?(?=### Phase 1:)/, hint)
          .replace(/1\. Keep the generated candidate[\s\S]*?(?=2\. Publish through)/, '1. Use the bundled compiled core.\n')
    if (!patched.includes(hint) || /\b(?:pnpm|npm|npx|yarn)\s/.test(patched))
      throw Error('Review bundled UA instructions: ' + skill)
    writeFileSync(file, patched)
  }
  const pkg = read(join(src, 'package.json'))
  for (const name of Object.keys(pkg.dependencies)) dependency(src, name)
  const ts = read(join(stage, 'node_modules/typescript/package.json'))
  licenses.push({
    name: ts.name,
    version: ts.version,
    license: ts.license,
    path: '../../../node_modules/typescript',
  })
  licenses.push({ name: pkg.name, version: pkg.version, license: 'MIT', path: '.' })
  writeFileSync(join(dest, 'THIRD-PARTY.json'), JSON.stringify(licenses, null, 2))
  const inventory = {}
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else inventory[relative(dest, path)] = sum(readFileSync(path))
    }
  }
  walk(dest)
  // Never publish a platform whose native parser set is incomplete or mislabeled.
  const binaries = Object.keys(inventory).filter((path) => path.endsWith('.node'))
  if (!binaries.length) throw Error('No UA native parsers bundled')
  for (const binary of binaries) {
    if (!binary.includes('/prebuilds/')) throw Error('Host-only native binary: ' + binary)
    for (const platform of platforms) {
      const path = binary.replace(/\/prebuilds\/[^/]+\//, '/prebuilds/' + platform + '/')
      if (!inventory[path]) throw Error('Missing UA parser: ' + path)
    }
    const file = readFileSync(join(dest, binary))
    const [os, arch] = binary.split('/prebuilds/')[1].split('/')[0].split('-')
    const arm = arch === 'arm64'
    const valid = os === 'win32'
      ? file.toString('ascii', 0, 2) === 'MZ' && file.readUInt16LE(file.readUInt32LE(60) + 4) === (arm ? 0xaa64 : 0x8664)
      : os === 'darwin'
        ? file.readUInt32LE() === 0xfeedfacf && file.readUInt32LE(4) === (arm ? 0x100000c : 0x1000007)
        : file.readUInt32LE() === 0x464c457f && file.readUInt16LE(18) === (arm ? 183 : 62)
    if (!valid) throw Error('Wrong UA parser architecture: ' + binary)
  }
  writeFileSync(
    join(dest, 'manifest.json'),
    JSON.stringify(
      { commit, version: pkg.version, platforms, dependencies: Object.fromEntries(copied), files: inventory },
      null,
      2,
    ),
  )
  run(
    stage,
    'node',
    '--input-type=module',
    '-e',
    "await import('./plugin/host.mjs');await import('./plugin/session.mjs');await import('./plugin/vendor/ua/packages/core/dist/index.js');await import('./plugin/vendor/ua/dist/index.js')",
  )
  run(stage, 'node', 'check-desktop-package.mjs')
  mkdirSync(out, { recursive: true })
  const zip = join(out, name + '.zip')
  run(scratch, 'zip', '-q', '-r', name + '.zip', name)
  copy(join(scratch, name + '.zip'), zip)
  writeFileSync(zip + '.sha256', sum(readFileSync(zip)) + '  ' + basename(zip) + '\n')
  console.log(zip)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
