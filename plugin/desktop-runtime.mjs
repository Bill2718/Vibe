import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

function directory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

// Cordis reads inject before apply. Identify the launch mechanism here,
// then verify the utility process against the host services before use.
export function desktopLaunch(runtime = process) {
  const { env, argv, versions } = runtime
  if (env.VIBE_HOME) return null
  const entry = argv[1]?.replaceAll('\\', '/') || ''
  if (entry.endsWith('/@deepseek-ai/dsh-desktop-host/lib/index.js')) {
    const profile = directory(argv[3])
    if (profile && /\/profiles\/desktop$/i.test(profile.replaceAll('\\', '/')))
      return { kind: 'desktop-host', profile }
  }
  const cwd = directory(runtime.cwd())
  const profile = [env.DSH_HOME, join(homedir(), '.dsh')].filter(Boolean)
    .map(home => directory(join(home, 'profiles', 'desktop')))
    .find(dir => dir && dir === cwd)
  if (versions.electron && runtime.parentPort &&
      (runtime.type === 'utility' || argv.includes('--utility-sub-type=node.mojom.NodeService')))
    return { kind: 'utility', profile }
  return profile ? { kind: 'legacy', profile } : null
}

export function desktopProfile(launch, ctx) {
  if (launch.kind !== 'utility') return launch.profile
  const profile = directory(ctx.get?.('profileContext')?.dir)
  if (ctx.get?.('desktopRuntime') && profile) return profile
  if (launch.profile && (!profile || profile === launch.profile)) return launch.profile
  throw Error('Vibe 无法确认桌面运行环境或配置目录，请检查宿主的 desktopRuntime 和 profileContext 服务。')
}
