import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { readdir, readFile, lstat } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { parseDocument } from 'yaml'
import { fromBufferPromise } from 'yauzl'
import { ZipFile } from 'yazl'
import { z } from 'zod'
import { check, Problem } from './core.ts'

export const stages = z.enum(['req', 'design', 'devDesign', 'dev', 'test'])
export type Stage = z.infer<typeof stages>
export type Files = Record<string, string>
export const spec = {
  req: ['vibe-requirement', 'vibe_requirement', 'new edit draft review', 6],
  design: ['vibe-design', 'vibe_design', 'new investigate draft review', 5],
  devDesign: ['vibe-detailed-design', 'vibe_dev', 'investigate design review revise', 4],
  dev: ['vibe-development', 'vibe_dev', 'investigate plan implement test review deliver', 6],
  test: ['vibe-testing', 'vibe_test', 'new retest report', 6],
} as const
const MB = 1024 * 1024
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
function valid(value: unknown, message: string): asserts value {
  check(value, message, 400)
}
function pathCheck(path: string) {
  valid(
    path.length <= 210 &&
      path === path.normalize('NFC') &&
      path
        .split('/')
        .every(
          (p) =>
            /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p) &&
            !/[. ]$/.test(p) &&
            !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
        ),
    '不支持的文件路径或名称',
  )
}
function yaml(text: string, path: string) {
  valid(Buffer.byteLength(text) <= 64 * 1024, path + ' 超过 64 KB')
  try {
    const doc = parseDocument(text)
    if (!doc.errors.length && !doc.warnings.length) return doc.toJS({ maxAliasCount: 0 })
  } catch {}
  throw new Problem(400, path + ' 格式无效，请检查 YAML 和重复字段')
}
function validateFiles(files: Files) {
  const names = Object.keys(files).sort()
  valid(names.length > 0 && names.length <= 200, '每包须有 1～200 个文件')
  const seen = new Set<string>()
  let size = 0
  for (const path of names) {
    pathCheck(path)
    valid(
      /^(SKILL\.md|vibe\.yaml|(?:prompts|references|examples)\/[^/]+\.md|assets\/templates\/[^/]+\.yaml)$/.test(
        path,
      ),
      path + ' 不在允许的文档目录或类型内',
    )
    valid(!seen.has(path.toLowerCase()), path + ' 文件名冲突')
    seen.add(path.toLowerCase())
    const value = files[path]
    valid(
      typeof value === 'string' &&
        value.trim() &&
        !value.includes('\0') &&
        value === Buffer.from(value).toString(),
      path + ' 不是有效正文',
    )
    size += Buffer.byteLength(value)
    valid(size <= 20 * MB, '单包解压后超过 20 MB')
    valid(
      !/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[\w-]{16,}|(?:api[_-]?key|password|secret|access[_-]?token)\s*["']?\s*[:=]\s*["']?[^\s"']{6,}|Bearer\s+[\w.-]{12,}/i.test(
        value,
      ),
      path + ' 疑似含凭据，请改用受管连接',
    )
    valid(!/\{\{|\$\{/.test(value), path + ' 含未注册变量')
  }
  return names
}

export function inspectPack(stage: Stage, files: Files) {
  const paths = validateFiles(files)
  const [name, tool, actions, fieldCount] = spec[stage]
  const front = files['SKILL.md']?.match(/^\uFEFF?---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/)
  valid(front && front[2].trim(), '缺少 SKILL.md 或其头部、正文不完整')
  const header = yaml(front[1], 'SKILL.md')
  valid(
    header?.name === name && typeof header.description === 'string' && header.description.trim(),
    'SKILL.md 名称与阶段不符或缺少描述',
  )
  const hashes = Object.fromEntries(paths.map((path) => [path, sha(files[path])]))
  const digest = sha(JSON.stringify(hashes))
  const used = new Set(['SKILL.md', 'vibe.yaml'])
  const issues: string[] = []
  if (!files['vibe.yaml']) {
    valid(paths.length === 1, '缺少 vibe.yaml')
    issues.push('请补齐 vibe.yaml、动作与成果模板后发布')
  } else {
    const manifest = z
      .strictObject({
        format: z.literal(1),
        stage: z.literal(stage),
        tool: z.literal(tool),
        actions: z.record(z.string(), z.array(z.string()).min(1)),
        template: z.literal('assets/templates/result.yaml'),
      })
      .safeParse(yaml(files['vibe.yaml'], 'vibe.yaml'))
    valid(manifest.success, 'vibe.yaml 阶段、工具、模板或动作格式错误')
    const map = manifest.data.actions
    valid(
      Object.keys(map).length === actions.split(' ').length &&
        actions.split(' ').every((a) => Object.hasOwn(map, a)),
      'vibe.yaml 动作清单与阶段不符',
    )
    for (const [action, refs] of Object.entries(map)) {
      valid(new Set(refs).size === refs.length, 'vibe.yaml 重复引用 ' + action)
      for (const path of refs) {
        valid(
          /^(prompts|references)\//.test(path) && Object.hasOwn(files, path),
          'vibe.yaml ' + action + ' 引用无效文件 ' + path,
        )
        used.add(path)
      }
    }
    const template = manifest.data.template
    valid(files[template], '缺少 ' + template)
    const result = z
      .strictObject({
        stage: z.literal(stage),
        fields: z.array(z.string().trim().min(1).max(80)).length(fieldCount),
      })
      .safeParse(yaml(files[template], template))
    valid(
      result.success && new Set(result.data.fields).size === fieldCount,
      template + ' 阶段、字段数量或字段名称错误',
    )
    used.add(template)
  }
  return {
    stage,
    name,
    digest,
    hashes,
    issues,
    unused: paths.filter((p) => !used.has(p) && !p.startsWith('examples/')),
  }
}

export async function defaults() {
  return Promise.all(
    stages.options.map(async (stage) => {
      const root = new URL('../skills/' + spec[stage][0] + '/', import.meta.url)
      const files: Files = {}
      for (const path of await readdir(root, { recursive: true })) {
        if (path.split('/').some((s) => s.startsWith('.'))) continue
        const file = new URL(path.replaceAll('\\', '/'), root)
        const stat = await lstat(file)
        if (stat.isDirectory()) continue
        valid(stat.isFile(), '种子包不接受链接')
        files[path.replaceAll('\\', '/')] = await readFile(file, 'utf8')
      }
      const summary = inspectPack(stage, files)
      valid(!summary.issues.length && !summary.unused.length, '默认包缺少配置或包含未引用文件 ' + stage)
      return { ...summary, files }
    }),
  )
}

export async function archive(packs: { stage: Stage; files: Files }[]) {
  const zip = new ZipFile()
  const data = buffer(zip.outputStream as NodeJS.ReadableStream)
  for (const { stage, files } of packs) {
    for (const path of Object.keys(files).sort()) {
      zip.addBuffer(Buffer.from(files[path]), spec[stage][0] + '/' + path, {
        mtime: new Date(2000, 0, 1),
        mode: 0o100644,
      })
    }
  }
  zip.end()
  return data
}

// Read entries in memory. Never extract supplied paths into a working directory.
export async function unpack(input: Buffer, target?: Stage) {
  const count = target ? 1 : stages.options.length
  valid(Buffer.isBuffer(input) && input.length <= count * 5 * MB, 'ZIP 类型或压缩大小不符合要求')
  const groups = new Map<Stage, Files>()
  const sizes = new Map<Stage, number>()
  const compressed = new Map<Stage, number>()
  const seen = new Set<string>()
  try {
    const zip = await fromBufferPromise(input, { strictFileNames: true, validateEntrySizes: true })
    valid(zip.entryCount <= count * 250, 'ZIP 条目过多')
    for await (const entry of zip.eachEntry()) {
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000
      const directory = entry.fileName.endsWith('/')
      const path = directory ? entry.fileName.slice(0, -1) : entry.fileName
      pathCheck(path)
      valid(
        !entry.isEncrypted() && (!kind || kind === (directory ? 0x4000 : 0x8000)),
        '拒绝加密文件、链接及特殊文件',
      )
      valid(!seen.has(path.toLowerCase()), 'ZIP 路径重复 ' + path)
      seen.add(path.toLowerCase())
      if (directory) {
        valid(!entry.uncompressedSize, '目录不能包含数据')
        continue
      }
      const [folder, ...parts] = path.split('/')
      const named = stages.options.find((s) => spec[s][0] === folder)
      const stage = target ?? named
      valid(stage && (!named || named === stage), 'ZIP 目录与目标阶段不符')
      const relative = named ? parts.join('/') : path
      const files = groups.get(stage) ?? Object.create(null)
      valid(!Object.hasOwn(files, relative) && Object.keys(files).length < 200, '重复文件或单包文件数超限')
      const total = (sizes.get(stage) ?? 0) + entry.uncompressedSize
      const packed = (compressed.get(stage) ?? 0) + entry.compressedSize
      valid(total <= 20 * MB && packed <= 5 * MB, '单包大小超限')
      sizes.set(stage, total)
      compressed.set(stage, packed)
      const data = await buffer(await zip.openReadStreamPromise(entry))
      valid(data.length === entry.uncompressedSize && crc32(data) === entry.crc32, '文件内容损坏 ' + relative)
      files[relative] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
      groups.set(stage, files)
    }
    valid(groups.size === count, '请上传完整的五包集合或选择单个阶段')
    return Array.from(groups, ([stage, files]) => ({ ...inspectPack(stage, files), files }))
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(400, 'ZIP 损坏、路径不合法或文件不是 UTF-8 文本')
  }
}

// Preview and trial share a single deterministic assembly order. Only referenced
// documents are included, never the examples or the complete archive.
export function previewPack(stage: Stage, files: Files, requested?: unknown) {
  const summary = inspectPack(stage, files)
  valid(!summary.issues.length, summary.issues.join('，'))
  const actions = spec[stage][2].split(' ')
  const action = requested ?? actions[0]
  valid(typeof action === 'string' && actions.includes(action), '动作不属于本阶段')
  const manifest = yaml(files['vibe.yaml'], 'vibe.yaml')
  const steps = stage === 'req' && ['new', 'edit'].includes(action) ? [action, 'draft', 'review'] : [action]
  const paths = [
    ...new Set<string>(['SKILL.md', ...steps.flatMap((key) => manifest.actions[key]), manifest.template]),
  ]
  const content = paths.map((path) => '## ' + path + '\n' + files[path]).join('\n\n')
  return {
    stage,
    action,
    actions,
    files: paths.map((path) => ({ path, sha256: summary.hashes[path] })),
    digest: summary.digest,
    sha256: sha(content),
    content,
    trialSizeOk: Buffer.byteLength(content) <= 64 * 1024,
  }
}

// Keep the mapping inside the hashed snapshot. Nested model calls use only their action's files.
export function stageSnapshot(stage: Exclude<Stage, 'req'>, files: Files, retest = false) {
  const summary = inspectPack(stage, files)
  valid(!summary.issues.length, '阶段配置不完整')
  const manifest = yaml(files['vibe.yaml'], 'vibe.yaml')
  const steps = stage === 'test' ? [retest ? 'retest' : 'new', 'report'] : spec[stage][2].split(' ')
  const actions = Object.fromEntries(steps.map((key) => [key, manifest.actions[key]]))
  const paths = [...new Set<string>(['SKILL.md', ...steps.flatMap((key) => actions[key]), manifest.template])]
  const content = JSON.stringify({ actions, files: Object.fromEntries(paths.map((path) => [path, files[path]])) })
  check(Buffer.byteLength(content) <= 64 * 1024, '阶段运行正文超过 64 KiB，请精简后重新发布', 409)
  return {
    content,
    digest: summary.digest,
    sha256: sha(content),
    files: paths.map((path) => ({ path, sha256: summary.hashes[path] })),
  }
}
