import { z } from 'zod'
import { BUILTIN_TRAITS, CAPABILITY_KEYS } from '@traitverse/content/characters/index'
import type { CapabilityValues, TraitBudgetMode } from '@traitverse/content/characters/index'
import { CharacterTemplateSchema, LIMITS, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import { UnitSchema } from '@traitverse/schema/shared'
import { BASE_TRAITS, BUDGET_EPSILON, characterTraitTotal } from './setupModel'

export const BUILD_STORE = 'traitverse.workshop.v1'
export const BUILD_BYTES = 128 * 1024
const maxBuilds = 24
const capabilities = z.object({
  moveSpeed: UnitSchema, maxEnergy: UnitSchema, perceptionRange: UnitSchema,
  puzzleProficiency: UnitSchema, interactionSkill: UnitSchema, planningCapacity: UnitSchema,
  learningCapacity: UnitSchema, memoryCapacity: UnitSchema,
}).strict()

const buildSchema = z.object({
  kind: z.literal('traitverse-character'),
  version: z.literal(1),
  mode: z.enum(['equal', 'unrestricted']),
  character: CharacterTemplateSchema,
  capabilities,
  customTraits: z.array(TraitDefinitionSchema).max(LIMITS.traits - BASE_TRAITS.length),
}).strict().superRefine((build, ctx) => {
  const known = new Set((build.mode === 'equal' ? BUILTIN_TRAITS : BASE_TRAITS).map(t => t.id))
  const used = new Set(build.character.traits.map(t => t.traitId))
  if (!build.character.name.trim()) ctx.addIssue({ code: 'custom', message: 'Name is empty.' })
  for (const trait of build.customTraits) {
    if (build.mode === 'equal' || known.has(trait.id) || !used.has(trait.id)) {
      ctx.addIssue({ code: 'custom', message: 'Unexpected or repeated trait.' })
    }
    known.add(trait.id)
  }
  if ([...used].some(id => !known.has(id))) {
    ctx.addIssue({ code: 'custom', message: 'Missing trait definition.' })
  }
})
export type CharacterBuild = z.infer<typeof buildSchema>

export function createBuild(character: CharacterTemplate, values: CapabilityValues,
  customTraits: readonly TraitDefinition[], mode: TraitBudgetMode['mode']): CharacterBuild {
  return buildSchema.parse({
    kind: 'traitverse-character', version: 1, mode, character, capabilities: values,
    customTraits: customTraits.filter(t => character.traits.some(entry => entry.traitId === t.id)),
  })
}

export function parseBuild(text: string): CharacterBuild {
  if (new TextEncoder().encode(text).length > BUILD_BYTES) throw new Error('Build exceeds 128 KiB.')
  const result = buildSchema.safeParse(JSON.parse(text))
  if (!result.success) throw new Error('Invalid character build. Check its version, traits and capabilities.')
  return result.data
}

export function readBuilds(text: string | null): CharacterBuild[] {
  if (text === null) return []
  const raw: unknown = JSON.parse(text)
  if (!Array.isArray(raw) || raw.length > maxBuilds) throw new Error('Invalid build library.')
  return raw.map(item => parseBuild(JSON.stringify(item)))
}

export function addBuild(library: readonly CharacterBuild[], build: CharacterBuild): CharacterBuild[] {
  if (library.length >= maxBuilds) throw new Error('Library full. Remove a saved build first.')
  return [...library, parseBuild(JSON.stringify(build))]
}

export function checkBuild(build: CharacterBuild, budget: TraitBudgetMode, shared: CapabilityValues,
  catalog: readonly TraitDefinition[]): readonly TraitDefinition[] {
  if (build.mode !== budget.mode) {
    throw new Error(`Switch to ${build.mode === 'equal' ? 'Balanced' : 'Sandbox'} mode to use this build’s trait definitions.`)
  }
  if (budget.mode === 'equal') {
    if (Math.abs(characterTraitTotal(build.character) - budget.budget) > BUDGET_EPSILON) {
      throw new Error('This build uses a different point budget. Match its budget before adding it.')
    }
    if (CAPABILITY_KEYS.some(key => build.capabilities[key] !== shared[key])) {
      throw new Error('This build must match the shared capabilities for Balanced mode.')
    }
  }
  const additions = build.customTraits.filter(trait => {
    const existing = catalog.find(t => t.id === trait.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(trait)) {
      throw new Error(`A different trait already uses the ID “${trait.id}”.`)
    }
    return !existing
  })
  if (catalog.length + additions.length > LIMITS.traits) throw new Error('Too many custom traits.')
  return additions
}

export function copyCharacter(character: CharacterTemplate, pool: readonly CharacterTemplate[]): CharacterTemplate {
  const used = new Set(pool.map(c => c.id))
  if (!used.has(character.id)) return character
  for (let index = 2; ; index++) {
    const suffix = `-${index}`
    const id = character.id.slice(0, 48 - suffix.length) + suffix
    if (!used.has(id)) {
      return CharacterTemplateSchema.parse({
        ...character, id, name: `${character.name.slice(0, 80 - suffix.length)} ${index}`,
      })
    }
  }
}
