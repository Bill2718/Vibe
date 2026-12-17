import { existsSync } from 'node:fs'
import { join } from 'node:path'

export class DesktopNodeError extends Error {}

// Electron's executable starts the desktop app. Use its standalone runtime
// for child processes and keep the CLI's executable for plain Node hosts.
export function desktopNode(resources = process.resourcesPath, platform = process.platform) {
  if (resources) {
    const root = join(resources, 'runtime', 'primary-runtime', 'dependencies', 'node')
    const candidates = platform === 'win32' ? ['node.exe', 'bin/node.exe'] : ['bin/node']
    for (const file of candidates) {
      const path = join(root, file)
      if (existsSync(path)) return path
    }
  }
  if (!process.versions.electron) return process.execPath
  throw new DesktopNodeError('未找到 DSH 内置 Node.js，请检查桌面版运行环境')
}
