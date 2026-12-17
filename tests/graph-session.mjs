import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { graphSessions, approval } from '../plugin/graph-session.mjs'
import { checkProfile } from '../plugin/graph-environment.mjs'

const home = await mkdtemp(join(tmpdir(), 'vibe-session-'))
const model = { provider: 'enterprise-fixture', model: 'approved' }
let guard, probeDir, cancelled = 0, disposed = 0, mounted = 0, finish = 'completed'
const controller = new AbortController()
const services = {
  agentDefaultModel: { currentSelection: () => model },
  tools: { guard(fn) { guard = fn; return () => { guard = null } } },
  agentPresets: {
    resolve: async () => ({ id: 'default' }),
    mount: async (_, id) => { assert.equal(id, 'default'); mounted++ },
  },
  agents: {
    async create({ sessionId, meta, agentOptions, setup }) {
      assert.deepEqual(agentOptions, model)
      assert.equal(meta.agentPreset, 'default')
      await setup({})
      const events = []
      const agent = {
        session: {
          id: sessionId, header: meta, get seq() { return events.length }, eventAt: i => events[i],
        },
        whenIdle: async () => {},
        cancel: () => { cancelled++ },
        followup(message) {
          assert.equal(message.role, 'user')
          const probe = message.content[0].text.includes('VIBE_OK')
          if (probe) probeDir = meta.cwd
          assert.equal(!!guard({ agent, name: 'read' }), probe)
          assert.ok(guard({ agent, name: 'vibe_dev' }))
          assert.equal(guard({ name: 'read' }), undefined)
          if (finish === 'abort') controller.abort()
          events.push({ type: 'turn/start' },
            { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'VIBE_OK' }] } } },
            { type: 'turn/end', data: { reason: { kind: finish } } })
        },
      }
      return { agent, dispose: async () => { disposed++ } }
    },
  },
}
try {
  const native = graphSessions({ get: key => services[key] })
  await checkProfile(native, model)
  await assert.rejects(stat(probeDir), { code: 'ENOENT' })
  const args = { cwd: home, model, signal: controller.signal, text: 'fixture' }
  await assert.rejects(native.run({ ...args, model: { ...model, provider: 'changed' } }), /模型已变更/)
  finish = 'error'
  await assert.rejects(native.run(args), /未完成/)
  finish = 'abort'
  await assert.rejects(native.run(args), { name: 'AbortError' })
  assert.equal(cancelled, 1)
  assert.equal(disposed, 3)
  assert.equal(mounted, 3)
  assert.equal(guard, null)
  const target = new URL('https://fixture.invalid')
  const consent = (selection = model, uid = 1, bindingId = 'a') =>
    approval(home, target, uid, { id: 2, repo: { bindingId } }, selection)
  assert.equal(await consent().valid(), false)
  await consent().save()
  assert.ok(await consent().valid())
  assert.equal(await consent({ ...model, model: 'other' }).valid(), false)
  assert.equal(await consent(model, 2).valid(), false)
  assert.equal(await consent(model, 1, 'b').valid(), false)
  console.log('PASS native graph model, preset, probe, cancellation, disposal and consent scope')
} finally {
  await rm(home, { recursive: true, force: true })
}
