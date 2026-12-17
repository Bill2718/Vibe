// Runs locally for the knowledge administrator. No user or
// server text is interpolated in the task sent to the headless profile.
import { graphTask, checkArtifact } from './graph-task.mjs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { runGraphCommand } from './graph-build.mjs'

const [root, stage, mode] = process.argv.slice(2)
if (
  !root ||
  !isAbsolute(root) ||
  !['structural', 'domain'].includes(stage) ||
  !['full', 'incremental'].includes(mode)
)
  throw Error('请检查 UA 插件路径和分析参数')
const controller = new AbortController()
process.once('SIGTERM', () => controller.abort())
process.once('SIGINT', () => controller.abort())
process.env.PATH = dirname(process.execPath) + delimiter + (process.env.PATH || '')
process.env.UA_NO_UPDATE_CHECK = '1'
process.env.DSH_PERMISSION_MODE = 'workspace-write'
const task = await graphTask(root, stage, mode)
await runGraphCommand('dsh', ['--profile', 'headless', task], { node: process.execPath, signal: controller.signal })
await checkArtifact(process.cwd(), stage)
