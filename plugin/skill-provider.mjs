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
    content: skill === 'vibe-development' ? content + '\n' + executionRules : content,
    definition: {
      name: skill,
      provider,
      source: 'bundled',
      description: metadata.match(/description: (.+)/)[1],
      invocation: { userInvocable: true, modelInvocable: false },
      rank: 100,
      locator: skill,
    },
  }
}
export const requirement = bundledSkill(name)
export const design = bundledSkill(designName)
export const skills = [requirement, design, bundledSkill('vibe-detailed-design'), bundledSkill('vibe-development'), bundledSkill('vibe-testing')]

export function installSkills(ctx) {
  return ctx.skills.registerProvider(() => ({
    name: provider,
    list: async () => skills.map((entry) => entry.definition),
    get: async ({ locator: key }) => {
      const entry = skills.find((skill) => skill.definition.locator === key)
      return entry ? { ...entry.definition, content: entry.content } : undefined
    },
  }))
}
