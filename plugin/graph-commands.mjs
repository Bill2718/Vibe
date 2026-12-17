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
  if (/^(?:.*[\\/])?(scan-project|prepare-structure|compute-batches|extract-import-map|extract-structure|materialize-batch|complete-batch|validate-full-analysis|finalize-full|finalize-review|build-fingerprints|normalize-tour|prepare-incremental|finalize-incremental|build-graph|validate-graph)\.mjs$/.test(arg))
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

// Tool identifiers come from the host. Never use an argument, job label or
// model-generated task title as a display name.
export function toolName(name) {
  return typeof name === 'string' && name ? name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 200) : '未提供工具名'
}
const programs = new Set(('git node rg ls cat find pwd python python3 py powershell pwsh bash sh wc head tail ' +
  'cd echo cmd npm pnpm yarn npx jq sed awk grep dir type where tar curl java dotnet cargo go uv bun deno').split(' '))

function commandToken(raw) {
  const token = raw.replace(/^(["'])(.*)\1$/, '$2')
  const base = token.split(/[\\/]/).pop().replace(/\.exe$/i, '')
  if (programs.has(base.toLowerCase()) || /^(Get-ChildItem|Get-Content|Select-String|Set-Location|Get-Location|Test-Path|Write-Output|Get-Command|Resolve-Path|Measure-Object|Select-Object|Where-Object|ForEach-Object|Get-Item|Get-Process|Out-File|ConvertFrom-Json|ConvertTo-Json|Start-Process|Wait-Process)$/i.test(base)) return base
  if (/^(merge-batch-graphs|merge-subdomain-graphs)\.py$/.test(base)) return '<UA>/' + base
  if (/^(?:-3|-I|-NoProfile|-Command|-File|-Path|-LiteralPath|-Filter|-Recurse|-Force|-Raw|-ErrorAction|--exclude-analysis-data|--short|--stat|--oneline|--files|--json|--no-ignore|--hidden|--no-pager|ls-files|show|grep|add|pull|push|switch|restore|reset|--all|--cached|--name-status|--abbrev-ref|--is-inside-work-tree|-C|-z|-r|-n|&&|\|\||[&|;])$/.test(token)) return token
  return displayArg(token)
}

export function toolCommand(name, args) {
  const raw = args?.command ?? args?.cmd ?? args?.argv ?? (name === 'terminal_send' ? args?.text : undefined)
  if (Array.isArray(raw) && raw.length && raw.every(s => typeof s === 'string'))
    return raw.slice(0, 64).map(commandToken).join(' ') + (raw.length > 64 ? ' …' : '')
  if (typeof raw !== 'string' || !raw.trim()) return null
  // Preserve quoted Windows paths as single arguments. Do not evaluate shell syntax.
  const tokens = raw.slice(0,4096).match(/"[^"]*"|'[^']*'|&&|\|\||[&|;\n]|[^\s&|;]+/g) || []
  return tokens.slice(0,64).map(t => t === '\n' ? ';' : commandToken(t)).join(' ') +
    (tokens.length > 64 || raw.length > 4096 ? ' …' : '')
}

export function toolDisplay(name, args) {
  const command = toolCommand(name, args)
  return command ? toolName(name) + ' · ' + command : 'DSH · ' + toolName(name) + '（未提供命令）'
}
