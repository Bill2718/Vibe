import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const version = JSON.parse(readFileSync(join(root, 'package.json'))).version
const name = 'Vibe-DSH-' + version
const out = resolve(process.env.VIBE_PACKAGE_OUT || join(root, 'output', 'first-delivery'))
const scratch = mkdtempSync(join(tmpdir(), 'vibe-source-'))
try {
  const names = execFileSync('git', ['ls-files', '-co', '-z', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  }).split('\0')
  for (const file of names) {
    if (
      !/^(?:(?:deploy|server|web|editor|plugin|tests|scripts|docs)\/|(?:\.dockerignore|\.gitignore|package(?:-lock)?\.json|tsconfig\.json|README(?:\.en)?\.md|CONTRIBUTING\.md|SECURITY\.md)$)/.test(
        file,
      )
    )
      continue
    if (
      /(^|\/)(?:node_modules|\.env.*|\.local|\.git|\.DS_Store|.*\.(?:key|pem|sqlite|zip))($|\/)/i.test(file)
    )
      continue
    const src = join(root, file)
    if (!existsSync(src) || !statSync(src).isFile()) continue
    const dst = join(scratch, name, file)
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(src, dst)
  }
  mkdirSync(out, { recursive: true })
  execFileSync('zip', ['-q', '-r', name + '.zip', name], { cwd: scratch })
  const zip = join(out, name + '.zip')
  copyFileSync(join(scratch, name + '.zip'), zip)
  writeFileSync(
    zip + '.sha256',
    createHash('sha256').update(readFileSync(zip)).digest('hex') + '  ' + basename(zip) + '\n',
  )
  console.log(zip)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
