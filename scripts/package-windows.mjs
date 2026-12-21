import { main } from './windows-pack/main.mjs'
// Preserve: node scripts/package-windows.mjs [custom-base.zip]
const args = process.argv.slice(2)
const custom = args.find((a) => a.toLowerCase().endsWith('.zip'))
try {
  await main(custom ? ['dist', ...args.filter((a) => a !== custom)] : args, custom)
} catch (e) {
  console.error(e.message)
  process.exitCode = 10
}
