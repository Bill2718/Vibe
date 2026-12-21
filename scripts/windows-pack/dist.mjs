import {
  renameSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { buffer } from 'node:stream/consumers'
import { createGunzip, createGzip } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { files, hash, json, lf, root, run, sums, tar, deployId } from './common.mjs'

export const base = json(join(import.meta.dirname, 'base.json'))
export const baseName = 'Vibe-dist-' + base.id + '-dist-amd64.zip'
export function prepare(dir, source, zip) {
  const bytes = existsSync(zip) && readFileSync(zip)
  if (!bytes || hash(bytes) !== base.sha256)
    throw Error('请安装匹配基础包 ' + baseName + ' 至 .local/windows-pack/' + base.id)
  if (deployId(source) !== base.deploy) throw Error('部署文件与 ' + base.id + ' 不一致，请更新基础包或恢复 deploy')
  mkdirSync(dir)
  // Windows tar.exe can lose non-ASCII characters in absolute archive paths.
  writeFileSync(join(dir, 'base.zip'), bytes)
  run(dir, tar, '-xf', 'base.zip')
  const checksum = lf(join(dir, 'SHA256SUMS'))
  const entries = checksum
    .trimEnd()
    .split('\n')
    .map((line) => line.slice(66))
  if (checksum !== sums(dir, entries)) throw Error('基础包内部校验失败')
  run(dir, tar, '-xf', 'dist.tar.gz', 'dist/package-lock.json')
  if (hash(lf(join(dir, 'dist/package-lock.json'))) !== base.lock) throw Error('基础包锁文件异常')
  return entries
}

export function migrations(source, history = join(root, '.local/windows-pack/deployed.json')) {
  const published = { ...base.migrations }
  if (existsSync(history)) {
    const prior = json(history).migrations?.files
    if (!prior || !Object.keys(prior).length) throw Error('deployed.json 缺少服务端迁移清单')
    for (const [name, sum] of Object.entries(prior)) {
      if (
        !/^\d{3}[-_][\w.-]+\.sql$/.test(name) ||
        !/^[a-f0-9]{64}$/.test(sum) ||
        (published[name] && published[name] !== sum)
      )
        throw Error('历史清单冲突 ' + name)
      published[name] = sum
    }
  }
  const folder = join(source, 'server/migrations'),
    result = {},
    added = [],
    seen = new Set()
  const last = Math.max(...Object.keys(published).map((n) => parseInt(n, 10)))
  for (const f of files(folder)) {
    const n = parseInt(f, 10)
    if (!/^\d{3}[-_][\w.-]+\.sql$/.test(f) || seen.has(n) || (!published[f] && n <= last))
      throw Error('迁移文件须追加新编号 ' + f)
    seen.add(n)
    const file = join(folder, f)
    if (!published[f] || hash(readFileSync(file)) !== published[f]) writeFileSync(file, lf(file))
    result[f] = hash(readFileSync(file))
    if (!published[f]) added.push(f)
  }
  for (const [f, sum] of Object.entries(published)) if (result[f] !== sum) throw Error('禁止修改或删除已发布迁移 ' + f)
  return { files: result, added, comparedTo: existsSync(history) ? 'deployed.json' : base.id }
}

// Only trusted, digest-pinned runtime entries are passed through from the Linux
// archive. Their modes, link targets and numeric owners never depend on NTFS.
async function scan(stream, file, visit) {
  const extract = stream.extract()
  const done = pipeline(createReadStream(file), createGunzip(), extract)
  done.catch(() => {})
  for await (const item of extract) await visit(item.header, await buffer(item))
  await done
}
function signature(h, data) {
  return [h.type, h.mode & 0o777, h.uid || 0, h.gid || 0, h.linkname || '', hash(data)].join(':')
}
export async function archive({ stream, source, dir, target, deps, entries, ready, id, verify }) {
  const pack = stream.pack(),
    output = join(dir, 'rebuilt.tar.gz')
  const done = pipeline(pack, createGzip({ level: 3 }), createWriteStream(output))
  done.catch(() => {})
  const expected = new Map()
  function add(header, data = Buffer.alloc(0)) {
    const h = { type: 'file', mode: 0o644, uid: 0, gid: 0, ...header, size: data.length }
    if (expected.has(h.name)) throw Error('归档重复 ' + h.name)
    expected.set(h.name, signature(h, data))
    return new Promise((ok, fail) => pack.entry(h, data, (e) => (e ? fail(e) : ok())))
  }
  try {
    await scan(stream, join(dir, 'dist.tar.gz'), async (h, data) => {
      if (/^dist\/(server|web|skills|package(-lock)?\.json)(\/|$)/.test(h.name)) return
      if (deps && h.name.startsWith('dist/node_modules/')) return
      await add(h, data)
    })
    for (const name of [
      'package.json',
      'package-lock.json',
      ...['server', 'web', 'skills'].flatMap((d) => files(join(source, d)).map((f) => d + '/' + f)),
    ])
      await add({ name: 'dist/' + name }, readFileSync(join(source, name)))
    if (deps) {
      for (const f of deps.paths) {
        const data = readFileSync(join(target, f))
        if (
          data.length >= 4 &&
          data.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70])) &&
          f !== 'node_modules/@esbuild/linux-x64/bin/esbuild'
        )
          throw Error('未验证的 ELF 二进制 ' + f)
        await add({ name: 'dist/' + f, mode: deps.executables.has(f) ? 0o755 : 0o644 }, data)
      }
      for (const [name, linkname] of deps.links)
        await add({ type: 'symlink', name: 'dist/' + name, mode: 0o777, linkname })
    }
    pack.finalize()
    await done
  } catch (e) {
    pack.destroy(e)
    throw e
  }
  verify()
  for (const f of [
    'runtime/node',
    'runtime/ld-linux-x86-64.so.2',
    'node_modules/pg/package.json',
    'server/main.ts',
    'web/index.html',
    'web/editor.bundle.js',
    'web/editor.bundle.css',
    'skills/vibe-detailed-design/vibe.yaml',
  ])
    if (!expected.has('dist/' + f)) throw Error('Dist 缺少 ' + f)
  if (!expected.has('var/lib/vibe/')) throw Error('缺少可写数据目录')
  await scan(stream, output, (h, data) => {
    if (expected.get(h.name) !== signature(h, data)) throw Error('归档回读失败 ' + h.name)
    expected.delete(h.name)
    if (/^dist\/runtime\/(node|ld-linux-x86-64.so.2)$/.test(h.name) && !(h.mode & 0o111))
      throw Error('运行时缺少执行权限')
    if (h.name === 'var/lib/vibe/' && (h.uid !== 1000 || h.gid !== 1000 || (h.mode & 0o777) !== 0o700))
      throw Error('数据目录权限错误')
  })
  if (expected.size) throw Error('归档缺少文件 ' + expected.keys().next().value)
  writeFileSync(join(dir, 'IMAGE_TAG'), id + '\n')
  writeFileSync(join(dir, 'vibe.env'), readFileSync(join(dir, 'vibe.env.example')))
  renameSync(output, join(dir, 'dist.tar.gz'))
  writeFileSync(join(dir, 'SHA256SUMS'), sums(dir, entries))
  const { writeZip } = await import(pathToFileURL(join(source, 'scripts/package-zip.mjs')))
  const members = new Map(
    [...entries, 'SHA256SUMS', 'vibe.env'].map((f) => [
      f,
      { file: join(dir, f), mode: f.endsWith('.sh') ? 0o755 : f === 'vibe.env' ? 0o600 : 0o644, compress: false },
    ]),
  )
  await writeZip(join(ready, 'Vibe-dist-' + id + '-amd64.zip'), members)
}
