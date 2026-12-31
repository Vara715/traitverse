import { BUILTIN_TRAITS, PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import { SCENARIO_EXTENSIONS_BY_ID, getCuratedScenario } from '@traitverse/content/catalog/index'
import type { ScenarioAuthoringExtensions } from '@traitverse/content/catalog/index'
import {
  SHOWDOWN_CHARACTERS,
  SHOWDOWN_TRAIT_BUDGET,
  UNCERTAINTY_KINDS,
  buildShowdownConfiguration,
  createDefaultShowdownEvolution,
  createDefaultShowdownUncertainty,
  createDefaultShowdownWorldObjects,
  fitShowdownBudget,
  getShowdownChallenge,
  traitIntensityTotal,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  ShowdownBuildResult,
  ShowdownChallengeId,
  ShowdownEvolutionSettings,
  ShowdownStartArrangement,
  ShowdownUncertaintySettings,
  ShowdownWorldObjectSettings,
} from '@traitverse/content/scenarios/showdown/index'
import { parseSeedInput } from '../courseCatalog'
import type { CapabilityConfig, CapabilityValues } from '@traitverse/content/characters/index'
import type { CharacterTemplate, Configuration, TraitDefinition, WorldObject } from '@traitverse/schema/index'

export type ShowdownRosterMode = 'pure' | 'mixed' | 'custom'

export interface ShowdownSetupState {
  readonly challengeId: ShowdownChallengeId
  readonly seedText: string
  readonly startArrangement: ShowdownStartArrangement
  readonly rotationOffset: number
  readonly tickLimit: number | null
  readonly rosterMode: ShowdownRosterMode
  readonly equalizeBudgets: boolean
  readonly characters: readonly CharacterTemplate[]
  readonly uncertainty: ShowdownUncertaintySettings
  readonly evolution: ShowdownEvolutionSettings
  readonly worldObjects: ShowdownWorldObjectSettings
  readonly extensions: ScenarioAuthoringExtensions | null
}

export interface ShowdownBuildOptions {
  readonly capabilityConfig?: CapabilityConfig | undefined
  readonly traits?: readonly TraitDefinition[] | undefined
  readonly extensions?: ScenarioAuthoringExtensions | null | undefined
}

export interface ShowdownWorldObjectField {
  readonly objectId: string
  readonly kind: WorldObject['kind']
  readonly label: string
  readonly actionIds: readonly string[]
  readonly timed: boolean
  readonly zoned: boolean
}

export interface ShowdownFairnessIndicator {
  readonly id: string
  readonly label: string
  readonly status: 'fair' | 'info' | 'warning' | 'invalid'
  readonly detail: string
}

export function createDefaultShowdownSetup(
  challengeId: ShowdownChallengeId = 'tri-lane-gauntlet',
): ShowdownSetupState {
  const challenge = getShowdownChallenge(challengeId)
  return {
    challengeId,
    seedText: String(challenge.defaultSeed),
    startArrangement: 'rotate',
    rotationOffset: 1,
    tickLimit: challenge.defaultTickLimit,
    rosterMode: 'pure',
    equalizeBudgets: true,
    characters: SHOWDOWN_CHARACTERS,
    uncertainty: createDefaultShowdownUncertainty(challenge.defaultLuckPreset),
    evolution: createDefaultShowdownEvolution(),
    worldObjects: createDefaultShowdownWorldObjects(),
    extensions: null,
  }
}

export function showdownCharactersForState(
  state: ShowdownSetupState,
  traits: readonly TraitDefinition[] = BUILTIN_TRAITS,
): readonly CharacterTemplate[] {
  const source = state.rosterMode === 'pure'
    ? SHOWDOWN_CHARACTERS
    : state.rosterMode === 'mixed'
      ? PRESET_CHARACTERS
      : state.characters
  if (!state.equalizeBudgets) return source
  return source.map(character => fitShowdownBudget(character, SHOWDOWN_TRAIT_BUDGET, traits))
}

export function validateShowdownState(
  state: ShowdownSetupState,
  traits: readonly TraitDefinition[] = BUILTIN_TRAITS,
): readonly string[] {
  const errors: string[] = []
  if (state.seedText.trim() && parseSeedInput(state.seedText) === null) {
    errors.push('Seed must be a whole number from 0 to 4294967295.')
  }
  if (!Number.isInteger(state.rotationOffset)) errors.push('Rotation offset must be a whole number.')
  if (state.tickLimit !== null && (!Number.isInteger(state.tickLimit) || state.tickLimit < 1)) {
    errors.push('Tick limit must be a positive whole number or unlimited.')
  }
  const roster = showdownCharactersForState(state, traits)
  if (roster.length < 2 || roster.length > 10) errors.push('Roster must contain between 2 and 10 characters.')
  const ids = new Set(roster.map(character => character.id))
  if (ids.size !== roster.length) errors.push('Each showdown character needs a unique ID.')

  const { uncertainty, evolution, worldObjects } = state
  const unitFields: readonly [string, number][] = [
    ['Severity', uncertainty.severity],
    ['Environment variability', uncertainty.environmentVariability],
    ['Perception noise', uncertainty.perceptionNoise],
    ['Choice noise', uncertainty.choiceNoise],
    ['Execution failure', uncertainty.executionFailure],
    ['Learning rate', evolution.learningRate],
    ['Learning retention', evolution.learningRetention],
    ['Evolution max delta', evolution.maxDelta],
    ['World action success probability', worldObjects.worldActionSuccessProbability],
  ]
  for (const [label, value] of unitFields) {
    if (!Number.isFinite(value) || value < 0 || value > 1) errors.push(`${label} must be between 0 and 1.`)
  }
  for (const kind of UNCERTAINTY_KINDS) {
    const value = uncertainty.probabilities[kind.id]
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      errors.push(`${kind.label} probability must be between 0 and 1.`)
    }
  }
  if (!Number.isInteger(uncertainty.durationTicks) || uncertainty.durationTicks < 1 || uncertainty.durationTicks > 1800) {
    errors.push('Event duration must be a whole number between 1 and 1800 ticks.')
  }
  if (!Number.isInteger(uncertainty.cooldownTicks) || uncertainty.cooldownTicks < 0 || uncertainty.cooldownTicks > 3600) {
    errors.push('Event cooldown must be a whole number between 0 and 3600 ticks.')
  }
  if (!Number.isInteger(worldObjects.worldActionCooldownTicks) || worldObjects.worldActionCooldownTicks < 0) {
    errors.push('World action cooldown must be a non-negative whole number.')
  }
  if (!Number.isInteger(evolution.minEvidence) || evolution.minEvidence < 1 || evolution.minEvidence > 112) {
    errors.push('Evolution minimum evidence must be between 1 and 112.')
  }
  if (!Number.isInteger(evolution.cooldownTicks) || evolution.cooldownTicks < 1) {
    errors.push('Evolution cooldown must be a positive whole number.')
  }
  for (const [templateId, adjustment] of Object.entries(uncertainty.individualModifiers)) {
    if (!Number.isFinite(adjustment) || adjustment < -0.5 || adjustment > 0.5) {
      errors.push(`Luck adjustment for ${templateId} must be between -0.5 and 0.5.`)
    }
  }
  return errors
}

