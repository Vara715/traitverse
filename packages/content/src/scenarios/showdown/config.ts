import {
  BUILTIN_TRAITS,
  validateCharacterLineup,
} from '@traitverse/content/characters/index'
import type { CapabilityConfig, CapabilityValues, TraitBudgetMode } from '@traitverse/content/characters/index'
import {
  SCENARIO_EXTENSIONS_BY_ID,
  buildObstacleCourseConfiguration,
  loadCourseRuleset,
  validateScenarioExtensions,
} from '@traitverse/content/catalog/index'
import type { CourseRulesetSpec, ScenarioAuthoringExtensions } from '@traitverse/content/catalog/index'
import { CharacterTemplateSchema, parseConfiguration } from '@traitverse/schema/index'
import type { CharacterTemplate, Configuration, TraitDefinition, V3Options } from '@traitverse/schema/index'
import { SeedSchema } from '@traitverse/schema/shared'
import {
  SHOWDOWN_CHARACTERS,
  SHOWDOWN_DEFAULT_BUDGET_MODE,
  buildShowdownCapabilities,
} from './characters'
import { SHOWDOWN_CHALLENGE_BY_ID, getShowdownCuratedScenario } from './challenges'
import type { ShowdownChallenge, ShowdownChallengeId } from './challenges'
import {
  SHOWDOWN_DEFAULT_ROTATION_OFFSET,
  SHOWDOWN_DEFAULT_START_ARRANGEMENT,
  assignShowdownStarts,
} from './starts'
import type { ShowdownStartArrangement, ShowdownStartAssignment } from './starts'
import {
  createDefaultShowdownEvolution,
  createDefaultShowdownUncertainty,
  createDefaultShowdownWorldObjects,
  buildShowdownV3Options,
} from './v3'
import type {
  ShowdownEvolutionSettings,
  ShowdownUncertaintySettings,
  ShowdownWorldObjectSettings,
} from './v3'

export interface ShowdownBuildInput {
  readonly challengeId: ShowdownChallengeId
  readonly seed?: number
  readonly characters?: readonly CharacterTemplate[]
  readonly traits?: readonly TraitDefinition[]
  readonly budgetMode?: TraitBudgetMode
  readonly startArrangement?: ShowdownStartArrangement
  readonly rotationOffset?: number
  readonly capabilityConfig?: CapabilityConfig
  readonly tickLimit?: number | null
  readonly uncertainty?: ShowdownUncertaintySettings
  readonly evolution?: ShowdownEvolutionSettings
  readonly worldObjects?: ShowdownWorldObjectSettings
  readonly extensions?: ScenarioAuthoringExtensions
  readonly rulesetOverrides?: Partial<CourseRulesetSpec>
}

export interface ShowdownBuildSuccess {
  readonly ok: true
  readonly config: Configuration
  readonly challenge: ShowdownChallenge
  readonly capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
  readonly startAssignments: readonly ShowdownStartAssignment[]
  readonly v3: V3Options
  readonly ruleset: CourseRulesetSpec
  readonly extensions: ScenarioAuthoringExtensions | null
}

export interface ShowdownBuildFailure {
  readonly ok: false
  readonly errors: readonly string[]
}

export type ShowdownBuildResult = ShowdownBuildSuccess | ShowdownBuildFailure

function splitShowdownTeams(characterIds: readonly string[]): CourseRulesetSpec['teams'] {
  const first = characterIds.filter((_, index) => index % 2 === 0)
  const second = characterIds.filter((_, index) => index % 2 === 1)
  return [
    { id: 'squad_alpha', name: 'Squad Alpha', memberTemplateIds: first },
    { id: 'squad_beta', name: 'Squad Beta', memberTemplateIds: second },
  ]
}

export function showdownTeamAssignments(characterIds: readonly string[]): Readonly<Record<string, string>> {
  const result: Record<string, string> = {}
  characterIds.forEach((id, index) => {
    result[id] = index % 2 === 0 ? 'squad_alpha' : 'squad_beta'
  })
  return Object.freeze(result)
}

