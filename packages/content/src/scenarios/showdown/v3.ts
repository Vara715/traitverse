import {
  UncertaintySettingsSchema,
  V3OptionsSchema,
} from '@traitverse/schema/index'
import type {
  UncertaintyKind,
  UncertaintySettings,
  V3Options,
  WorldObject,
} from '@traitverse/schema/index'

export const SHOWDOWN_LUCK_PRESET_IDS = ['disabled', 'low', 'moderate', 'high', 'custom'] as const
export type LuckPresetId = (typeof SHOWDOWN_LUCK_PRESET_IDS)[number]

export interface LuckPresetProfile {
  readonly id: Exclude<LuckPresetId, 'custom'>
  readonly name: string
  readonly description: string
  readonly probability: number
  readonly severity: number
  readonly durationTicks: number
  readonly cooldownTicks: number
}

export const LUCK_PRESET_PROFILES: Readonly<Record<Exclude<LuckPresetId, 'custom'>, LuckPresetProfile>> =
  Object.freeze({
    disabled: {
      id: 'disabled', name: 'No luck', description: 'Deterministic world; no random events',
      probability: 0, severity: 0, durationTicks: 0, cooldownTicks: 0,
    },
    low: {
      id: 'low', name: 'Gentle luck', description: 'Rare, mild swings (2.5% per eligible opportunity)',
      probability: 0.025, severity: 0.25, durationTicks: 120, cooldownTicks: 300,
    },
    moderate: {
      id: 'moderate', name: 'Balanced luck', description: 'Noticeable but bounded swings (8% per opportunity)',
      probability: 0.08, severity: 0.5, durationTicks: 180, cooldownTicks: 180,
    },
    high: {
      id: 'high', name: 'Wild luck', description: 'Frequent, strong swings (20% per opportunity)',
      probability: 0.2, severity: 0.75, durationTicks: 240, cooldownTicks: 90,
    },
  })

export const UNCERTAINTY_KINDS: readonly { readonly id: UncertaintyKind; readonly label: string }[] =
  Object.freeze([
    { id: 'temporaryRoute', label: 'Temporary route' },
    { id: 'resourceChange', label: 'Resource change' },
    { id: 'obstacleVariation', label: 'Obstacle variation' },
    { id: 'discovery', label: 'Discovery' },
    { id: 'interactionOpportunity', label: 'Interaction opportunity' },
    { id: 'minorSetback', label: 'Minor setback' },
  ])

export const SHOWDOWN_EVOLUTION_PACING_MODES = ['disabled', 'slow', 'standard', 'accelerated'] as const
export type ShowdownEvolutionPacingMode = (typeof SHOWDOWN_EVOLUTION_PACING_MODES)[number]

export const SHOWDOWN_EVOLUTION_PACING_LABELS: Readonly<Record<ShowdownEvolutionPacingMode, string>> =
  Object.freeze({
    disabled: 'Disabled',
    slow: 'Slow',
    standard: 'Standard',
    accelerated: 'Accelerated',
  })

export interface ShowdownUncertaintySettings {
  readonly preset: LuckPresetId
  readonly probabilities: Readonly<Record<UncertaintyKind, number>>
  readonly severity: number
  readonly durationTicks: number
  readonly cooldownTicks: number
  readonly perceptionNoise: number
  readonly choiceNoise: number
  readonly executionFailure: number
  readonly environmentVariability: number
  readonly eligibleObjectIds: readonly string[]
  readonly individualModifiersEnabled: boolean
  readonly individualModifiers: Readonly<Record<string, number>>
}

export interface ShowdownEvolutionSettings {
  readonly learningEnabled: boolean
  readonly learningRate: number
  readonly learningRetention: number
  readonly evolutionEnabled: boolean
  readonly evolutionPacing: ShowdownEvolutionPacingMode
  readonly minEvidence: number
  readonly cooldownTicks: number
  readonly maxDelta: number
}

export interface ShowdownWorldObjectSettings {
  readonly eligibilityEnabled: boolean
  readonly eligibleObjectIds: readonly string[]
  readonly worldActionsEnabled: boolean
  readonly worldActionSuccessProbability: number
  readonly worldActionCooldownTicks: number
  readonly targetedObjectIds: readonly string[]
}