export function buildShowdownFromState(
  state: ShowdownSetupState,
  options: ShowdownBuildOptions = {},
): ShowdownBuildResult {
  const traits = options.traits ?? BUILTIN_TRAITS
  const errors = validateShowdownState(state, traits)
  if (errors.length > 0) return { ok: false, errors }
  const challenge = getShowdownChallenge(state.challengeId)
  const seed = parseSeedInput(state.seedText) ?? challenge.defaultSeed
  const resolvedExtensions = options.extensions !== undefined ? options.extensions : state.extensions
  return buildShowdownConfiguration({
    challengeId: state.challengeId,
    seed,
    characters: showdownCharactersForState(state, traits),
    traits,
    budgetMode: state.equalizeBudgets
      ? { mode: 'equal', budget: SHOWDOWN_TRAIT_BUDGET }
      : { mode: 'unrestricted' },
    startArrangement: state.startArrangement,
    rotationOffset: state.rotationOffset,
    tickLimit: state.tickLimit,
    uncertainty: state.uncertainty,
    evolution: state.evolution,
    worldObjects: state.worldObjects,
    ...(options.capabilityConfig !== undefined ? { capabilityConfig: options.capabilityConfig } : {}),
    ...(resolvedExtensions !== null ? { extensions: resolvedExtensions } : {}),
  })
}

