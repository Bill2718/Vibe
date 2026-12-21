import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline/promises'
import { spawn } from 'node:child_process'
import { deployId, root, run, tar, npm, win, hash, json, lf, sums, install, manifests, snapshot } from './common.mjs'
import { base, baseName, prepare, migrations, archive } from './dist.mjs'
import { checkLock, linuxDependencies } from './dependencies.mjs'

const tips = {
  10: '请检查 Node.js、npm、磁盘空间与目录权限。',
  20: '请核对 tar.exe、基础包版本和 deploy 目录，勿跳过校验。',
  30: '请检查用户级 npm 源、锁文件和目标平台依赖。',
  40: '请检查源码、编辑器构建命令及迁移历史。',
  50: '请核对归档、插件入口或 Skills 清单，解决错误后重新打包。',
  60: '请检查输出空间、目录权限和文件占用。',
}
const choices = ['exit', 'all', 'dist', 'plugin', 'skills', 'check']
export async function main(args, customBase) {
  const ci = args.includes('--ci')
  if (args.filter((a) => a !== '--ci').length > 1) throw Error('请指定一个打包模式')
  let mode = args.find((arg) => arg !== '--ci')
  if (!mode && !ci && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      console.log(
        '\nVibe  |  Windows 本机打包工具\n\n[1] 服务端 + DSH 插件（默认）\n[2] 仅服务端\n[3] 仅插件\n[4] 仅 Skills\n[5] 检查环境\n[0] 退出',
      )
      mode = (await rl.question('请选择，直接回车执行 1 > ')).trim() || '1'
    } finally {
      rl.close()
    }
  }
  if (mode === '0') return
  mode = /^[1-5]$/.test(mode) ? choices[mode] : mode || 'all'
  if (!choices.slice(1).includes(mode)) throw Error('可选 all | dist | plugin | skills | check')
  const id = 'win-' + new Date().toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z-' + randomBytes(4).toString('hex')
  const out = join(root, 'output'),
    logs = join(out, 'logs'),
    logFile = join(logs, id + '.log')
  const work = join(out, '.work', id),
    ready = join(work, 'ready'),
    final = join(out, 'releases', id)
  const source = join(work, 'source'),
    dir = join(work, 'base'),
    target = join(work, 'linux')
  const zip = resolve(customBase || join(root, '.local/windows-pack', base.id, baseName))
  const dist = ['all', 'dist', 'check'].includes(mode),
    plugin = ['all', 'plugin'].includes(mode)
  mkdirSync(logs, { recursive: true })
  function log(msg) {
    const text = String(msg)
      .replace(/npm_[A-Za-z0-9]{20,}/g, '***')
      .replace(/https?:\/\/[^\s]+/gi, '[registry]')
      .replace(/(token|password|authorization)\s*[:=].*/gi, '$1=***')
    console.log(text)
    appendFileSync(logFile, text + '\n')
  }
  let code = 10
  function step(n, msg) {
    code = n
    log(msg)
  }
  mkdirSync(join(out, '.work'), { recursive: true })
  mkdirSync(work)
  try {
    log('Vibe ' + mode + ' ' + id)
    const [major, minor] = process.versions.node.split('.').map(Number)
    if (major !== 24 || minor < 12 || (win && process.arch !== 'x64'))
      throw Error('请使用 Node.js 24.12 或更高的 24.x x64 版本')
    const npmVersion = npm(root, '--version')
    if (Number(npmVersion.split('.')[0]) < 11) throw Error('请使用 Node.js 24 自带 npm 11')
    const disk = statfsSync(out)
    if (disk.bavail * disk.bsize < (dist ? 1024 : 512) * 1024 * 1024) throw Error('磁盘空间不足，请预留 1 GB 以上')
    log('Node ' + process.version + ' / npm ' + npmVersion + ' / ' + process.platform + ' ' + process.arch)
    const info = {
      schemaVersion: 1,
      buildId: id,
      mode,
      createdAt: new Date().toISOString(),
      node: process.version,
      npm: npmVersion,
      tool: json(join(import.meta.dirname, 'package.json')).version,
    }
    if (dist) {
      step(20, '检查 Linux AMD64 基础包 ' + base.id)
      if (mode === 'check') log('插件与 Skills 不需要 Linux 基础包')
      log(run(work, tar, '--version'))
      info.base = { id: base.id, sha256: base.sha256, target: base.target, node: base.node }
    }
    const entries = dist ? prepare(dir, root, zip) : []
    if (dist) {
      const original = json(join(dir, 'dist/package-lock.json')).packages
      const required = original['node_modules/@esbuild/linux-x64']
      if (!required?.integrity) throw Error('基础包缺少 Linux esbuild 摘要')
    }
    if (mode === 'check') {
      log('基础包与本机环境检查通过。未下载项目依赖。')
      return
    }
    step(40, '固定本次源码快照')
    info.source = snapshot(source, dist, plugin, mode === 'skills')
    if (dist && deployId(source) !== base.deploy) throw Error('快照部署模板改变，请重新检查基础包')
    if (dist || plugin) {
      info.shared = Object.fromEntries(
        ['server/snapshot.mjs', 'editor/templates.js', 'editor/legacy.js'].map((f) => [
          f,
          hash(readFileSync(join(source, f))),
        ]),
      )
      if (mode !== 'all') log('单项模式：共享代码或协议变更时请重新成套打包。')
    }
    if (dist && plugin) {
      const server = lf(join(source, 'server/main.ts'))
      const client = lf(join(source, 'plugin/skill-runtime.mjs'))
      const managed = server.match(/system\.requirementSkillProtocol\s*=\s*(\d+)/)?.[1]
      const composition = server.match(/system\.compositionProtocol\s*=\s*(\d+)/)?.[1]
      const accepts = client.match(/protocol\s*===\s*(\d+)/)?.[1]
      const acceptsComposition = client.match(/compositionProtocol\s*===\s*(\d+)/)?.[1]
      if (!managed || !composition || managed !== accepts || composition !== acceptsComposition)
        throw Error('请核对服务端与插件的需求技能及组合协议版本')
      info.protocols = { requirementSkill: Number(managed), composition: Number(composition) }
    }
    if (dist) {
      info.migrations = migrations(source)
      log('迁移比对基线 ' + info.migrations.comparedTo + '，新增 ' + info.migrations.added.length + ' 项')
    }
    step(30, '按锁文件准备构建依赖，请检查 npm 源和网络是否可用')
    const pkg = json(join(source, 'package.json'))
    const lock = join(source, 'package-lock.json')
    checkLock(json(lock))
    info.lock = hash(lf(lock))
    install(source, '--include=dev', '--include=optional')
    if (
      dist &&
      (!existsSync(join(source, 'node_modules/esbuild/bin/esbuild')) ||
        !existsSync(join(source, 'node_modules/@esbuild', process.platform + '-' + process.arch)))
    )
      throw Error('缺少本机 esbuild 平台包，请检查 npm 源的可选依赖')
    mkdirSync(ready)
    const artifacts = join(source, 'artifacts')
    if (dist) {
      const tools = join(work, 'tools')
      const bundled = join(root, '.local/windows-pack', base.id, 'tools')
      let toolHome = bundled
      if (!existsSync(join(bundled, 'node_modules/tar-stream'))) {
        manifests(import.meta.dirname, tools)
        install(tools, '--no-bin-links')
        toolHome = tools
      }
      const stream = createRequire(join(toolHome, 'package.json'))('tar-stream')
      const deps =
        info.lock === base.lock
          ? null
          : linuxDependencies(source, target, json(join(dir, 'dist/package-lock.json')).packages)
      info.dependencies = deps?.changes || []
      info.serverVersion = pkg.version
      info.linuxRuntimeTest = 'not_run'
      step(40, '编译编辑器，组装 Linux 服务端')
      if (pkg.scripts['build:editor'] !== base.editorBuild) throw Error('编辑器构建命令已变化，请核对基础包')
      npm(source, 'run', 'build:editor', '--ignore-scripts')
      await archive({
        stream,
        source,
        dir,
        target,
        deps,
        entries,
        ready,
        id,
        verify: () => step(50, '回读并核验 Dist'),
      })
    }
    if (plugin || mode === 'skills') {
      step(50, plugin ? '打包并验证 DSH 插件' : '生成并回读 Skills')
      if (plugin) {
        info.pluginVersion = json(join(source, 'plugin/package.json')).version
        if (!/^[0-9A-Za-z.+-]+$/.test(info.pluginVersion)) throw Error('无效插件版本')
      }
      run(source, process.execPath, plugin ? 'scripts/package-plugin.mjs' : 'scripts/package-skills.mjs')
      const names = readdirSync(artifacts).filter((n) => n.endsWith('.zip'))
      if (!names.length || (plugin && names.length !== 1)) throw Error('组件输出数量异常')
      for (const n of names) renameSync(join(artifacts, n), join(ready, n))
    }
    step(60, '生成交付清单')
    const names = readdirSync(ready).sort()
    info.checks = { archiveReadback: true, pluginInstall: plugin ? 'passed' : 'not_run' }
    info.artifacts = Object.fromEntries(names.map((n) => [n, hash(readFileSync(join(ready, n)))]))
    writeFileSync(join(ready, 'release.json'), JSON.stringify(info, null, 2) + '\n')
    writeFileSync(join(ready, 'SHA256SUMS'), sums(ready, [...names, 'release.json']))
    mkdirSync(join(out, 'releases'), { recursive: true })
    if (existsSync(final)) throw Error('输出目录冲突，请重新打包')
    renameSync(ready, final)
    log('打包校验通过' + (dist ? '，Linux 运行未验证' : '') + '\n' + final)
    if (win && !ci)
      spawn('explorer.exe', [final], { detached: true, stdio: 'ignore' })
        .on('error', () => {})
        .unref()
  } catch (e) {
    process.exitCode = code
    log('打包失败 [' + code + '] ' + e.message + '\n' + tips[code] + '\n日志 ' + logFile)
  } finally {
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      log('请关闭占用文件后清理 ' + work)
    }
  }
}
