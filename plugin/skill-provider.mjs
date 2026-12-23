import { scopedContent } from './base-skill.mjs'
import { executionRules } from './development.mjs'
import { readFileSync } from 'node:fs'

const name = 'vibe-requirement'
export const designName = 'vibe-design'
export const provider = 'vibe-workbench'
export const resource = (path, skill = name) =>
  readFileSync(new URL('./skills/' + skill + '/' + path, import.meta.url), 'utf8')
function bundledSkill(skill) {
  const [, metadata, content] = resource('SKILL.md', skill).split(/^---$/m)
  return {
    content,
    definition: {
      name: skill,
      provider,
      source: 'bundled',
      description: metadata.match(/description: (.+)/)[1],
      invocation: { userInvocable: true, modelInvocable: true },
      rank: 100,
      locator: skill,
    },
  }
}
export const requirement = bundledSkill(name)
export const design = bundledSkill(designName)
export const skills = [requirement, design, bundledSkill('vibe-detailed-design'), bundledSkill('vibe-development'), bundledSkill('vibe-testing')]

// Analysis-only hosts have no native workflow tools. Keep their manual
// invocation contract and standalone development references.
export function installSkills(ctx, native = !!ctx.tools) {
  const entries = {
    'vibe-requirement':'new 或 edit', 'vibe-design':'design',
    'vibe-detailed-design':'develop (developmentStage=design)',
    'vibe-development':'develop (developmentStage=coding)', 'vibe-testing':'test',
  }
  const catalog = native ? skills.map(({definition, content}) => {
    const entry = '普通对话可用 vibe_connect 的 action=' + entries[definition.name] + ' 打开 Vibe 业务会话，无需操作桌面。'
    return {definition:{...definition, description:definition.description + ' ' + entry}, content}
  }) : skills.map(({definition, content}) => ({
    definition: {...definition, invocation:{userInvocable:true, modelInvocable:false}},
    content: definition.name === 'vibe-development' ? content + '\n' + executionRules : content,
  }))
  return ctx.skills.registerProvider(() => ({
    name: provider,
    list: async () => catalog.map((entry) => entry.definition),
    get: async ({ locator: key }, options) => {
      const entry = catalog.find((skill) => skill.definition.locator === key)
      if (!entry) return
      const selected = native ? await scopedContent(key, options?.scope) : undefined
      return { ...entry.definition, content: selected ?? entry.content }
    },
  }))
}
