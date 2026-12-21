import { createRequire } from 'node:module'
// Reuse a pinned Linux runtime without extracting its symlinks or POSIX modes on NTFS.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync, renameSync, copyFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const baseName = 'Vibe-dist-v0.5.0-rc.2-offline.11-dist-amd64.zip'
const base = resolve(process.argv[2] || join(root, '.local', baseName))
const hash = data => createHash('sha256').update(data).digest('hex')
const text = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(f => f.isFile() && !f.name.startsWith('.'))
  .map(f => join(f.parentPath, f.name).slice(dir.length + 1).replaceAll('\\', '/'))
  .filter(path => !path.split('/').some(part => part.startsWith('.') || part === 'node_modules')).sort()
function fingerprint(dir) {
  const path = join(root, dir)
  return hash(JSON.stringify(files(path).map(f => [f, hash(text(join(path, f)))])))
}
function build(work) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('请安装 Node.js 24 LTS')
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'bsdtar'
  const run = (...args) => execFileSync(tar, args, { cwd: work, stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE:'1' } })
  if (!existsSync(base)) throw Error('请将 ' + baseName + ' 放入项目的 .local 目录。')
  console.log('1/4 校验 Linux AMD64 基础包和项目依赖')
  if (hash(readFileSync(base)) !== '065ebdc140f532ae7c9ec434e235aff1ee2fcd44fcc4e070e3215bc659bf9ca7')
    throw Error('基础包校验失败，请使用官方 offline.11 原始 ZIP。')
  if (fingerprint('deploy') !== '6c89b763b3ffeff011670d4b5993f66b6ecb412d264d75a6e9ae677247559c08')
    throw Error('部署文件已变化，请使用完整构建流程重新制作基础包。')
  copyFileSync(base, join(work, 'base.zip'))
  run('-xf', 'base.zip')
  run('-xf', 'dist.tar.gz', 'dist/package.json', 'dist/package-lock.json', 'dist/server/migrations')
  const dist = join(work, 'dist')
  const manifest = path => {
    const { scripts, ...rest } = JSON.parse(text(join(path, 'package.json')))
    return JSON.stringify([rest, scripts['build:editor']])
  }
  if (manifest(root) !== manifest(dist) || text(join(root,'package-lock.json')) !== text(join(dist,'package-lock.json')))
    throw Error('依赖或构建配置变化，不能复用此 Linux 环境。请使用完整构建流程。')
  for (const file of files(join(dist,'server/migrations'))) {
    const path = 'server/migrations/' + file
    if (!existsSync(join(root,path)) || text(join(root,path)) !== text(join(dist,path)))
      throw Error('请保留已发布迁移并新增 SQL 文件。检查 ' + path)
  }
  console.log('2/4 收集当前前后端代码与数据库迁移')
  for (const folder of ['server', 'web', 'skills']) {
    const dir = join(root, folder)
    for (const file of files(dir)) {
      if (/^(editor-chunks\/|editor\.bundle\.)/.test(file) || !/^(?:icons\/LICENSE|.+\.(?:m?js|m?ts|sql|md|yaml|css|html|svg|png|jpe?g|woff2?|ico|webp|json))$/i.test(file)) continue
      const dest = join(dist, folder, file)
      mkdirSync(dirname(dest), {recursive:true})
      if (/\.sql$/i.test(file)) writeFileSync(dest, text(join(dir,file)))
      else copyFileSync(join(dir,file), dest)
    }
  }
  if (fingerprint('editor') === '59d728045c7736898daaf324410e2363768d3be5a5d67a5816adfc7bb850786d') {
    run('-xf', 'dist.tar.gz', 'dist/web/editor.bundle.js', 'dist/web/editor.bundle.css', 'dist/web/editor-chunks')
  } else {
    const cli = join(root, 'node_modules/esbuild/package.json')
    if (!existsSync(cli)) throw Error('编辑器源码已修改，请先在项目目录执行 npm.cmd ci 再打包。')
    const { buildSync } = createRequire(import.meta.url)('esbuild')
    buildSync({absWorkingDir:root, entryPoints:['editor/index.js'], bundle:true, format:'esm', splitting:true,
      minify:true, outdir:join(dist,'web'), entryNames:'editor.bundle', chunkNames:'editor-chunks/[name]-[hash]'})
  }
  console.log('3/4 合并 Linux 运行环境，保留文件权限和链接')
  run('-cf','runtime.tar','--exclude','dist/server','--exclude','dist/web','--exclude','dist/skills','@dist.tar.gz')
  run('-czf','dist.tar.gz','@runtime.tar','dist/server','dist/web','dist/skills')
  // Fail closed if a nonstandard tar ignored the archive import or path filters.
  const content = execFileSync(tar,['-tf','dist.tar.gz'],{cwd:work,encoding:'utf8',maxBuffer:16*1024*1024}).split(/\r?\n/)
  for (const required of ['dist/runtime/node','dist/node_modules/pg/package.json','dist/server/main.ts','dist/web/index.html','dist/web/editor.bundle.js','dist/skills/vibe-detailed-design/vibe.yaml']) {
    if (content.filter(entry => entry === required).length !== 1) throw Error('请检查系统 tar 版本或缺失文件 ' + required)
  }
  const tag = 'local-' + new Date().toISOString().replace(/\D/g,'')
  const zip = 'Vibe-dist-' + tag + '-amd64.zip'
  writeFileSync(join(work,'IMAGE_TAG'), tag + '\n')
  const entries = text(join(work,'SHA256SUMS')).trim().split('\n').map(line => line.slice(66))
  const sums = names => names.map(f => hash(readFileSync(join(work,f))) + '  ' + f + '\n').join('')
  writeFileSync(join(work,'SHA256SUMS'), sums(entries))
  console.log('4/4 生成 ZIP 和 SHA256SUMS')
  run('-acf', zip, '--options', 'zip:compression=store', 'SHA256SUMS', ...entries, 'vibe.env')
  const out = join(root, 'output', 'releases', tag)
  mkdirSync(out,{recursive:true})
  writeFileSync(join(out,'SHA256SUMS'), sums([zip]))
  renameSync(join(work,zip), join(out,zip))
  console.log('打包完成 / Output:', out)
}
const parent = join(root, 'output')
mkdirSync(parent,{recursive:true})
const work = mkdtempSync(join(parent,'.dist-'))
try { build(work) }
catch (err) { console.error('打包失败 / Build failed:', err.message); process.exitCode = 1 }
finally { rmSync(work,{recursive:true,force:true}) }
