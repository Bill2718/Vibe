import { spawn } from 'node:child_process'

// Keep the API private. It owns database migrations, authentication and the HTML CSP nonce.
process.env.VIBE_BIND = '127.0.0.1'
process.env.VIBE_PORT = '4672'
await import('./server/main.ts')

const nginx = spawn('nginx', ['-c', '/dist/nginx.conf', '-g', 'daemon off;'], {
  stdio: 'inherit',
  env: { PATH: process.env.PATH },
})
let stopping = false
process.once('SIGTERM', () => {
  stopping = true
  nginx.kill('SIGQUIT')
})
nginx.once('exit', (code, signal) => {
  if (!stopping) {
    console.error('Nginx exited unexpectedly', code, signal)
    process.exit(1)
  }
})
