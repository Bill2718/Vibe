// First-run fallback for Windows desktops whose webview cannot supply a DSH session.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { serviceUrl, verifyService } from './plugin/connection.mjs'

const profile = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop')
const directory = join(profile, '.vibe')
const file = join(directory, 'server-url')
const io = createInterface({ input: process.stdin, output: process.stdout })
try {
  if (process.env.VIBE_SERVER_URL?.trim()) throw Error('地址由 VIBE_SERVER_URL 指定，请联系管理员修改。')
  if (!existsSync(join(profile, 'package.json'))) throw Error('请先启动一次 DSH 桌面版，再完全退出。')
  if (existsSync(file)) throw Error('已配置服务地址，请从 DSH 的「Vibe 服务设置」修改。')
  console.log('请先完全退出 DSH。HTTP 明文传输，仅限可信内网。')
  const target = serviceUrl(await io.question('请输入完整的 Vibe 服务地址（HTTP 或 HTTPS）> '))
  await verifyService(target)
  mkdirSync(directory, {recursive:true, mode:0o700})
  writeFileSync(file, target.origin + '\n', {flag:'wx', mode:0o600})
  console.log('已验证并保存服务地址，请重新打开 DSH。')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  io.close()
}
