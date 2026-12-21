import assert from 'node:assert/strict'
import { changes, plan } from '../scripts/release-plan.mjs'
const both = { dist: true, plugin: true }
assert.deepEqual(changes(['docs/README.md', 'README.md', 'tests/foo']), { dist: false, plugin: false })
assert.deepEqual(changes(['docs/one-click.md', 'server/main.ts', 'web/app.js']), { dist: true, plugin: false })
assert.deepEqual(changes(['plugin/skills/a', 'scripts/install.cmd', 'docs/guide/testing.md', 'docs/guide/enterprise-knowledge.md']), { dist: false, plugin: true })
for (const file of ['editor/templates.js','server/snapshot.mjs','package-lock.json','new-file']) {
  assert.deepEqual(changes([file]), both)
}
assert.deepEqual(changes(['docs/guide/enterprise-knowledge.md']), { dist: false, plugin: true })
assert.deepEqual(changes(['docs/graph-worker.md']), { dist: false, plugin: false })
assert.deepEqual(changes(['plugin/client.js', 'server/migrations/016.sql']), both)
assert.deepEqual(changes(['skills/vibe-design/SKILL.md']), {dist:true,plugin:false})
const initial = plan([], false)
assert.ok(initial.dist && initial.plugin)
assert.equal(plan([{ tag_name: initial.tag, draft: true }], false).tag,
  initial.tag.replace(/\d+$/, n => String(Number(n)+1)))
console.log('PASS release package selection and tag reservation')
