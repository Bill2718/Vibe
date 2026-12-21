// This file is also shipped standalone at the root of the toolkit ZIP.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const content = (file) => digest(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))
const original = {
  'build-dist.cmd': 'aee8a6e261594b0d82cbf8e3304ec623f71c54994fd6371646d878c6c866bb9d',
  'scripts/package-plugin.mjs': '3f4bdef35ee00ab096ce3cc375745fb05081ec48bd567156893692eeeb2596f6',
  'scripts/package-windows.mjs': 'c9ed0b8bb8abda533cbf5c52f2bf2ddacf774e251b11a90174d9618fef6b8a99',
}
async function setup() {
  let path = process.argv[2]
  if (!path) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      path = (await rl.question('请输入或拖入 Vibe 源码目录 > ')).trim().replace(/^"|"$/g, '')
    } finally {
      rl.close()
    }
  }
  if (!path) throw Error('没有选择目录')
  const root = resolve(path)
  if (
    JSON.parse(readFileSync(join(root, 'package.json'))).name !== 'vibe-workbench' ||
    !existsSync(join(root, 'server/main.ts'))
  )
    throw Error('请选择 Vibe 源码根目录')
  const files = JSON.parse(readFileSync(join(import.meta.dirname, 'install.json')))
  const backup = join(root, '.local/windows-pack/backups', Date.now().toString())
  const pending = []
  for (const [name, sha] of Object.entries(files)) {
    if (
      !/^[a-zA-Z0-9_.@/-]+$/.test(name) ||
      name.startsWith('/') ||
      name.split('/').some((p) => !p || p === '..' || p === '.')
    )
      throw Error('无效路径 ' + name)
    const from = join(import.meta.dirname, 'payload', name)
    if (digest(readFileSync(from)) !== sha) throw Error('工具包文件损坏 ' + name)
    let to = root
    for (const part of name.split('/')) {
      to = join(to, part)
      if (existsSync(to) && lstatSync(to).isSymbolicLink()) throw Error('拒绝写入链接 ' + name)
    }
    const prior = existsSync(to)
    if (prior) {
      if (digest(readFileSync(to)) === sha || (/\.(mjs|cmd|json)$/.test(name) && content(to) === content(from)))
        continue
      if (!original[name] || content(to) !== original[name]) throw Error('已有同名文件，请先核对并备份 ' + name)
    }
    pending.push({ name, from, to, prior })
  }
  const changed = []
  try {
    for (const item of pending) {
      const { from, to, prior, name } = item
      mkdirSync(dirname(to), { recursive: true })
      if (prior) {
        mkdirSync(dirname(join(backup, name)), { recursive: true })
        copyFileSync(to, join(backup, name))
      }
      changed.push(item)
      copyFileSync(from, to)
    }
  } catch (error) {
    for (const { name, to, prior } of changed.reverse()) {
      if (prior) copyFileSync(join(backup, name), to)
      else rmSync(to, { force: true })
    }
    throw error
  }
  console.log('安装完成，请在源码根目录双击 build.cmd。更新文件数 ' + pending.length)
}
setup().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
