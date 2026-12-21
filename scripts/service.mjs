// Use a separate process group so the launch terminal can close.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { openSync, writeFileSync, closeSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
const [name, command, ...args] = process.argv.slice(2)
const home = process.env.VIBE_HOME
// Reject an occupied port before launching a second instance against it.
const variable = name === 'api' ? 'VIBE_PORT' : 'VIBE_WEB_PORT'
const port = Number(process.env[variable])
const host = (name === 'api' && process.env.VIBE_BIND) || '127.0.0.1'
const probe = createServer(socket => socket.destroy())
try {
  probe.listen({ host, port, exclusive: true })
  await once(probe, 'listening')
  probe.close()
  await once(probe, 'close')
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error
  console.error(`Vibe ${name} 端口 ${port} 已被占用。请为新实例设置其他 ${variable}。`)
  process.exit(1)
}
const out = openSync(join(home, name + '.log'), 'w', 0o600)
const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out] })
child.once('spawn', () => {
  writeFileSync(join(home, name + '.pid'), String(child.pid))
  closeSync(out)
  child.unref()
})
