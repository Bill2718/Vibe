import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { ZipFile } from 'yazl'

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
  const files = []
  for (const file of new Set(names)) {
    if (
      !/^(?:(?:deploy|server|web|skills|editor|plugin|tests|scripts|docs)\/|(?:build(?:-dist)?\.cmd|\.gitattributes|\.dockerignore|\.gitignore|package(?:-lock)?\.json|tsconfig\.json|README(?:\.en)?\.md|CONTRIBUTING\.md|SECURITY\.md)$)/.test(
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
    files.push(file)
  }
  mkdirSync(out, { recursive: true })
  // The platform zip command can write UTF-8 names without flag bit 11.
  // Use the same encoder as the skill bundles so readers agree on paths.
  const archive = new ZipFile()
  archive.on('error', error => archive.outputStream.destroy(error))
  const temp = join(scratch, name + '.zip')
  const writing = pipeline(archive.outputStream, createWriteStream(temp))
  for (const file of files) archive.addFile(join(root, file), name + '/' + file)
  archive.end()
  await writing
  const zip = join(out, name + '.zip')
  copyFileSync(temp, zip)
  writeFileSync(
    zip + '.sha256',
    createHash('sha256').update(readFileSync(zip)).digest('hex') + '  ' + basename(zip) + '\n',
  )
  console.log(zip)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
