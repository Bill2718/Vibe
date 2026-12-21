import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'
import { unpackMethod, resolveComposition, readMethodVersion, methodBody } from '../server/methods.ts'

async function pack(name, text = 'Explore options', constraints = {}) {
  const zip = new ZipFile()
  const out = buffer(zip.outputStream)
  zip.addBuffer(
    Buffer.from(
      '---\nname: ' +
        name +
        '\ndescription: Explore options\nmetadata:\n  vibe: ' +
        JSON.stringify(constraints) +
        '\n---\n' +
        text,
    ),
    'SKILL.md',
  )
  zip.end()
  return out
}

export async function methodTests({ api, db, member }) {
  const a = 'systems/' + (await api('systems', { code: 'MA', name: 'Method A', description: '' })).id + '/'
  const b = 'systems/' + (await api('systems', { code: 'MB', name: 'Method B', description: '' })).id + '/'
  const file = await pack('explore')
  const upload = 'methods/explore/upload'
  const original = await api(upload + '?revision=0&defaultRevision=0', file)
  assert.equal(original.source, 'platform')
  const config = await api('compositions/req', {
    revision: 0,
    defaultRevision: 0,
    items: [{ key: 'explore', required: true }],
  })
  assert.equal(config.items[0].version, original.version)
  const custom = await api(
    a + upload + '?revision=0&defaultRevision=1',
    await pack('explore', 'Local questions'),
  )
  assert.equal(custom.source, 'system')
  assert.equal((await api(a + 'compositions/req')).items[0].version, custom.version)
  assert.equal((await api(b + 'compositions/req')).items[0].version, original.version)
  await api(a + 'compositions/req', {
    revision: 0,
    defaultRevision: 1,
    items: [],
  })
  const next = await api(upload + '?revision=1&defaultRevision=1', await pack('explore', 'New baseline'))
  await api(upload + '?revision=1&defaultRevision=1', file, 409)
  assert.equal((await api(a + 'compositions/req')).items.length, 0)
  assert.equal((await api(b + 'compositions/req')).items[0].version, next.version)
  await api(a + 'compositions/req/inherit', {
    revision: 1,
    defaultRevision: 1,
  })
  assert.equal((await api(a + 'compositions/req')).items[0].version, custom.version)
  await api(a + 'methods/explore/inherit', { revision: 1, defaultRevision: 2 })
  assert.equal((await api(a + 'compositions/req')).items[0].version, next.version)
  assert.equal((await unpackMethod(await api(a + 'methods/explore/export'))).digest, next.digest)
  await api(
    a + 'compositions/req',
    {
      revision: 2,
      defaultRevision: 1,
      items: [
        { key: 'explore', required: true },
        { key: 'explore', required: false },
      ],
    },
    400,
  )
  await api(a + 'methods/explore/upload?revision=2&defaultRevision=2', await pack('other'), 400)
  await api('methods/new/upload?revision=0&defaultRevision=0', Buffer.from('not a ZIP'), 400)
  await api(
    'methods/new/upload?revision=0&defaultRevision=0',
    await pack('missing', '[reference](references/missing.md)'),
    400,
  )
  const invalid = await pack('explore', 'Needs missing skill', { requires: ['unknown'] })
  await api(upload + '?revision=2&defaultRevision=2', invalid, 422)
  assert.equal((await api(b + 'methods/explore')).version, next.version)
  const dependency = await pack('review-method', 'Check result', { requires: ['explore'], stages: ['req'] })
  await api(b + 'methods/new/upload?revision=0&defaultRevision=0', dependency)
  const dep = { key: 'review-method', required: true }
  const before = { key: 'explore', required: true }
  const configPath = b + 'compositions/req'
  await api(configPath, { revision: 0, defaultRevision: 1, items: [dep, before] }, 422)
  await api(
    configPath,
    { revision: 0, defaultRevision: 1, items: [{ ...before, required: false }, dep] },
    422,
  )
  await api(configPath, { revision: 0, defaultRevision: 1, items: [before, dep] })
  await api(b + 'compositions/dev', { revision: 0, defaultRevision: 0, items: [before, dep] }, 422)
  await api(
    b + 'methods/explore/upload?revision=0&defaultRevision=2',
    await pack('explore', 'x'.repeat(65536)),
    422,
  )
  assert.equal((await api(b + 'methods/explore')).version, next.version)
  const privateFile = await pack('private-method')
  await api(a + 'methods/new/upload?revision=0&defaultRevision=0', privateFile)
  await api(b + 'methods/private-method', undefined, 404)
  await api(
    'compositions/test',
    { revision: 0, defaultRevision: 0, items: [{ key: 'private-method', required: true }] },
    400,
  )
  await api(a + 'compositions/test', {
    revision: 0,
    defaultRevision: 0,
    items: [
      { key: 'private-method', required: true },
      { key: 'explore', required: false },
    ],
  })
  assert.deepEqual(
    (await api(a + 'compositions/test')).items.map((i) => [i.key, i.required]),
    [
      ['private-method', true],
      ['explore', false],
    ],
  )
  if (member) {
    await member(upload + '?revision=2&defaultRevision=2', file, 403)
    await member(a + 'methods', undefined, 403)
    await member(a + 'compositions/test', undefined, 403)
  }
  const race = await Promise.allSettled([
    api('compositions/design', {
      revision: 0,
      defaultRevision: 0,
      items: [{ key: 'explore', required: true }],
    }),
    api('compositions/design', { revision: 0, defaultRevision: 0, items: [] }),
  ])
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  assert.match(race.find((x) => x.status === 'rejected').reason.message, /409/)

  const c = await db.connect()
  try {
    const snapshot = await resolveComposition(c, Number(a.split('/')[1]), 'req')
    assert.equal(snapshot.items[0].digest, next.digest)
    assert.match(methodBody((await readMethodVersion(c, original.version)).files), /Explore options/)
  } finally {
    c.release()
  }
  console.log(
    'PASS method upload/download, two-level inheritance, independent composition, stale write and immutable versions',
  )
  if (process.env.VIBE_METHOD_COMPAT) {
    for (const filename of ['explore.zip', 'brainstorming.zip']) {
      const zip = await readFile(join(process.env.VIBE_METHOD_COMPAT, filename))
      const pack = await unpackMethod(zip)
      const result = await api('methods/new/upload?revision=0&defaultRevision=0', zip)
      assert.equal(result.key, pack.key)
      assert.equal(result.digest, pack.digest)
      assert.equal((await unpackMethod(await api('methods/' + pack.key + '/export'))).digest, pack.digest)
      console.log('PASS original package upload/export', pack.key, pack.digest)
    }
  }
}
