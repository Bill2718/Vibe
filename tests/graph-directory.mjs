import assert from 'node:assert/strict'
import { loadBinding, readLocalGraph, saveBinding } from '../plugin/graph-directory.mjs'
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const project = await realpath(await mkdtemp(join(tmpdir(), 'vibe 中文 目录-')))
const output = join(project, '.ua')
const structuralFile = join(output, 'knowledge-graph.json')
const domainFile = join(output, 'domain-graph.json')
const sha = 'a'.repeat(40)
const metadata = { gitCommitHash: sha }
const structural = { project: metadata, nodes: [{ id: 'file:secret.js' }], edges: [] }
const domain = {
  project: metadata,
  nodes: [{ id: 'domain:orders', type: 'domain', name: '订单管理', summary: '管理订单' }],
  edges: [],
}
try {
  await mkdir(output)
  await assert.rejects(readLocalGraph(project), { code: 'missing' })
  await writeFile(structuralFile, JSON.stringify(structural))
  await writeFile(domainFile, JSON.stringify(domain))
  const initial = await readLocalGraph(project)
  assert.equal(initial.directory, output)
  assert.equal(initial.sha, sha)
  assert.match(initial.digest, /^[a-f0-9]{64}:[a-f0-9]{64}$/)
  assert.equal(initial.graph.nodes[0].name, '订单管理')
  assert.ok(!JSON.stringify(initial.graph).includes('secret.js'))
  await utimes(domainFile, new Date(), new Date())
  assert.equal((await readLocalGraph(output)).digest, initial.digest)
  await writeFile(structuralFile, JSON.stringify({ ...structural, analysisStatus: 'partial' }))
  await assert.rejects(readLocalGraph(project), { code: 'partial' })
  await writeFile(structuralFile, JSON.stringify({ ...structural, project: { gitCommitHash: 'b'.repeat(40) } }))
  await assert.rejects(readLocalGraph(project), { code: 'mismatch' })
  await writeFile(structuralFile, JSON.stringify(structural))
  await writeFile(domainFile, '{"project":')
  await assert.rejects(readLocalGraph(project), { code: 'invalid' })
  await writeFile(domainFile, JSON.stringify({
    ...domain, nodes: [{ ...domain.nodes[0], summary: 'https://example.com/internal' }],
  }))
  await assert.rejects(readLocalGraph(project), { code: 'unsafe' })
  if (process.platform !== 'win32') {
    await rm(domainFile)
    await symlink(structuralFile, domainFile)
    await assert.rejects(readLocalGraph(project), { code: 'unsafe' })
  }
  const binding = randomUUID()
  await saveBinding(project, 'https://vibe.test', 1, 2, binding, output)
  assert.equal(await loadBinding(project, 'https://vibe.test', 1, 2, binding), output)
  assert.equal(await loadBinding(project, 'https://other.test', 1, 2, binding), null)
  assert.equal(await loadBinding(project, 'https://vibe.test', 2, 2, binding), null)
  assert.equal(await loadBinding(project, 'https://vibe.test', 1, 2, randomUUID()), null)
  await assert.rejects(saveBinding(project, 'https://vibe.test', 1, 2, binding, project))
  assert.equal(await loadBinding(project, 'https://vibe.test', 1, 2, binding), output)
  console.log('PASS local UA directory parsing, safety, source isolation and binding persistence')
} finally {
  await rm(project, { recursive: true, force: true })
}