export function buildShowdownConfiguration(input: ShowdownBuildInput): ShowdownBuildResult {
  const challenge = SHOWDOWN_CHALLENGE_BY_ID[input.challengeId]
  if (!challenge) return { ok: false, errors: [`Unknown showdown challenge: ${input.challengeId}`] }

  const seedResult = SeedSchema.safeParse(input.seed ?? challenge.defaultSeed)
  if (!seedResult.success) return { ok: false, errors: ['Seed must be an unsigned 32-bit integer.'] }
  const seed = seedResult.data

  const traits = input.traits ?? BUILTIN_TRAITS
  const budgetMode = input.budgetMode ?? SHOWDOWN_DEFAULT_BUDGET_MODE
  const rawCharacters = input.characters ?? SHOWDOWN_CHARACTERS
  let characters: readonly CharacterTemplate[]
  try {
    characters = validateCharacterLineup(
      rawCharacters.map(character => CharacterTemplateSchema.parse(character)),
      traits,
      budgetMode,
    )
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Invalid showdown roster.'] }
  }

  const characterIds = characters.map(character => character.id)
  const tickLimit = input.tickLimit !== undefined ? input.tickLimit : challenge.defaultTickLimit
  const curated = getShowdownCuratedScenario(challenge)
  const built = buildObstacleCourseConfiguration({
    map: curated.map,
    seed,
    characters,
    traits,
    actions: curated.configuration.actions,
    objectives: curated.configuration.scenario.objectives,
    tickLimit,
  })
  if (!built.ok) {
    return { ok: false, errors: built.errors.map(error => error.message) }
  }

  const base = built.value
  const slots = base.scenario.starts.map(start => start.position)
  const arrangement = input.startArrangement ?? SHOWDOWN_DEFAULT_START_ARRANGEMENT
  const rotationOffset = input.rotationOffset ?? SHOWDOWN_DEFAULT_ROTATION_OFFSET
  let startAssignments: readonly ShowdownStartAssignment[]
  try {
    startAssignments = assignShowdownStarts(characterIds, slots, { arrangement, seed, rotationOffset })
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Invalid starting arrangement.'] }
  }

  const capabilitiesByCharacterId = buildShowdownCapabilities(characterIds, input.capabilityConfig)
  const uncertainty = input.uncertainty ?? createDefaultShowdownUncertainty(challenge.defaultLuckPreset)
  const evolution = input.evolution ?? createDefaultShowdownEvolution()
  const worldObjects = input.worldObjects ?? createDefaultShowdownWorldObjects()
  let v3: V3Options
  try {
    v3 = buildShowdownV3Options({
      uncertainty,
      evolution,
      worldObjects,
      objects: base.scenario.objects,
      characterIds,
    })
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Invalid V3 settings.'] }
  }

  const builtObjIds = new Set(base.scenario.objects.map(object => object.id))
  const builtActionIds = new Set(base.actions.map(action => action.id))
  const charIdSet = new Set(characterIds)
  const baseRuleset = curated.ruleset
  const primaryMode = challenge.primaryMode
  const teams = primaryMode === 'teamObjective'
    ? splitShowdownTeams(characterIds)
    : baseRuleset.teams
      .map(team => ({
        ...team,
        memberTemplateIds: team.memberTemplateIds.filter(id => charIdSet.has(id)),
      }))
      .filter(team => team.memberTemplateIds.length > 0)
  const completionCondition = primaryMode === 'teamObjective'
    ? 'teamCompleted'
    : primaryMode === 'lastActive'
      ? 'lastActive'
      : primaryMode === 'completionOrder'
        ? 'firstFinished'
        : baseRuleset.endConditions.completionCondition
  const rulesetSpec: CourseRulesetSpec = {
    ...baseRuleset,
    ...input.rulesetOverrides,
    primaryMode,
    teams,
    objectives: baseRuleset.objectives.map(objective => {
      if (primaryMode === 'teamObjective' && objective.terminal && !objective.teamRule) {
        return {
          ...objective,
          mode: 'teamObjective' as const,
          teamRule: { aggregation: 'allMembers' as const, quorumCount: null, requireActiveOnly: false },
        }
      }
      if (primaryMode !== 'teamObjective' && (objective.mode === 'teamObjective' || objective.teamRule)) {
        return {
          ...objective,
          mode: primaryMode === 'score' ? 'score' as const : 'completionOrder' as const,
          teamRule: null,
        }
      }
      return objective
    }),
    endConditions: {
      ...baseRuleset.endConditions,
      ...input.rulesetOverrides?.endConditions,
      tickLimit,
      allowManualStop: input.rulesetOverrides?.endConditions?.allowManualStop
        ?? (tickLimit === null ? true : baseRuleset.endConditions.allowManualStop),
      completionCondition: input.rulesetOverrides?.endConditions?.completionCondition ?? completionCondition,
    },
  }

  const rulesetResult = loadCourseRuleset(rulesetSpec, {
    knownObjectIds: builtObjIds,
    knownCharacterIds: charIdSet,
  })
  if (!rulesetResult.ok) {
    return { ok: false, errors: rulesetResult.errors.map(error => error.message) }
  }

  const knownTeamIds = new Set(rulesetResult.value.teams.map(team => team.id))
  const extValidationOptions = {
    knownObjectIds: builtObjIds,
    knownActionIds: builtActionIds,
    knownTeamIds,
  }
  let extensions: ScenarioAuthoringExtensions | null = null
  if (input.extensions) {
    const checked = validateScenarioExtensions(input.extensions, extValidationOptions)
    if (!checked.ok) {
      return { ok: false, errors: checked.errors.map(error => error.message) }
    }
    extensions = checked.value
  } else {
    const baseExt = SCENARIO_EXTENSIONS_BY_ID[challenge.modeId]
    const candidate: ScenarioAuthoringExtensions = {
      ...baseExt,
      timedObjects: baseExt.timedObjects.filter(item =>
        builtObjIds.has(item.objectId) && (item.actionId === null || builtActionIds.has(item.actionId))),
      zoneRules: baseExt.zoneRules.filter(rule =>
        rule.targetObjectId === null || builtObjIds.has(rule.targetObjectId)),
      teamStrategies: baseExt.teamStrategies.filter(strategy => knownTeamIds.has(strategy.teamId)),
      unlimitedRunPolicy: tickLimit === null
        ? (baseExt.unlimitedRunPolicy ?? 'Unlimited showdown run until manually stopped.')
        : null,
      longDuration: {
        ...baseExt.longDuration,
        tickLimit,
        unlimited: tickLimit === null,
      },
    }
    const checked = validateScenarioExtensions(candidate, extValidationOptions)
    if (checked.ok) extensions = checked.value
  }

  try {
    const config = parseConfiguration({
      kind: 'configuration',
      configVersion: 1,
      seed,
      traits,
      characters,
      actions: base.actions,
      scenario: {
        ...base.scenario,
        tickLimit,
        starts: startAssignments.map(assignment => ({
          templateId: assignment.templateId,
          position: assignment.position,
        })),
      },
      runtime: {
        version: 1,
        ruleset: rulesetResult.value,
        ...(extensions ? { extensions } : {}),
        capabilitiesByCharacterId,
        v3,
      },
    })
    return {
      ok: true,
      config,
      challenge,
      capabilitiesByCharacterId,
      startAssignments,
      v3,
      ruleset: rulesetResult.value,
      extensions,
    }
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : 'Unable to build a valid showdown configuration.'],
    }
  }
}

export function validateShowdownSetup(input: ShowdownBuildInput): ShowdownBuildResult {
  return buildShowdownConfiguration(input)
}
