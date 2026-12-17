// Build display strings from the actual argv, not stderr or shell interpolation.
// Only fixed switches and known public names survive. Values are never replayed.
const options = new Set((
  '-c core.longpaths=true core.hooksPath=/dev/null protocol.file.allow=never core.fsmonitor=false ' +
  'submodule.recurse=false user.name=Vibe user.email=graph@vibe.invalid commit.gpgSign=false ' +
  'diff --shortstat ls-remote init fetch checkout rev-parse ls-tree update-ref mktree commit-tree log status ' +
  'clone merge merge-base branch config --get remote.origin.url --show-current --single-branch --no-local ' +
  '--branch --exit-code --heads -- --progress --no-tags --no-recurse-submodules --verify --quiet --detach ' +
  '--name-only --porcelain --untracked-files=no --untracked-files=normal --format=%s --format=%H%x09%as%x09%s ' +
  '--fixed-strings --is-ancestor --ff-only --no-overwrite-ignore origin HEAD FETCH_HEAD -1 -100 -p -m ' +
  '.ua .understand-anything . --full --no-auto-update --language zh --exclude --help --version'
).split(' '))

function displayArg(arg) {
  if (options.has(arg)) return arg
  if (/^(HEAD|FETCH_HEAD)\^\{(commit|tree)\}$/.test(arg)) return "'" + arg + "'"
  if (/^https?:\/\//i.test(arg)) return '<仓库地址>'
  if (arg.startsWith('refs/heads/')) return 'refs/heads/<基准分支>'
  if (arg.startsWith('refs/vibe/')) return 'refs/vibe/<仓库编号>'
  if (arg.startsWith('--grep=')) return '--grep=<检索词>'
  if (/^[a-f0-9]{40,64}(\^\{tree\})?$/i.test(arg)) return '<提交或树对象>'
  if (/^(?:.*[\\/])?(scan-project|prepare-incremental|finalize-incremental|build-graph|validate-graph)\.mjs$/.test(arg))
    return '<UA>/' + arg.split(/[\\/]/).pop()
  return '<参数>'
}

export function gitDisplay(args) {
  return 'git ' + args.map((arg, i) => args[i - 1] === '--branch' ? '<基准分支>' : displayArg(arg)).join(' ')
}

export const nodeProbe = 'node <插件>/graph-node-check.cjs <插件>/vendor/ua'
export function runnerDisplay(command, args) {
  const program = /(?:^|[\\/])node(?:\.exe)?$/i.test(command) ? 'node' : '<自定义运行器>'
  return [program, ...args.slice(0, -2).map(displayArg), ...args.slice(-2).map(arg =>
    ['structural', 'domain', 'full', 'incremental'].includes(arg) ? arg : '<参数>')].join(' ')
}

export function toolDisplay(name, args) {
  if (['bash', 'shell', 'powershell', 'exec_command'].includes(name)) {
    const raw = args?.command ?? args?.cmd
    const tokens = typeof raw === 'string' ? raw.trim().slice(0, 2048).split(/\s+/).slice(0, 32) : []
    const executable = tokens.shift()?.split(/[\\/]/).pop()?.replace(/\.exe$/i, '')
    const program = ['git','node','rg','ls','cat','find','pwd','python','python3','powershell','pwsh','bash','sh','wc','head','tail'].includes(executable)
      ? executable : '<命令>'
    return [name + ' ·', program, ...tokens.map(displayArg)].join(' ')
  }
  const tool = ['read', 'write', 'glob', 'grep', 'edit', 'skill', 'subagent', 'wait_agent', 'todo_write'].includes(name)
    ? name : '其他工具'
  return 'DSH · ' + tool + '（参数已隐藏）'
}
