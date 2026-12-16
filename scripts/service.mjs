// Use a separate process group so the launch terminal can close.
import { spawn } from 'node:child_process'
import { openSync, writeFileSync, closeSync } from 'node:fs'
import { join } from 'node:path'
const [name, command, ...args] = process.argv.slice(2)
const home = process.env.VIBE_HOME
const out = openSync(join(home, name + '.log'), 'w', 0o600)
const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out] })
child.once('spawn', () => {
  writeFileSync(join(home, name + '.pid'), String(child.pid))
  closeSync(out)
  child.unref()
})
