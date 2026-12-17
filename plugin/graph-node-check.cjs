// Also runs as a standalone diagnostic from the desktop support archive.
const { join } = require('path')
const { pathToFileURL } = require('url')
const { homedir } = require('os')
const { existsSync } = require('fs')

async function check() {
  const version = process.versions.node
  const report = (stage, code = '') => console.log('VIBE_NODE', version, process.arch, stage, code)
  if (Number(version.split('.')[0]) < 24) return report('OLD')
  const profile = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop')
  const ua = process.argv[2] || join(profile, 'node_modules', '@vibe', 'workbench', 'vendor', 'ua')
  if (!existsSync(join(ua, 'manifest.json'))) return report('NO_MANIFEST')
  for (const [stage, file] of [['UA', 'dist/index.js'], ['CORE', 'packages/core/dist/index.js']]) {
    try {
      await import(pathToFileURL(join(ua, file)).href)
    } catch (error) {
      return report(stage, error.code || error.name || 'ERROR')
    }
  }
  report('OK')
}
check().catch(() => { process.exitCode = 1 })
