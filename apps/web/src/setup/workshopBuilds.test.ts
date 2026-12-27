import { describe, expect, it } from 'vitest'
import { BUILTIN_TRAITS, EQUAL_DEFAULT_CAPABILITIES, PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import { OBSTACLE_COURSE_CONFIGURATION } from '@traitverse/content/catalog/index'
import { addBuild, checkBuild, copyCharacter, createBuild, parseBuild, readBuilds } from './workshopBuilds'
import { balancedCharacter, buildSetupConfiguration, characterTraitTotal, resolveTeams } from './setupModel'
import { movePoints } from './allocation'

const template = PRESET_CHARACTERS[0]!
const balanced = { mode: 'equal', budget: 3 } as const
const neutral = EQUAL_DEFAULT_CAPABILITIES
const sample = createBuild(template, neutral, [], 'equal')

describe('character workshop', () => {
  it('reconciles the course Hard Work alias and redistributes points without exceeding any cap', () => {
    const character = balancedCharacter(OBSTACLE_COURSE_CONFIGURATION.characters[0]!, 3)
    expect(character.traits.map(t => t.traitId)).toEqual(BUILTIN_TRAITS.map(t => t.id))
    const traits = movePoints(character.traits, 'ego', 1, 3)
    expect(traits[0]?.intensity).toBe(1)
    expect(characterTraitTotal({ ...character, traits })).toBeCloseTo(3, 10)
    expect(traits.every(t => t.intensity >= 0 && t.intensity <= 1)).toBe(true)
  })

  it('saves distinct bounded copies and rejects invalid references, duplicate traits and skewed capabilities', () => {
    const copy = copyCharacter(template, PRESET_CHARACTERS)
    expect(copy.id).toBe('mara-2')
    expect(copyCharacter(template, [...PRESET_CHARACTERS, copy]).id).toBe('mara-3')
    expect(copy.traits).toEqual(template.traits)
    expect(readBuilds(JSON.stringify(addBuild([], sample)))).toEqual([sample])
    expect(() => addBuild(Array.from({ length: 24 }, () => sample), sample)).toThrow()
    for (const bad of [
      { ...sample, version: 2 },
      { ...sample, character: { ...template, traits: [{ traitId: 'missing', intensity: 1 }] } },
      { ...sample, character: { ...template, traits: [...template.traits, template.traits[0]] } },
      { ...sample, capabilities: { ...neutral, moveSpeed: 2 } },
      { ...sample, customTraits: [BUILTIN_TRAITS[0]] },
    ]) expect(() => parseBuild(JSON.stringify(bad))).toThrow()
    expect(() => checkBuild(sample, { mode: 'equal', budget: 2 }, neutral, BUILTIN_TRAITS)).toThrow()
    expect(() => checkBuild(sample, balanced, { ...neutral, moveSpeed: 1 }, BUILTIN_TRAITS)).toThrow()
    expect(() => checkBuild(sample, { mode: 'unrestricted' }, neutral, BUILTIN_TRAITS)).toThrow()
  })

  it('only imports referenced sandbox traits and detects conflicting definitions', () => {
    const custom = { ...BUILTIN_TRAITS[0]!, id: 'special' }
    const customBuild = createBuild({
      ...template, traits: [{ traitId: custom.id, intensity: 0.6 }],
    }, neutral, [custom, { ...custom, id: 'unrelated' }], 'unrestricted')
    const copy = parseBuild(JSON.stringify(customBuild))
    expect(checkBuild(copy, { mode: 'unrestricted' }, neutral, BUILTIN_TRAITS)).toEqual([custom])
    expect(() => checkBuild(copy, { mode: 'unrestricted' }, neutral, [{ ...custom, name: 'Other' }])).toThrow()
  })

  it('preserves the untouched demo and attaches tuned capability profiles to actual launches', () => {
    const original = OBSTACLE_COURSE_CONFIGURATION
    const input = { scenarioId: 'obstacle-course', characters: original.characters, seed: original.seed, pristineTemplateSet: 'course' } as const
    const untouched = buildSetupConfiguration(input)
    expect(untouched.ok && untouched.config).toEqual(original)
    const tuned = buildSetupConfiguration({ ...input, capabilityConfig: { mode: 'equal', shared: { moveSpeed: 0.75 } } })
    expect(tuned.ok && tuned.config.runtime?.capabilitiesByCharacterId?.ada?.moveSpeed).toBe(0.75)
    expect(tuned.ok && tuned.config.runtime?.adaptive).toBe(true)
    const unfair = buildSetupConfiguration({
      ...input, budgetMode: balanced, characters: PRESET_CHARACTERS, pristineTemplateSet: 'presets',
      capabilityConfig: { mode: 'configured', perCharacter: { mara: { moveSpeed: 1 } } },
    })
    expect(unfair.ok).toBe(false)
  })

  it('keeps team membership independent of physical start shuffle and checks every member', () => {
    const characters = [...OBSTACLE_COURSE_CONFIGURATION.characters.slice(0, 2), template]
    const teamAssignments = { mara: 'amber' }
    const teams = resolveTeams(characters, teamAssignments, [])
    const input = { scenarioId: 'coop-gate', characters, teamAssignments, seed: 123 } as const
    const result = buildSetupConfiguration({ ...input, randomizeOrder: true })
    expect(result.ok && result.ruleset?.teams).toEqual(teams)
    expect(teams.find(team => team.id === 'amber')?.memberTemplateIds).toContain('mara')
    expect(buildSetupConfiguration({ ...input, teamAssignments: { mara: 'unknown' } }).ok).toBe(false)
    expect(buildSetupConfiguration({ ...input, teamAssignments: { ada: 'amber', mara: 'amber' } }).ok).toBe(false)
  })
})
