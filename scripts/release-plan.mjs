import { execFileSync } from 'node:child_process'
import { readFileSync, appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
export function changes(paths) {
  let dist = false, plugin = false
  for (const path of paths) {
    if (/^(editor\/(legacy|templates)\.js|server\/snapshot\.mjs)$/.test(path)) return { dist: true, plugin: true }
    if (/^(server|web|editor|deploy|skills)\/|^scripts\/package-offline\.sh$|^docs\/(one-click|dist-deployment)\.md$/.test(path)) dist = true
    else if (/^plugin\/|^scripts\/(package-plugin|check-desktop-package|install-desktop|set-server)\.mjs$|^scripts\/install\.(cmd|command)$|^docs\/(plugin-install|guide\/(enterprise-knowledge|code-delivery|testing))\.md$/.test(path)) plugin = true
    else if (!/^(docs|tests)\/|^(README(\.en)?|CONTRIBUTING|SECURITY)\.md$/.test(path)) return { dist: true, plugin: true }
  }
  return { dist, plugin }
}

export function plan(releases, full) {
  const version = JSON.parse(readFileSync('package.json')).version
  if (!/^[\w.-]+$/.test(version)) throw Error('Invalid version')
  const prefix = 'v' + version + '-offline.'
  const tags = [...git('tag', '--list', prefix + '*').split('\n'), ...releases.map(r => r.tag_name)]
  const next = Math.max(0, ...tags.filter(t => t.startsWith(prefix)).map(t => Number(t.slice(prefix.length)) || 0)) + 1
  const result = { tag: prefix + next }
  const published = releases.filter(r => !r.draft && r.tag_name.startsWith(prefix))
    .sort((a,b) => b.published_at.localeCompare(a.published_at))
  for (const [part, start] of [['dist','Vibe-dist-'], ['plugin','Vibe-Plugin-']]) {
    const base = published.find(r => r.assets.some(a => a.state === 'uploaded' && a.name.startsWith(start) && a.name.endsWith('.zip')))
    let rebuild = true
    if (!full && base && /^[\w.-]+$/.test(base.tag_name)) {
      const ref = 'refs/tags/' + base.tag_name
      try {
        git('merge-base', '--is-ancestor', ref, 'HEAD')
        const paths = git('diff', '--no-renames', '--name-only', '-z', ref, 'HEAD').split('\0').filter(Boolean)
        rebuild = changes(paths)[part]
      } catch {
        console.warn('Unverified baseline, rebuilding', part)
      }
    }
    result[part] = rebuild
    if (!rebuild) result[part + '_base'] = base.tag_name
  }
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = plan(JSON.parse(readFileSync(process.argv[2])), process.argv.includes('--full'))
  console.log(result)
  for (const [key,value] of Object.entries(result)) appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n')
}