export function defaultUncertaintyProbabilities(
  probability: number,
): Readonly<Record<UncertaintyKind, number>> {
  const value = Math.min(1, Math.max(0, probability))
  return Object.freeze({
    temporaryRoute: value,
    resourceChange: value,
    obstacleVariation: value,
    discovery: value,
    interactionOpportunity: value,
    minorSetback: value,
  })
}

export function createDefaultShowdownUncertainty(
  preset: LuckPresetId = 'moderate',
): ShowdownUncertaintySettings {
  const profile = LUCK_PRESET_PROFILES[preset === 'custom' ? 'moderate' : preset]
  return Object.freeze({
    preset,
    probabilities: defaultUncertaintyProbabilities(profile.probability),
    severity: profile.severity,
    durationTicks: profile.durationTicks > 0 ? profile.durationTicks : 180,
    cooldownTicks: profile.cooldownTicks,
    perceptionNoise: 0,
    choiceNoise: 0,
    executionFailure: 0,
    environmentVariability: preset === 'disabled' ? 0 : 1,
    eligibleObjectIds: [],
    individualModifiersEnabled: false,
    individualModifiers: {},
  })
}

export function createDefaultShowdownEvolution(): ShowdownEvolutionSettings {
  return Object.freeze({
    learningEnabled: true,
    learningRate: 0.25,
    learningRetention: 0.9,
    evolutionEnabled: false,
    evolutionPacing: 'standard',
    minEvidence: 2,
    cooldownTicks: 30,
    maxDelta: 0.05,
  })
}

export function createDefaultShowdownWorldObjects(): ShowdownWorldObjectSettings {
  return Object.freeze({
    eligibilityEnabled: false,
    eligibleObjectIds: [],
    worldActionsEnabled: false,
    worldActionSuccessProbability: 1,
    worldActionCooldownTicks: 60,
    targetedObjectIds: [],
  })
}

type EnabledUncertaintySettings = Exclude<UncertaintySettings, { readonly mode: 'disabled' }>

export interface UncertaintyEligibilityResult {
  readonly eligibleObjectIds?: EnabledUncertaintySettings['eligibleObjectIds']
  readonly individualModifiers?: EnabledUncertaintySettings['individualModifiers']
}

export function uncertaintyEligibility(
  uncertainty: ShowdownUncertaintySettings,
  worldObjects: ShowdownWorldObjectSettings,
  objects: readonly WorldObject[] = [],
  characterIds?: readonly string[],
): UncertaintyEligibilityResult {
  if (uncertainty.preset === 'disabled') return {}
  const knownObjects = new Set(objects.map(object => object.id))
  const limitObjects = worldObjects.eligibilityEnabled || uncertainty.eligibleObjectIds.length > 0
  const ids = limitObjects
    ? [...new Set([...worldObjects.eligibleObjectIds, ...uncertainty.eligibleObjectIds])]
      .filter(id => knownObjects.size === 0 || knownObjects.has(id))
    : []

  const knownCharacters = characterIds ? new Set(characterIds) : null
  const entries = uncertainty.individualModifiersEnabled
    ? Object.entries(uncertainty.individualModifiers)
      .filter(([templateId]) => knownCharacters === null || knownCharacters.has(templateId))
      .map(([templateId, adjustment]) => ({
        agentId: `agent:${templateId}` as `agent:${string}`,
        adjustment,
      }))
    : []

  const result: {
    eligibleObjectIds?: string[]
    individualModifiers?: { enabled: boolean; entries: typeof entries }
  } = {}
  if (limitObjects) result.eligibleObjectIds = ids
  if (entries.length > 0 || uncertainty.individualModifiersEnabled) {
    result.individualModifiers = { enabled: uncertainty.individualModifiersEnabled, entries }
  }
  return result
}

