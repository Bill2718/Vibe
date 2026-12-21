import assert from 'node:assert/strict'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'
import { archive, defaults, inspectPack, unpack } from '../server/skill-pack.ts'
const packs = await defaults()
const collection = await unpack(await archive(packs))
assert.deepEqual(
  collection.map((x) => x.digest),
  packs.map((x) => x.digest),
)
for (const pack of packs) {
  const [round] = await unpack(await archive([pack]), pack.stage)
  assert.deepEqual({ ...round.files }, pack.files)
  assert.equal(round.digest, pack.digest)
}
const { files } = packs[0]
const check = (changes) => inspectPack('req', { ...files, ...changes })
const main = files['SKILL.md']
assert.throws(() => check({ 'vibe.yaml': files['vibe.yaml'].replace('req\n', 'test\n') }), /阶段/)
assert.throws(() => check({ 'assets/templates/result.yaml': 'stage: req\nfields: [a]' }), /字段/)
assert.throws(() => check({ 'prompts/example.md': '{{unknown}}' }), /变量/)
assert.throws(() => check({ 'references/Interview.md': 'test' }), /冲突/)
assert.throws(() => check({ 'SKILL.md': main + '\napi_key=demo-key-12345678' }), /凭据/)
assert.throws(() => check({ 'references/test.zip': 'xyz' }), /类型/)
assert.throws(() => check({ 'scripts/install.sh': 'test' }), /类型/)
assert.throws(() => check({ '../test.md': 'test' }), /路径/)
assert.throws(() => check({ 'references/a.md': 'a'.repeat(20 * 1024 * 1024) }), /20 MB/)
assert.equal(inspectPack('req', { 'SKILL.md': main }).issues.length, 1)
assert.throws(() => check({ 'vibe.yaml': files['vibe.yaml'] + '\nstage: req\n' }), /重复字段/)
assert.throws(() => check({ 'vibe.yaml': files['vibe.yaml'].replace('interview.md', 'missing.md') }), /引用/)
const dup = new ZipFile()
const bytes = buffer(dup.outputStream)
for (const path of ['SKILL.md', 'vibe-requirement/SKILL.md']) dup.addBuffer(Buffer.from(main), path)
dup.end()
await assert.rejects(unpack(await bytes, 'req'), /重复/)
const zip = new ZipFile()
const data = buffer(zip.outputStream)
zip.addBuffer(Buffer.from(main), 'SKILL.md', { mode: 0o120777 })
zip.end()
await assert.rejects(unpack(await data, 'req'), /链接/)
await assert.rejects(unpack(Buffer.alloc(5 * 1024 * 1024 + 1), 'req'), /压缩大小/)
console.log('PASS ZIP round trips and package validation')
