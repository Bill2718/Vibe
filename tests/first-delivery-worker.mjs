// Run the packaged administrator worker on a synthetic local Git remote only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { once } from 'node:events'
import { home, origin, password } from '../scripts/local-client.mjs'
export async function runWorker(plugin, admin, sid, fixtures, graphAgent) {
  const { createGraphWorker } = await import(join(plugin, 'graph-worker.mjs'))
  const { handleGraphEnvironment } = await import(join(plugin, 'graph-environment.mjs'))
  // Standalone Node acceptance has no desktop context. Keep its explicit
  // headless fixture outside the packaged plugin. Desktop tests inject the real bridge.
  if (!graphAgent) {
    const { runGraphCommand } = await import(join(plugin, 'graph-build.mjs'))
    graphAgent = {
      selection: () => ({ provider: 'test', model: 'headless' }),
      run: ({ cwd, signal, text }) =>
        runGraphCommand('dsh', ['--profile', 'headless', text], { cwd, signal, capture: true }),
    }
  }
  const { repo } = (await admin('me')).systems.find((system) => system.id === sid)
  const daemon = spawn(
    'git',
    [
      'daemon',
      '--verbose',
      '--listen=127.0.0.1',
      '--port=19439',
      '--export-all',
      '--base-path=' + fixtures,
      fixtures,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  try {
    assert.match(String((await once(daemon.stderr, 'data'))[0]), /Ready to rumble/)
    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = 'url.git://127.0.0.1:19439/orders.insteadOf'
    process.env.GIT_CONFIG_VALUE_0 = repo.source
    const response = await fetch(origin + '/vibe/api/login', {
      method: 'POST',
      headers: { origin, 'x-vibe': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password }),
    })
    assert.equal(response.status, 200)
    const sessions = new Map([['isolated', response.headers.get('set-cookie').split(';')[0]]])
    const worker = createGraphWorker({ home, graphAgent, sessions, getTarget: () => new URL(origin) })
    async function preflight(method) {
      const req = Readable.from([JSON.stringify({ bindingId: repo.bindingId })])
      req.method = method
      req.headers = { 'x-vibe': '1', 'x-vibe-user': '1' }
      let status, data
      const res = {
        writeHead(code) {
          status = code
          return this
        },
        end(value) {
          data = JSON.parse(value)
        },
      }
      await handleGraphEnvironment(req, res, {
        home, graphAgent,
        target: new URL(origin),
        session: sessions.get('isolated'),
        sid,
        kick: worker.kick,
      })
      assert.equal(status, 200, JSON.stringify(data))
      return data
    }
    const check = await preflight('GET')
    console.log(check)
    assert.ok(check.ready)
    await preflight('POST')
    assert.equal((await admin('me')).systems[0].graphRunner, true)
    await admin('systems/' + sid + '/graph/initialize', {})
    await worker.kick()
    const graph = await admin('systems/' + sid + '/graph')
    console.log(graph.job, graph.stats)
    assert.equal(graph.job.status, 'succeeded')
    assert.equal(graph.version, 1)
    if (worker.snapshot) {
      const [progress] = worker.snapshot('isolated')
      assert.equal(progress.status, 'succeeded')
      assert.ok(progress.steps.every(step => step.end))
      console.log('Graph progress', progress.replies, 'model messages,', progress.tools, 'tool results')
    }
    await admin('systems/' + sid + '/graph/update', {})
    await worker.kick()
    const checked = await admin('systems/' + sid + '/graph')
    assert.equal(checked.job.status, 'succeeded')
    assert.equal(checked.version, 1)
    console.log('PASS recheck without new revision', checked.job.stage)
    return graph.version
  } finally {
    daemon.kill()
    delete process.env.GIT_CONFIG_COUNT
    delete process.env.GIT_CONFIG_KEY_0
    delete process.env.GIT_CONFIG_VALUE_0
  }
}