export function buildUncertaintySettings(
  uncertainty: ShowdownUncertaintySettings,
  worldObjects: ShowdownWorldObjectSettings,
  objects: readonly WorldObject[] = [],
  characterIds?: readonly string[],
): UncertaintySettings {
  if (uncertainty.preset === 'disabled') {
    return UncertaintySettingsSchema.parse({ mode: 'disabled' })
  }
  const eligibility = uncertaintyEligibility(uncertainty, worldObjects, objects, characterIds)
  const base = uncertainty.preset === 'custom'
    ? {
      mode: 'custom' as const,
      probabilities: uncertainty.probabilities,
      severity: uncertainty.severity,
      durationTicks: uncertainty.durationTicks,
      cooldownTicks: uncertainty.cooldownTicks,
    }
    : { mode: uncertainty.preset }

  return UncertaintySettingsSchema.parse({
    ...base,
    ...(eligibility.eligibleObjectIds !== undefined ? { eligibleObjectIds: eligibility.eligibleObjectIds } : {}),
    ...(eligibility.individualModifiers !== undefined ? { individualModifiers: eligibility.individualModifiers } : {}),
  })
}

export function buildShowdownWorldActions(
  worldObjects: ShowdownWorldObjectSettings,
  objects: readonly WorldObject[] = [],
): NonNullable<V3Options['worldActions']> {
  if (
    !worldObjects.worldActionsEnabled ||
    (worldObjects.worldActionSuccessProbability >= 1 && worldObjects.targetedObjectIds.length === 0)
  ) {
    return []
  }
  const targets = new Set(worldObjects.targetedObjectIds)
  const usedActions = new Set<string>()
  const rows: NonNullable<V3Options['worldActions']> = []
  for (const object of objects) {
    if (targets.size > 0 && !targets.has(object.id)) continue
    const actionId = object.actionIds.find(id => id !== 'walk' && id !== 'wait' && !usedActions.has(id))
    if (!actionId) continue
    usedActions.add(actionId)
    rows.push({
      actionId,
      targetObjectId: object.id,
      cooldownTicks: worldObjects.worldActionCooldownTicks,
      successProbability: worldObjects.worldActionSuccessProbability,
    })
  }
  return rows
}

export function buildShowdownV3Options(settings: {
  readonly uncertainty: ShowdownUncertaintySettings
  readonly evolution: ShowdownEvolutionSettings
  readonly worldObjects: ShowdownWorldObjectSettings
  readonly objects: readonly WorldObject[]
  readonly characterIds?: readonly string[]
}): V3Options {
  const luckEnabled = settings.uncertainty.preset !== 'disabled'
  const hasNoise =
    settings.uncertainty.perceptionNoise > 0 ||
    settings.uncertainty.choiceNoise > 0 ||
    settings.uncertainty.executionFailure > 0
  const includeLearning = settings.evolution.learningEnabled || settings.evolution.evolutionPacing !== 'disabled'
  const evolutionActive = settings.evolution.evolutionEnabled && settings.evolution.evolutionPacing !== 'disabled'
  const world = buildUncertaintySettings(
    settings.uncertainty,
    settings.worldObjects,
    settings.objects,
    settings.characterIds,
  )
  const worldActions = buildShowdownWorldActions(settings.worldObjects, settings.objects)

  return V3OptionsSchema.parse({
    version: 1,
    experiments: {
      uncertainty: luckEnabled || hasNoise,
      traits: true,
      transientStates: true,
      learning: settings.evolution.learningEnabled,
      evolution: evolutionActive,
      explanations: true,
      worldActions: worldActions.length > 0,
    },
    uncertainty: {
      perceptionNoise: settings.uncertainty.perceptionNoise,
      choiceNoise: settings.uncertainty.choiceNoise,
      executionFailure: settings.uncertainty.executionFailure,
      environmentVariability: settings.uncertainty.environmentVariability,
      world,
    },
    ...(includeLearning
      ? {
        learning: {
          rate: settings.evolution.learningRate,
          retention: settings.evolution.learningRetention,
          pacing: settings.evolution.evolutionPacing,
        },
      }
      : {}),
    ...(evolutionActive
      ? {
        evolution: {
          minEvidence: settings.evolution.minEvidence,
          cooldownTicks: settings.evolution.cooldownTicks,
          maxDelta: settings.evolution.maxDelta,
        },
      }
      : {}),
    ...(worldActions.length > 0 ? { worldActions } : {}),
  })
}

export function validateShowdownV3Options(input: unknown): V3Options {
  return V3OptionsSchema.parse(input)
}

