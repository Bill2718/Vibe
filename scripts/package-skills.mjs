import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { archive, defaults, unpack } from '../server/skill-pack.ts'
import assert from 'node:assert/strict'

const out = resolve(process.env.VIBE_PACKAGE_OUT || 'output/skills')
await mkdir(out, { recursive: true })
const packs = await defaults()
const sums = []
for (const group of [packs, ...packs.map((pack) => [pack])]) {
  const single = group.length === 1 ? group[0] : null
  const name = (single?.name ?? 'Vibe-Skills') + '.zip'
  const bytes = await archive(group)
  const verified = await unpack(bytes, single?.stage)
  assert.deepEqual(
    verified.map((p) => p.hashes),
    group.map((p) => p.hashes),
  )
  await writeFile(join(out, name), bytes)
  sums.push(createHash('sha256').update(bytes).digest('hex') + '  ' + name)
}
await writeFile(join(out, 'SHA256SUMS'), sums.join('\n') + '\n')
console.log('Verified five independent packages and collection in', out)
