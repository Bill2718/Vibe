import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function fixture(api, root, home, { editable = false } = {}) {
  const { user } = await api('me')
  const url = 'https://fixture.invalid/work-orders.git'
  const { bindingId } = await api(root + '/manage/bind', { source: url, branch: 'main' })
  const scope = { deepseek: true, design: true, directories: ['src'] }
  await api(root + '/manage/analysis', scope)
  const instance = createHash('sha256').update(process.env.VIBE_SERVER_URL).digest('hex').slice(0, 24)
  const path = join(home, 'repos', instance, String(user.id), root.split('/')[1], bindingId)
  mkdirSync(join(path, 'src'), { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git('remote', 'add', 'origin', url)
  writeFileSync(
    join(path, 'src/orders.js'),
    "// 工单筛选：菜单默认值\nexport function orchidFilter492(rows, mode = 'all') {\n  return mode === 'all' ? rows : rows.filter(row => row.status === mode)\n}\n" + (editable ? "" : "// password = SYNTHETIC_REDACT\n"),
  )
  writeFileSync(join(path, 'outside.js'), '// 工单筛选 OUTSIDE_SCOPE')
  git('add', '.')
  const commit = () =>
    git(
      '-c',
      'user.name=Vibe',
      '-c',
      'user.email=qa@example.invalid',
      'commit',
      '-qm',
      'Synthetic work order baseline',
    )
  commit()
  const sha = git('rev-parse', 'HEAD')
  writeFileSync(join(path, 'src/orders.js'), '// 工单筛选 DIRTY_ONLY')
  const req = {
    kind: 'req',
    base: 0,
    content: {
      title: '工单筛选',
      background: '历史工单太多',
      goal: '优先显示待处理事项',
      detail: '菜单进入只显示待接单(open)和处理中(active)，允许切换全部。查询权限不变。',
      cases: [
        { scene: 'AC-01 首次进入', expected: '只见待接单和处理中' },
        { scene: 'AC-02 选择全部', expected: '显示有权限查看的所有工单' },
      ],
      notes: '',
    },
  }
  const parent = await api(root + '/records', req)
  const upgrade = () =>
    api(root + '/records', {
      ...req,
      base: 1,
      num: 1,
      content: { ...req.content, detail: '新版本额外要求导出报表' },
    })
  return { parent, sha, git, scope, commit, upgrade }
}