export function showdownWorldObjectFields(
  challengeId: ShowdownChallengeId,
  objects?: readonly WorldObject[],
): readonly ShowdownWorldObjectField[] {
  const challenge = getShowdownChallenge(challengeId)
  const curated = getCuratedScenario(challenge.curatedId)
  const source = objects ?? curated.configuration.scenario.objects
  const extensions = SCENARIO_EXTENSIONS_BY_ID[challenge.modeId]
  const timed = new Set(extensions.timedObjects.map(item => item.objectId))
  const zoned = new Set(extensions.zoneRules.map(rule => rule.targetObjectId).filter((id): id is string => id !== null))
  return source.map(object => ({
    objectId: object.id,
    kind: object.kind,
    label: object.id,
    actionIds: object.actionIds,
    timed: timed.has(object.id),
    zoned: zoned.has(object.id),
  }))
}

export function showdownSetupLabel(state: ShowdownSetupState): string {
  const challenge = getShowdownChallenge(state.challengeId)
  const roster = showdownCharactersForState(state)
  return `${roster.length}-agent Showdown · ${challenge.name}`
}

function capabilitiesAreEqual(byId: Readonly<Record<string, CapabilityValues>>): boolean {
  const profiles = Object.values(byId)
  if (profiles.length < 2) return true
  const first = profiles[0]!
  const keys = Object.keys(first) as (keyof CapabilityValues)[]
  return profiles.every(profile =>
    keys.every(key => Math.abs(profile[key] - first[key]) < 1e-9))
}

export function showdownFairnessReport(
  config: Configuration,
  state: ShowdownSetupState,
): readonly ShowdownFairnessIndicator[] {
  const budgetValues = config.characters.map(character => traitIntensityTotal(character))
  const minBudget = budgetValues.length > 0 ? Math.min(...budgetValues) : 0
  const maxBudget = budgetValues.length > 0 ? Math.max(...budgetValues) : 0
  const budgetEqual = maxBudget - minBudget < 1e-6
  const budgetMatchesDefault = budgetEqual && Math.abs(minBudget - SHOWDOWN_TRAIT_BUDGET) < 1e-6
  const capabilitiesFair = capabilitiesAreEqual(config.runtime?.capabilitiesByCharacterId ?? {})
  const positions = config.scenario.starts.map(start => `${start.position.x}:${start.position.y}`)
  const startsFair = new Set(positions).size === positions.length &&
    positions.length === config.characters.length
  const luckNote = state.uncertainty.preset === 'disabled'
    ? 'World luck is off; outcomes are deterministic.'
    : `World luck is ${state.uncertainty.preset}; all characters face the same event streams.`
  const status = (ok: boolean): 'fair' | 'warning' => ok ? 'fair' : 'warning'
  return [
    {
      id: 'budget',
      label: 'Equivalent trait budgets',
      status: status(budgetEqual),
      detail: budgetMatchesDefault
        ? `Every character starts with an equal ${SHOWDOWN_TRAIT_BUDGET}-point personality budget.`
        : budgetEqual
          ? `Every character starts with an equal ${Number(minBudget.toFixed(2))}-point personality budget.`
          : `Characters have unequal trait budgets (${Number(minBudget.toFixed(2))}–${Number(maxBudget.toFixed(2))}).`,
    },
    {
      id: 'capabilities',
      label: 'Equal physical capabilities',
      status: status(capabilitiesFair),
      detail: capabilitiesFair
        ? 'All characters share identical starting capabilities.'
        : 'Starting capabilities differ between characters.',
    },
    {
      id: 'starts',
      label: 'Fair starting slots',
      status: status(startsFair),
      detail: startsFair
        ? `Seed ${config.seed} assigns one unique slot per character (${state.startArrangement}).`
        : 'Starting positions are missing or duplicated.',
    },
    {
      id: 'luck',
      label: 'Shared luck and no predetermined winner',
      status: 'info',
      detail: luckNote,
    },
  ]
}