export function readShowdownV3Settings(
  options: V3Options | undefined,
  _objects: readonly WorldObject[] = [],
): {
  readonly uncertainty: ShowdownUncertaintySettings
  readonly evolution: ShowdownEvolutionSettings
  readonly worldObjects: ShowdownWorldObjectSettings
} {
  const world = options?.uncertainty?.world
  const preset: LuckPresetId = !world || world.mode === 'disabled' ? 'disabled' : world.mode
  const profile = preset === 'custom' ? LUCK_PRESET_PROFILES.moderate : LUCK_PRESET_PROFILES[preset]
  const probabilities = world?.mode === 'custom'
    ? world.probabilities
    : defaultUncertaintyProbabilities(profile.probability)
  const modifiers: Record<string, number> = {}
  const activeWorld = world && world.mode !== 'disabled' ? world : null
  for (const entry of activeWorld?.individualModifiers?.entries ?? []) {
    if (entry.agentId.startsWith('agent:')) modifiers[entry.agentId.slice(6)] = entry.adjustment
  }
  const eligibleObjectIds = activeWorld?.eligibleObjectIds ?? []
  const eligibilityEnabled = activeWorld?.eligibleObjectIds !== undefined
  const worldActions = options?.worldActions ?? []
  const evolution = createDefaultShowdownEvolution()
  return {
    uncertainty: {
      preset,
      probabilities,
      severity: world?.mode === 'custom' ? world.severity : profile.severity,
      durationTicks: world?.mode === 'custom'
        ? world.durationTicks
        : (profile.durationTicks > 0 ? profile.durationTicks : 180),
      cooldownTicks: world?.mode === 'custom' ? world.cooldownTicks : profile.cooldownTicks,
      perceptionNoise: options?.uncertainty?.perceptionNoise ?? 0,
      choiceNoise: options?.uncertainty?.choiceNoise ?? 0,
      executionFailure: options?.uncertainty?.executionFailure ?? 0,
      environmentVariability: options?.uncertainty?.environmentVariability ?? (preset === 'disabled' ? 0 : 1),
      eligibleObjectIds,
      individualModifiersEnabled: activeWorld?.individualModifiers?.enabled ?? false,
      individualModifiers: modifiers,
    },
    evolution: {
      learningEnabled: options?.experiments?.learning ?? false,
      learningRate: options?.learning?.rate ?? evolution.learningRate,
      learningRetention: options?.learning?.retention ?? evolution.learningRetention,
      evolutionEnabled: options?.experiments?.evolution ?? false,
      evolutionPacing: options?.learning?.pacing ?? 'standard',
      minEvidence: options?.evolution?.minEvidence ?? evolution.minEvidence,
      cooldownTicks: options?.evolution?.cooldownTicks ?? evolution.cooldownTicks,
      maxDelta: options?.evolution?.maxDelta ?? evolution.maxDelta,
    },
    worldObjects: {
      eligibilityEnabled,
      eligibleObjectIds,
      worldActionsEnabled: worldActions.length > 0 || (options?.experiments?.worldActions ?? false),
      worldActionSuccessProbability: worldActions[0]?.successProbability ?? 1,
      worldActionCooldownTicks: worldActions[0]?.cooldownTicks ?? 60,
      targetedObjectIds: worldActions.map(action => action.targetObjectId).filter((id): id is string => Boolean(id)),
    },
  }
}

export function applicableShowdownPreset(
  preset: LuckPresetId,
  objects: readonly WorldObject[],
): LuckPresetApplicability {
  const kinds = new Set(objects.map(object => object.kind))
  const relevant = UNCERTAINTY_KINDS.filter(kind => {
    if (kind.id === 'temporaryRoute') return kinds.has('gate') || kinds.has('wall')
    if (kind.id === 'resourceChange') return kinds.has('resource') || kinds.has('rest')
    if (kind.id === 'obstacleVariation') return kinds.has('wall') || kinds.has('gate')
    if (kind.id === 'discovery') return kinds.has('checkpoint') || kinds.has('puzzle')
    if (kind.id === 'interactionOpportunity') return kinds.has('puzzle') || kinds.has('switch')
    return kinds.size > 0
  })
  return { preset, relevantKinds: relevant.map(entry => entry.id), applicable: relevant.length > 0 }
}

export interface LuckPresetApplicability {
  readonly preset: LuckPresetId
  readonly relevantKinds: readonly UncertaintyKind[]
  readonly applicable: boolean
}
