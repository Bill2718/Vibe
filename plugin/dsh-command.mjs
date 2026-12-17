import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

// Windows .cmd shims cannot be spawned without cmd.exe. Pass each argument
// directly to Node so model prompts and paths are never parsed by a shell.
export function dshCommand(args, platform = process.platform, paths = (process.env.PATH || '').split(delimiter)) {
  if (platform !== 'win32') return ['dsh', args]
  for (const dir of paths) {
    if (!isAbsolute(dir)) continue
    const exe = join(dir, 'dsh.exe')
    if (existsSync(exe)) return [exe, args]
    if (!existsSync(join(dir, 'dsh.cmd'))) continue
    for (const base of [join(dir, 'node_modules'), join(dir, '..')]) {
      const entry = join(base, '@deepseek-ai', 'dsh', 'lib', 'bin.js')
      if (existsSync(entry)) return ['node', [entry, ...args]]
    }
  }
  throw Error('未找到可用的 DSH 命令行，请检查 PATH 中的 dsh.exe 或 DSH CLI 安装目录')
}
