import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export class DesktopNodeError extends Error {}

// Node probes parent manifests to determine the module format of .js files.
// On macOS an EPERM there aborts the run, and inheriting a host project's
// module type is also incorrect. Hide only manifests strictly above the repo.
export function ancestorPackageBoundary(cwd) {
  const ancestors = []
  for (let path = cwd; path !== dirname(path); ) {
    path = dirname(path)
    ancestors.push('(literal ' + JSON.stringify(join(path, 'package.json')) + ')')
  }
  return ancestors.length ? '(deny file-read-data (with errno ENOENT) ' + ancestors.join(' ') + ')' : ''
}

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
