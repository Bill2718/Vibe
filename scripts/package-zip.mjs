import { readFileSync, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'
import { openPromise } from 'yauzl'

// Record POSIX modes explicitly, including for archives built on NTFS.
export async function writeZip(path, entries) {
  const zip = new ZipFile()
  zip.on('error', (error) => zip.outputStream.destroy(error))
  const done = pipeline(zip.outputStream, createWriteStream(path))
  for (const [name, { file, mode = 0o644, compress = true }] of entries)
    zip.addFile(file, name, { mode: 0o100000 | mode, compress })
  zip.end()
  await done
  const check = await openPromise(path, { strictFileNames: true })
  const remaining = new Map(entries)
  for await (const entry of check.eachEntry()) {
    const name = entry.fileName
    const source = remaining.get(name)
    if (
      !source ||
      ((entry.externalFileAttributes >>> 16) & 0o777) !== (source.mode ?? 0o644) ||
      !(await buffer(await check.openReadStreamPromise(entry))).equals(readFileSync(source.file))
    )
      throw Error('ZIP 校验失败 ' + name)
    remaining.delete(name)
  }
  if (remaining.size) throw Error('ZIP 缺少文件 ' + [...remaining.keys()][0])
}
