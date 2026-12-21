import assert from 'node:assert/strict'
import { installSkills } from '../plugin/skill-provider.mjs'

let provider
installSkills({skills:{ registerProvider: factory => { provider = factory() } }})
const entries = await provider.list()
assert.deepEqual(entries.map(x => x.name), [
  'vibe-requirement', 'vibe-design', 'vibe-detailed-design', 'vibe-development', 'vibe-testing',
])
for (const entry of entries) {
  assert.equal(entry.provider, 'vibe-workbench')
  assert.deepEqual(entry.invocation, {userInvocable:true, modelInvocable:false})
  assert.ok((await provider.get(entry)).content.trim())
}
assert.equal(await provider.get({locator:'unknown'}), undefined)
for (const analysis of ['0','1']) for (const sessions of ['0','1']) {
  process.env.VIBE_ANALYSIS = analysis
  process.env.VIBE_SESSIONS = sessions
  const {inject} = await import('../plugin/host.mjs?' + analysis + sessions)
  assert.equal(inject.includes('skills'), analysis === '1' || sessions === '1')
  assert.equal(inject.includes('tools'), sessions === '1')
}
console.log('PASS five Vibe skills, explicit invocation, independent analysis and sessions flags')
