// Build display strings from the actual argv, not stderr or shell interpolation.
// Only fixed switches and known public names survive. Values are never replayed.
const options = new Set((
  '-c core.longpaths=true core.hooksPath=/dev/null protocol.file.allow=never core.fsmonitor=false ' +
  'submodule.recurse=false user.name=Vibe commit.gpgSign=false ' +
  'diff --shortstat ls-remote init fetch checkout rev-parse ls-tree update-ref mktree commit-tree log status ' +
  'clone merge merge-base branch config --get remote.origin.url --show-current --single-branch --no-local ' +
  '--branch --exit-code --heads -- --progress --no-tags --no-recurse-submodules --verify --quiet --detach ' +
  '--name-only --porcelain --untracked-files=no --untracked-files=normal --format=%s --format=%H%x09%as%x09%s ' +
  '--fixed-strings --is-ancestor --ff-only --no-overwrite-ignore origin HEAD FETCH_HEAD -1 -100 -p -m ' +
  '. --help --version'
).split(' '))

function displayArg(arg) {
  if (options.has(arg)) return arg
  if (/^(HEAD|FETCH_HEAD)\^\{(commit|tree)\}$/.test(arg)) return "'" + arg + "'"
  if (/^https?:\/\//i.test(arg)) return '<仓库地址>'
  if (arg.startsWith('refs/heads/')) return 'refs/heads/<基准分支>'
  if (arg.startsWith('refs/vibe/')) return 'refs/vibe/<仓库编号>'
  if (arg.startsWith('--grep=')) return '--grep=<检索词>'
  if (/^[a-f0-9]{40,64}(\^\{tree\})?$/i.test(arg)) return '<提交或树对象>'
  return '<参数>'
}

export function gitDisplay(args) {
  return 'git ' + args.map((arg, i) => args[i - 1] === '--branch' ? '<基准分支>' : displayArg(arg)).join(' ')
}
