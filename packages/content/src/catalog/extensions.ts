import { deepFreeze } from '@traitverse/schema/boundary'
import { EffectSchema, PredicateSchema, visitPredicate } from '@traitverse/schema/rules'
import type { Effect, Predicate, TraitDefinition } from '@traitverse/schema/index'
import { ContentIdSchema, LIMITS, NameSchema, TickSchema } from '@traitverse/schema/shared'
import type { CatalogLoadError, CatalogResult } from './types'

export const EXTENSIONS_VERSION = 1 as const

export const SEVEN_MODE_IDS = [
  'obstacle-course',
  'coop-gate',
  'maze-puzzle',
  'resource-survival',
  'resource-competition',
  'long-term-progression',
  'custom-sandbox',
] as const

export type ScenarioModeId = (typeof SEVEN_MODE_IDS)[number]

export interface ModeMetadata {
  readonly id: ScenarioModeId
  readonly label: string
  readonly summary: string
  readonly primaryRankingMode: 'completionOrder' | 'teamObjective' | 'score' | 'progress' | 'lastActive'
  readonly defaultUnlimited: boolean
}

export const MODE_METADATA: Readonly<Record<ScenarioModeId, ModeMetadata>> = deepFreeze({
  'obstacle-course': {
    id: 'obstacle-course',
    label: 'Obstacle Course',
    summary: 'Multi-lane seeded obstacle race with switch-and-gate shortcut, puzzle weave, and recovery lane.',
    primaryRankingMode: 'completionOrder',
    defaultUnlimited: false,
  },
  'coop-gate': {
    id: 'coop-gate',
    label: 'Team Challenge',
    summary: 'Cooperative squad arena requiring messaging, alliances, and simultaneous twin-plate activation.',
    primaryRankingMode: 'teamObjective',
    defaultUnlimited: false,
  },
  'maze-puzzle': {
    id: 'maze-puzzle',
    label: 'Maze & Puzzle',
    summary: 'Branching labyrinth with clue discovery, key acquisition, timed seal window, and locked vault gate.',
    primaryRankingMode: 'completionOrder',
    defaultUnlimited: false,
  },
  'resource-survival': {
    id: 'resource-survival',
    label: 'Resource Survival',
    summary: 'Scarce rations, rest shelters, depletion elimination, recovery windows, and last-active standings.',
    primaryRankingMode: 'lastActive',
    defaultUnlimited: false,
  },
  'resource-competition': {
    id: 'resource-competition',
    label: 'Resource Competition',
    summary: 'Contested core and flank supply nodes with score rankings, tie preservation, and rival strategies.',
    primaryRankingMode: 'score',
    defaultUnlimited: false,
  },
  'long-term-progression': {
    id: 'long-term-progression',
    label: 'Long-Term Progression',
    summary: 'Extended bounded run with timed phases, staged milestones, recovery pads, and event compaction.',
    primaryRankingMode: 'progress',
    defaultUnlimited: false,
  },
  'custom-sandbox': {
    id: 'custom-sandbox',
    label: 'Custom Sandbox',
    summary: 'Unlimited-run open arena exposing switches, timed windows, resources, teams, recovery, and custom rules.',
    primaryRankingMode: 'score',
    defaultUnlimited: true,
  },
})

export type ExtensionTimedObjectKind = 'passage' | 'gate' | 'resource' | 'hazard'
export type ExtensionSocialStrategyId =
  | 'cooperative'
  | 'balanced'
  | 'competitive'
  | 'opportunistic'
  | 'solo'
  | 'teamFirst'

export interface TimedObjectSpec {
  readonly objectId: string
  readonly actionId: string | null
  readonly kind: ExtensionTimedObjectKind
  readonly periodTicks: number
  readonly openTicks: number
  readonly phaseOffsetTicks: number
  readonly respawnCooldownTicks: number
}

export interface ZoneRuleSpec {
  readonly id: string
  readonly name: string
  readonly kind: 'effect' | 'eliminate' | 'recover'
  readonly priority: number
  readonly when: Predicate
  readonly effects: readonly Effect[]
  readonly targetObjectId: string | null
  readonly reason: string
  readonly maxRecoveries: number
  readonly recoveryWindowTicks: number | null
  readonly recoveryCooldownTicks: number
}

export interface TeamStrategySpec {
  readonly id: string
  readonly name: string
  readonly teamId: string
  readonly strategyId: ExtensionSocialStrategyId
  readonly preferTeamObjectives: boolean
  readonly shareCluesWithAllies: boolean
  readonly shareCluesWithRivals: boolean
  readonly yieldToTeammates: boolean
  readonly fallbackToSolo: boolean
  readonly cooperationBias: number
  readonly rivalryTolerance: number
}

export interface LongDurationSpec {
  readonly enabled: boolean
  readonly tickLimit: number | null
  readonly unlimited: boolean
  readonly checkpointIntervalTicks: number
  readonly maxRecordedEvents: number
  readonly maxCheckpoints: number
  readonly maxHistoryEntries: number
  readonly maxMessageHistory: number
  readonly maxEpisodesPerAgent: number
  readonly allowManualStop: boolean
  readonly recoverySummary: string
}

export interface CustomEmergenceRuleSpec {
  readonly id: string
  readonly traitId: string
  readonly name: string
  readonly description: string
  readonly enabled: boolean
  readonly minEpisodeCount: number
  readonly minDistinctTicks: number
  readonly minSpanTicks: number
  readonly activationThreshold: number
  readonly deactivationThreshold: number
  readonly evidenceWindowTicks: number
  readonly cooldownTicks: number
  readonly stepDelta: number
  readonly maxIntensity: number
}

export interface CustomEmergencePack {
  readonly kind: 'emergenceRegistry'
  readonly registryVersion: 1
  readonly limits: {
    readonly maxEmergentTraitsPerRun: number
    readonly maxActivationsPerTraitPerRun: number
    readonly maxTotalActivationsPerRun: number
    readonly maxTotalIntensityDeltaPerRun: number
    readonly maxEvidenceRefsPerRule: number
  }
  readonly traits: readonly TraitDefinition[]
  readonly rules: readonly {
    readonly id: string
    readonly traitId: string
    readonly name: string
    readonly description: string
    readonly enabled: boolean
    readonly match: {
      readonly kinds?: readonly string[]
      readonly outcomes?: readonly string[]
      readonly anyTags?: readonly string[]
      readonly minReward?: number
      readonly minSalience?: number
      readonly minConfidence?: number
      readonly requireCounterpart?: boolean
      readonly evidenceWeight: number
      readonly useSalienceConfidenceWeight: boolean
    }
    readonly minEpisodeCount: number
    readonly minDistinctTicks: number
    readonly minSpanTicks: number
    readonly minDistinctCounterparts: number
    readonly activationThreshold: number
    readonly deactivationThreshold: number
    readonly decayPerTick: number
    readonly evidenceWindowTicks: number
    readonly cooldownTicks: number
    readonly stepDelta: number
    readonly deactivationStepDelta: number
    readonly maxIntensity: number
    readonly maxActivationsPerRun: number
    readonly maxDeactivationsPerRun: number
  }[]
}

export interface ScenarioAuthoringExtensions {
  readonly kind: 'scenarioExtensions'
  readonly extensionsVersion: typeof EXTENSIONS_VERSION
  readonly modeId: ScenarioModeId
  readonly unlimitedRunPolicy: string | null
  readonly timedObjects: readonly TimedObjectSpec[]
  readonly zoneRules: readonly ZoneRuleSpec[]
  readonly teamStrategies: readonly TeamStrategySpec[]
  readonly customEmergenceRules: readonly CustomEmergenceRuleSpec[]
  readonly longDuration: LongDurationSpec
}

/**
 * Additional validated fictional emergence registry pack mirroring content/emergence/custom-rules.json.
 * Kept separate from content/emergence/registry.json so the baseline registry stays byte-for-byte intact.
 */
export const DEFAULT_CUSTOM_EMERGENCE_PACK: CustomEmergencePack = deepFreeze<CustomEmergencePack>({
  kind: 'emergenceRegistry',
  registryVersion: 1,
  limits: {
    maxEmergentTraitsPerRun: 3,
    maxActivationsPerTraitPerRun: 3,
    maxTotalActivationsPerRun: 6,
    maxTotalIntensityDeltaPerRun: 0.6,
    maxEvidenceRefsPerRule: 32,
  },
  traits: [
    {
      id: 'forager',
      name: 'Forager',
      description: 'Emergent fictional trait shaped by repeated supply collection and careful pacing, trading off rivalry and improvisation.',
      color: '#0f766e',
      modifiers: [
        { dimension: 'resourceEfficiency', value: 0.65 },
        { dimension: 'planning', value: 0.35 },
        { dimension: 'persistence', value: 0.2 },
        { dimension: 'riskTolerance', value: -0.4 },
        { dimension: 'creativity', value: -0.35 },
        { dimension: 'competitiveness', value: -0.25 },
      ],
    },
    {
      id: 'vanguard',
      name: 'Vanguard',
      description: 'Emergent fictional trait shaped by contested scoring sprints and bold route pushes, trading off restraint and efficiency.',
      color: '#b91c1c',
      modifiers: [
        { dimension: 'riskTolerance', value: 0.6 },
        { dimension: 'competitiveness', value: 0.5 },
        { dimension: 'adaptability', value: 0.25 },
        { dimension: 'selfControl', value: -0.45 },
        { dimension: 'resourceEfficiency', value: -0.4 },
        { dimension: 'cooperation', value: -0.3 },
      ],
    },
    {
      id: 'mediator',
      name: 'Mediator',
      description: 'Emergent fictional trait shaped by sustained clue exchanges and stable team coordination, trading off rivalry and solo risk.',
      color: '#1d4ed8',
      modifiers: [
        { dimension: 'cooperation', value: 0.65 },
        { dimension: 'emotionalStability', value: 0.45 },
        { dimension: 'adaptability', value: 0.2 },
        { dimension: 'competitiveness', value: -0.55 },
        { dimension: 'riskTolerance', value: -0.35 },
        { dimension: 'persistence', value: -0.2 },
      ],
    },
  ],
  rules: [
    {
      id: 'emerge-forager',
      traitId: 'forager',
      name: 'Forager Emergence',
      description: 'Activates after repeated successful supply pickups and recovery rests across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['interaction', 'rest'],
        outcomes: ['success'],
        anyTags: ['route', 'recovery', 'rest'],
        minReward: 0.05,
        minSalience: 0.2,
        minConfidence: 0.3,
        requireCounterpart: false,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 5,
      minDistinctTicks: 3,
      minSpanTicks: 90,
      minDistinctCounterparts: 0,
      activationThreshold: 2.4,
      deactivationThreshold: 1.1,
      decayPerTick: 0.003,
      evidenceWindowTicks: 600,
      cooldownTicks: 150,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-vanguard',
      traitId: 'vanguard',
      name: 'Vanguard Emergence',
      description: 'Activates after repeated competitive milestones and solo pushes across multiple ticks.',
      enabled: true,
      match: {
        kinds: ['milestone', 'actionOutcome'],
        outcomes: ['success'],
        anyTags: ['solo', 'competitive', 'shortcut'],
        minReward: 0.15,
        minSalience: 0.25,
        minConfidence: 0.3,
        requireCounterpart: false,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 5,
      minDistinctTicks: 3,
      minSpanTicks: 90,
      minDistinctCounterparts: 0,
      activationThreshold: 2.6,
      deactivationThreshold: 1.2,
      decayPerTick: 0.004,
      evidenceWindowTicks: 540,
      cooldownTicks: 150,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-mediator',
      traitId: 'mediator',
      name: 'Mediator Emergence',
      description: 'Activates after repeated cooperative social exchanges with identified counterparts across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['social'],
        outcomes: ['success', 'partial'],
        anyTags: ['shared-info', 'cooperative', 'alliance'],
        minReward: 0.05,
        minSalience: 0.2,
        minConfidence: 0.3,
        requireCounterpart: true,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 4,
      minDistinctTicks: 3,
      minSpanTicks: 90,
      minDistinctCounterparts: 1,
      activationThreshold: 2.2,
      deactivationThreshold: 1.0,
      decayPerTick: 0.003,
      evidenceWindowTicks: 600,
      cooldownTicks: 120,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
  ],
})

const VALID_MODE_IDS = new Set<string>(SEVEN_MODE_IDS)
const VALID_TIMED_KINDS = new Set<string>(['passage', 'gate', 'resource', 'hazard'])
const VALID_ZONE_KINDS = new Set<string>(['effect', 'eliminate', 'recover'])
const VALID_STRATEGY_IDS = new Set<string>(['cooperative', 'balanced', 'competitive', 'opportunistic', 'solo', 'teamFirst'])
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SCRIPT_KEYS = new Set(['script', 'code', 'eval', 'fn', 'handlerCode', 'callback', 'expression'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function pushErr(
  errors: CatalogLoadError[],
  code: CatalogLoadError['code'],
  path: readonly (string | number)[],
  message: string,
): void {
  errors.push({ code, path, message, hint: null })
}

function checkKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: readonly (string | number)[],
  errors: CatalogLoadError[],
): void {
  for (const key of Object.keys(record)) {
    if (RESERVED_KEYS.has(key) || SCRIPT_KEYS.has(key)) {
      pushErr(errors, 'scriptRejected', [...path, key], `Forbidden property '${key}'.`)
    } else if (!allowed.has(key)) {
      pushErr(errors, 'invalidRuleset', [...path, key], `Unexpected field '${key}'.`)
    }
  }
}

export function validateScenarioExtensions(
  raw: unknown,
  options?: {
    readonly knownObjectIds?: ReadonlySet<string>
    readonly knownActionIds?: ReadonlySet<string>
    readonly knownTeamIds?: ReadonlySet<string>
  },
): CatalogResult<ScenarioAuthoringExtensions> {
  const errors: CatalogLoadError[] = []
  if (!isPlainRecord(raw)) {
    return { ok: false, errors: [{ code: 'invalidRuleset', path: [], message: 'Scenario extensions must be a plain object.', hint: null }] }
  }
  checkKeys(
    raw,
    new Set(['kind', 'extensionsVersion', 'modeId', 'unlimitedRunPolicy', 'timedObjects', 'zoneRules', 'teamStrategies', 'customEmergenceRules', 'longDuration']),
    [],
    errors,
  )
  if (raw['kind'] !== 'scenarioExtensions') pushErr(errors, 'invalidRuleset', ['kind'], "Expected kind 'scenarioExtensions'.")
  if (raw['extensionsVersion'] !== EXTENSIONS_VERSION) pushErr(errors, 'invalidRuleset', ['extensionsVersion'], `Expected extensionsVersion ${EXTENSIONS_VERSION}.`)
  if (typeof raw['modeId'] !== 'string' || !VALID_MODE_IDS.has(raw['modeId'])) {
    pushErr(errors, 'invalidRuleset', ['modeId'], `Unsupported modeId '${String(raw['modeId'])}'.`)
  }
  if (raw['unlimitedRunPolicy'] !== null && (typeof raw['unlimitedRunPolicy'] !== 'string' || raw['unlimitedRunPolicy'].length > 512)) {
    pushErr(errors, 'invalidRuleset', ['unlimitedRunPolicy'], 'unlimitedRunPolicy must be null or a string up to 512 characters.')
  }

  // Timed objects
  const timedObjects = raw['timedObjects']
  if (!Array.isArray(timedObjects) || timedObjects.length > LIMITS.objects) {
    pushErr(errors, 'invalidRuleset', ['timedObjects'], 'timedObjects must be a bounded array.')
  } else {
    const seen = new Set<string>()
    for (let i = 0; i < timedObjects.length; i += 1) {
      const item = timedObjects[i]
      const base = ['timedObjects', i] as const
      if (!isPlainRecord(item)) {
        pushErr(errors, 'invalidRuleset', base, 'Timed object entry must be an object.')
        continue
      }
      checkKeys(item, new Set(['objectId', 'actionId', 'kind', 'periodTicks', 'openTicks', 'phaseOffsetTicks', 'respawnCooldownTicks']), base, errors)
      const objId = item['objectId']
      if (!ContentIdSchema.safeParse(objId).success) {
        pushErr(errors, 'invalidRuleset', [...base, 'objectId'], 'Invalid timed objectId.')
      } else if (typeof objId === 'string') {
        if (options?.knownObjectIds && !options.knownObjectIds.has(objId)) {
          pushErr(errors, 'unknownReference', [...base, 'objectId'], `Unknown timed objectId '${objId}'.`)
        }
        if (seen.has(objId)) pushErr(errors, 'duplicateId', [...base, 'objectId'], `Duplicate timed objectId '${objId}'.`)
        seen.add(objId)
      }
      if (item['actionId'] !== null) {
        if (!ContentIdSchema.safeParse(item['actionId']).success) {
          pushErr(errors, 'invalidRuleset', [...base, 'actionId'], 'Invalid timed actionId.')
        } else if (typeof item['actionId'] === 'string' && options?.knownActionIds && !options.knownActionIds.has(item['actionId'])) {
          pushErr(errors, 'unknownReference', [...base, 'actionId'], `Unknown timed actionId '${item['actionId']}'.`)
        }
      }
      if (typeof item['kind'] !== 'string' || !VALID_TIMED_KINDS.has(item['kind'])) {
        pushErr(errors, 'invalidRuleset', [...base, 'kind'], `Unsupported timed object kind '${String(item['kind'])}'.`)
      }
      const period = item['periodTicks']
      const open = item['openTicks']
      const offset = item['phaseOffsetTicks']
      const respawn = item['respawnCooldownTicks']
      if (typeof period !== 'number' || !Number.isSafeInteger(period) || period < 1 || period > LIMITS.tick) {
        pushErr(errors, 'invalidRuleset', [...base, 'periodTicks'], `periodTicks must be an integer in 1..${LIMITS.tick}.`)
      }
      if (typeof open !== 'number' || !Number.isSafeInteger(open) || open < 1 || (typeof period === 'number' && open > period)) {
        pushErr(errors, 'invalidRuleset', [...base, 'openTicks'], 'openTicks must be an integer with 1 <= openTicks <= periodTicks.')
      }
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || (typeof period === 'number' && period >= 1 && offset >= period)) {
        pushErr(errors, 'invalidRuleset', [...base, 'phaseOffsetTicks'], 'phaseOffsetTicks must be an integer in 0..periodTicks-1.')
      }
      if (typeof respawn !== 'number' || !Number.isSafeInteger(respawn) || respawn < 0 || respawn > LIMITS.tick) {
        pushErr(errors, 'invalidRuleset', [...base, 'respawnCooldownTicks'], `respawnCooldownTicks must be an integer in 0..${LIMITS.tick}.`)
      }
    }
  }

  // Zone rules
  const zoneRules = raw['zoneRules']
  if (!Array.isArray(zoneRules) || zoneRules.length > LIMITS.actions) {
    pushErr(errors, 'invalidRuleset', ['zoneRules'], `zoneRules must be an array of at most ${LIMITS.actions} rules.`)
  } else {
    const seen = new Set<string>()
    for (let i = 0; i < zoneRules.length; i += 1) {
      const rule = zoneRules[i]
      const base = ['zoneRules', i] as const
      if (!isPlainRecord(rule)) {
        pushErr(errors, 'invalidRuleset', base, 'Zone rule must be an object.')
        continue
      }
      checkKeys(
        rule,
        new Set(['id', 'name', 'kind', 'priority', 'when', 'effects', 'targetObjectId', 'reason', 'maxRecoveries', 'recoveryWindowTicks', 'recoveryCooldownTicks']),
        base,
        errors,
      )
      const rId = rule['id']
      if (!ContentIdSchema.safeParse(rId).success) pushErr(errors, 'invalidRuleset', [...base, 'id'], 'Invalid zone rule id.')
      else if (typeof rId === 'string') {
        if (seen.has(rId)) pushErr(errors, 'duplicateId', [...base, 'id'], `Duplicate zone rule id '${rId}'.`)
        seen.add(rId)
      }
      if (!NameSchema.safeParse(rule['name']).success) pushErr(errors, 'invalidRuleset', [...base, 'name'], 'Zone rule name must be 1–80 characters.')
      if (typeof rule['kind'] !== 'string' || !VALID_ZONE_KINDS.has(rule['kind'])) {
        pushErr(errors, 'invalidRuleset', [...base, 'kind'], `Unsupported zone rule kind '${String(rule['kind'])}'.`)
      }
      if (typeof rule['priority'] !== 'number' || !Number.isInteger(rule['priority']) || Math.abs(rule['priority']) > 1000) {
        pushErr(errors, 'invalidRuleset', [...base, 'priority'], 'priority must be an integer in -1000..1000.')
      }
      const pred = PredicateSchema.safeParse(rule['when'])
      if (!pred.success) {
        for (const issue of pred.error.issues) pushErr(errors, 'invalidRuleset', [...base, 'when', ...issue.path], issue.message)
      } else if (options?.knownObjectIds) {
        visitPredicate(pred.data, (node, rel) => {
          if ('objectId' in node && !options.knownObjectIds!.has(node.objectId)) {
            pushErr(errors, 'unknownReference', [...base, 'when', ...rel, 'objectId'], `Unknown object '${node.objectId}'.`)
          }
        })
      }
      if (!Array.isArray(rule['effects']) || rule['effects'].length > LIMITS.effects) {
        pushErr(errors, 'invalidRuleset', [...base, 'effects'], `effects must be an array of at most ${LIMITS.effects} effects.`)
      } else {
        for (let j = 0; j < rule['effects'].length; j += 1) {
          const eff = EffectSchema.safeParse(rule['effects'][j])
          if (!eff.success) {
            for (const issue of eff.error.issues) pushErr(errors, 'invalidRuleset', [...base, 'effects', j, ...issue.path], issue.message)
          } else if (eff.data.op === 'setObjectActive' && options?.knownObjectIds && !options.knownObjectIds.has(eff.data.objectId)) {
            pushErr(errors, 'unknownReference', [...base, 'effects', j, 'objectId'], `Unknown object '${eff.data.objectId}'.`)
          }
        }
      }
      if (rule['targetObjectId'] !== null && (typeof rule['targetObjectId'] !== 'string' || (options?.knownObjectIds && !options.knownObjectIds.has(rule['targetObjectId'])))) {
        pushErr(errors, 'unknownReference', [...base, 'targetObjectId'], `Unknown targetObjectId '${String(rule['targetObjectId'])}'.`)
      }
      if (typeof rule['reason'] !== 'string' || rule['reason'].length === 0 || rule['reason'].length > 80) {
        pushErr(errors, 'invalidRuleset', [...base, 'reason'], 'reason must be 1–80 characters.')
      }
      if (typeof rule['maxRecoveries'] !== 'number' || !Number.isInteger(rule['maxRecoveries']) || rule['maxRecoveries'] < 0 || rule['maxRecoveries'] > 16) {
        pushErr(errors, 'invalidRuleset', [...base, 'maxRecoveries'], 'maxRecoveries must be an integer in 0..16.')
      }
      if (rule['recoveryWindowTicks'] !== null && !TickSchema.min(1).safeParse(rule['recoveryWindowTicks']).success) {
        pushErr(errors, 'invalidRuleset', [...base, 'recoveryWindowTicks'], 'recoveryWindowTicks must be null or a positive integer.')
      }
      if (!TickSchema.safeParse(rule['recoveryCooldownTicks']).success) {
        pushErr(errors, 'invalidRuleset', [...base, 'recoveryCooldownTicks'], 'recoveryCooldownTicks must be a non-negative integer.')
      }
    }
  }

  // Team strategies
  const teamStrategies = raw['teamStrategies']
  if (!Array.isArray(teamStrategies) || teamStrategies.length > LIMITS.agents) {
    pushErr(errors, 'invalidRuleset', ['teamStrategies'], `teamStrategies must be an array of at most ${LIMITS.agents} entries.`)
  } else {
    const seen = new Set<string>()
    for (let i = 0; i < teamStrategies.length; i += 1) {
      const strat = teamStrategies[i]
      const base = ['teamStrategies', i] as const
      if (!isPlainRecord(strat)) {
        pushErr(errors, 'invalidRuleset', base, 'Team strategy must be an object.')
        continue
      }
      checkKeys(
        strat,
        new Set(['id', 'name', 'teamId', 'strategyId', 'preferTeamObjectives', 'shareCluesWithAllies', 'shareCluesWithRivals', 'yieldToTeammates', 'fallbackToSolo', 'cooperationBias', 'rivalryTolerance']),
        base,
        errors,
      )
      const sId = strat['id']
      if (!ContentIdSchema.safeParse(sId).success) pushErr(errors, 'invalidRuleset', [...base, 'id'], 'Invalid team strategy id.')
      else if (typeof sId === 'string') {
        if (seen.has(sId)) pushErr(errors, 'duplicateId', [...base, 'id'], `Duplicate team strategy id '${sId}'.`)
        seen.add(sId)
      }
      if (!NameSchema.safeParse(strat['name']).success) pushErr(errors, 'invalidRuleset', [...base, 'name'], 'Team strategy name must be 1–80 characters.')
      if (typeof strat['teamId'] !== 'string' || !ContentIdSchema.safeParse(strat['teamId']).success) {
        pushErr(errors, 'invalidRuleset', [...base, 'teamId'], 'Invalid teamId.')
      } else if (options?.knownTeamIds && !options.knownTeamIds.has(strat['teamId'])) {
        pushErr(errors, 'unknownReference', [...base, 'teamId'], `Unknown teamId '${strat['teamId']}'.`)
      }
      if (typeof strat['strategyId'] !== 'string' || !VALID_STRATEGY_IDS.has(strat['strategyId'])) {
        pushErr(errors, 'invalidRuleset', [...base, 'strategyId'], `Unsupported strategyId '${String(strat['strategyId'])}'.`)
      }
      for (const flag of ['preferTeamObjectives', 'shareCluesWithAllies', 'shareCluesWithRivals', 'yieldToTeammates', 'fallbackToSolo'] as const) {
        if (typeof strat[flag] !== 'boolean') pushErr(errors, 'invalidRuleset', [...base, flag], `${flag} must be a boolean.`)
      }
      for (const unit of ['cooperationBias', 'rivalryTolerance'] as const) {
        const val = strat[unit]
        if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
          pushErr(errors, 'invalidRuleset', [...base, unit], `${unit} must be a finite number in [0, 1].`)
        }
      }
    }
  }

  // Custom emergence rules
  const emRules = raw['customEmergenceRules']
  if (!Array.isArray(emRules) || emRules.length > 64) {
    pushErr(errors, 'invalidRuleset', ['customEmergenceRules'], 'customEmergenceRules must be an array of at most 64 rules.')
  } else {
    const seen = new Set<string>()
    for (let i = 0; i < emRules.length; i += 1) {
      const rule = emRules[i]
      const base = ['customEmergenceRules', i] as const
      if (!isPlainRecord(rule)) {
        pushErr(errors, 'invalidRuleset', base, 'Emergence rule must be an object.')
        continue
      }
      checkKeys(
        rule,
        new Set(['id', 'traitId', 'name', 'description', 'enabled', 'minEpisodeCount', 'minDistinctTicks', 'minSpanTicks', 'activationThreshold', 'deactivationThreshold', 'evidenceWindowTicks', 'cooldownTicks', 'stepDelta', 'maxIntensity']),
        base,
        errors,
      )
      const id = rule['id']
      if (!ContentIdSchema.safeParse(id).success) pushErr(errors, 'invalidRuleset', [...base, 'id'], 'Invalid emergence rule id.')
      else if (typeof id === 'string') {
        if (seen.has(id)) pushErr(errors, 'duplicateId', [...base, 'id'], `Duplicate emergence rule id '${id}'.`)
        seen.add(id)
      }
      if (!ContentIdSchema.safeParse(rule['traitId']).success) pushErr(errors, 'invalidRuleset', [...base, 'traitId'], 'Invalid emergence traitId.')
      if (!NameSchema.safeParse(rule['name']).success) pushErr(errors, 'invalidRuleset', [...base, 'name'], 'Emergence rule name must be 1–80 characters.')
      if (typeof rule['description'] !== 'string' || rule['description'].length > 512) {
        pushErr(errors, 'invalidRuleset', [...base, 'description'], 'description must be up to 512 characters.')
      }
      if (typeof rule['enabled'] !== 'boolean') pushErr(errors, 'invalidRuleset', [...base, 'enabled'], 'enabled must be a boolean.')
      const minEp = rule['minEpisodeCount']
      const minDt = rule['minDistinctTicks']
      const minSp = rule['minSpanTicks']
      const act = rule['activationThreshold']
      const deact = rule['deactivationThreshold']
      const win = rule['evidenceWindowTicks']
      const cd = rule['cooldownTicks']
      const step = rule['stepDelta']
      const maxI = rule['maxIntensity']
      if (typeof minEp !== 'number' || !Number.isInteger(minEp) || minEp < 2 || minEp > 64) {
        pushErr(errors, 'invalidRuleset', [...base, 'minEpisodeCount'], 'minEpisodeCount must be an integer in 2..64.')
      }
      if (typeof minDt !== 'number' || !Number.isInteger(minDt) || minDt < 2 || (typeof minEp === 'number' && minDt > minEp)) {
        pushErr(errors, 'invalidRuleset', [...base, 'minDistinctTicks'], 'minDistinctTicks must be an integer in 2..minEpisodeCount.')
      }
      if (typeof minSp !== 'number' || !Number.isInteger(minSp) || minSp < 1 || minSp > LIMITS.tick) {
        pushErr(errors, 'invalidRuleset', [...base, 'minSpanTicks'], `minSpanTicks must be an integer in 1..${LIMITS.tick}.`)
      }
      if (typeof act !== 'number' || !Number.isFinite(act) || act < 0.01 || act > 100) {
        pushErr(errors, 'invalidRuleset', [...base, 'activationThreshold'], 'activationThreshold must be in 0.01..100.')
      }
      if (typeof deact !== 'number' || !Number.isFinite(deact) || deact < 0 || (typeof act === 'number' && deact >= act)) {
        pushErr(errors, 'invalidRuleset', [...base, 'deactivationThreshold'], 'deactivationThreshold must be >= 0 and strictly below activationThreshold.')
      }
      if (typeof win !== 'number' || !Number.isInteger(win) || win < 1 || win > LIMITS.tick) {
        pushErr(errors, 'invalidRuleset', [...base, 'evidenceWindowTicks'], `evidenceWindowTicks must be in 1..${LIMITS.tick}.`)
      }
      if (typeof cd !== 'number' || !Number.isInteger(cd) || cd < 0 || cd > LIMITS.tick) {
        pushErr(errors, 'invalidRuleset', [...base, 'cooldownTicks'], `cooldownTicks must be in 0..${LIMITS.tick}.`)
      }
      if (typeof step !== 'number' || !Number.isFinite(step) || step < 0.001 || step > 0.25) {
        pushErr(errors, 'invalidRuleset', [...base, 'stepDelta'], 'stepDelta must be in 0.001..0.25.')
      }
      if (typeof maxI !== 'number' || !Number.isFinite(maxI) || maxI < 0.001 || maxI > 1) {
        pushErr(errors, 'invalidRuleset', [...base, 'maxIntensity'], 'maxIntensity must be in 0.001..1.')
      }
    }
  }

  // Long duration
  const ld = raw['longDuration']
  if (!isPlainRecord(ld)) {
    pushErr(errors, 'invalidRuleset', ['longDuration'], 'longDuration must be an object.')
  } else {
    checkKeys(
      ld,
      new Set(['enabled', 'tickLimit', 'unlimited', 'checkpointIntervalTicks', 'maxRecordedEvents', 'maxCheckpoints', 'maxHistoryEntries', 'maxMessageHistory', 'maxEpisodesPerAgent', 'allowManualStop', 'recoverySummary']),
      ['longDuration'],
      errors,
    )
    if (typeof ld['enabled'] !== 'boolean') pushErr(errors, 'invalidRuleset', ['longDuration', 'enabled'], 'enabled must be a boolean.')
    if (typeof ld['unlimited'] !== 'boolean') pushErr(errors, 'invalidRuleset', ['longDuration', 'unlimited'], 'unlimited must be a boolean.')
    if (ld['unlimited'] === true && ld['tickLimit'] !== null) {
      pushErr(errors, 'invalidEndCondition', ['longDuration', 'tickLimit'], 'unlimited runs must set tickLimit to null.')
    }
    if (ld['tickLimit'] !== null && !TickSchema.min(1).safeParse(ld['tickLimit']).success) {
      pushErr(errors, 'invalidEndCondition', ['longDuration', 'tickLimit'], `tickLimit must be null or an integer in 1..${LIMITS.tick}.`)
    }
    if (typeof ld['checkpointIntervalTicks'] !== 'number' || !Number.isInteger(ld['checkpointIntervalTicks']) || ld['checkpointIntervalTicks'] < 30 || ld['checkpointIntervalTicks'] > 7200) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'checkpointIntervalTicks'], 'checkpointIntervalTicks must be in 30..7200.')
    }
    if (typeof ld['maxRecordedEvents'] !== 'number' || !Number.isInteger(ld['maxRecordedEvents']) || ld['maxRecordedEvents'] < 256 || ld['maxRecordedEvents'] > 200_000) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'maxRecordedEvents'], 'maxRecordedEvents must be in 256..200000.')
    }
    if (typeof ld['maxCheckpoints'] !== 'number' || !Number.isInteger(ld['maxCheckpoints']) || ld['maxCheckpoints'] < 1 || ld['maxCheckpoints'] > LIMITS.checkpoints) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'maxCheckpoints'], `maxCheckpoints must be in 1..${LIMITS.checkpoints}.`)
    }
    if (typeof ld['maxHistoryEntries'] !== 'number' || !Number.isInteger(ld['maxHistoryEntries']) || ld['maxHistoryEntries'] < 32 || ld['maxHistoryEntries'] > 1024) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'maxHistoryEntries'], 'maxHistoryEntries must be in 32..1024.')
    }
    if (typeof ld['maxMessageHistory'] !== 'number' || !Number.isInteger(ld['maxMessageHistory']) || ld['maxMessageHistory'] < 32 || ld['maxMessageHistory'] > 1024) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'maxMessageHistory'], 'maxMessageHistory must be in 32..1024.')
    }
    if (typeof ld['maxEpisodesPerAgent'] !== 'number' || !Number.isInteger(ld['maxEpisodesPerAgent']) || ld['maxEpisodesPerAgent'] < 16 || ld['maxEpisodesPerAgent'] > 112) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'maxEpisodesPerAgent'], 'maxEpisodesPerAgent must be in 16..112.')
    }
    if (typeof ld['allowManualStop'] !== 'boolean') pushErr(errors, 'invalidRuleset', ['longDuration', 'allowManualStop'], 'allowManualStop must be a boolean.')
    if (typeof ld['recoverySummary'] !== 'string' || ld['recoverySummary'].length > 512) {
      pushErr(errors, 'invalidRuleset', ['longDuration', 'recoverySummary'], 'recoverySummary must be up to 512 characters.')
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: deepFreeze(raw as unknown as ScenarioAuthoringExtensions) }
}

function baseLongDuration(overrides?: Partial<LongDurationSpec>): LongDurationSpec {
  return {
    enabled: false,
    tickLimit: 1800,
    unlimited: false,
    checkpointIntervalTicks: 600,
    maxRecordedEvents: 4096,
    maxCheckpoints: LIMITS.checkpoints,
    maxHistoryEntries: 256,
    maxMessageHistory: 256,
    maxEpisodesPerAgent: 64,
    allowManualStop: true,
    recoverySummary: 'Bounded runtime structures; recovery disabled unless enabled in recoveryPolicy.',
    ...overrides,
  }
}

export function createDefaultExtensionsForMode(modeId: ScenarioModeId): ScenarioAuthoringExtensions {
  switch (modeId) {
    case 'obstacle-course':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [],
        zoneRules: [],
        teamStrategies: [
          {
            id: 'cobalt_balanced',
            name: 'Cobalt Balanced',
            teamId: 'cobalt',
            strategyId: 'balanced',
            preferTeamObjectives: false,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: true,
            cooperationBias: 0.5,
            rivalryTolerance: 0.45,
          },
          {
            id: 'amber_balanced',
            name: 'Amber Balanced',
            teamId: 'amber',
            strategyId: 'balanced',
            preferTeamObjectives: false,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: true,
            cooperationBias: 0.5,
            rivalryTolerance: 0.45,
          },
        ],
        customEmergenceRules: [],
        longDuration: baseLongDuration({ tickLimit: 1800 }),
      })
    case 'coop-gate':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [],
        zoneRules: [],
        teamStrategies: [
          {
            id: 'cobalt_team_first',
            name: 'Cobalt Team First',
            teamId: 'cobalt',
            strategyId: 'teamFirst',
            preferTeamObjectives: true,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: false,
            cooperationBias: 0.9,
            rivalryTolerance: 0.65,
          },
          {
            id: 'amber_team_first',
            name: 'Amber Team First',
            teamId: 'amber',
            strategyId: 'teamFirst',
            preferTeamObjectives: true,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: false,
            cooperationBias: 0.9,
            rivalryTolerance: 0.65,
          },
        ],
        customEmergenceRules: [
          {
            id: 'emerge-mediator',
            traitId: 'mediator',
            name: 'Mediator Emergence',
            description: 'Rewards sustained cooperative exchanges and clue relays across distinct ticks.',
            enabled: true,
            minEpisodeCount: 4,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.2,
            deactivationThreshold: 1.0,
            evidenceWindowTicks: 600,
            cooldownTicks: 120,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({ tickLimit: 1800 }),
      })
    case 'maze-puzzle':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [
          {
            objectId: 'timed_seal',
            actionId: 'timed-passage--60--36--inner_seal',
            kind: 'passage',
            periodTicks: 60,
            openTicks: 36,
            phaseOffsetTicks: 0,
            respawnCooldownTicks: 0,
          },
        ],
        zoneRules: [],
        teamStrategies: [],
        customEmergenceRules: [
          {
            id: 'emerge-strategist-maze',
            traitId: 'strategist',
            name: 'Labyrinth Strategist',
            description: 'Tracks repeated clue, key, and timed-seal successes across distinct ticks.',
            enabled: true,
            minEpisodeCount: 4,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.2,
            deactivationThreshold: 1.0,
            evidenceWindowTicks: 600,
            cooldownTicks: 120,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({ tickLimit: 2400 }),
      })
    case 'resource-survival':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [
          {
            objectId: 'ration_center',
            actionId: 'collect_ration_center',
            kind: 'resource',
            periodTicks: 180,
            openTicks: 120,
            phaseOffsetTicks: 0,
            respawnCooldownTicks: 90,
          },
        ],
        zoneRules: [
          {
            id: 'exhaustion_elim',
            name: 'Exhaustion Elimination',
            kind: 'eliminate',
            priority: 10,
            when: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
            effects: [],
            targetObjectId: null,
            reason: 'energyDepleted',
            maxRecoveries: 0,
            recoveryWindowTicks: null,
            recoveryCooldownTicks: 0,
          },
          {
            id: 'shelter_recovery',
            name: 'Shelter Recovery Pad',
            kind: 'recover',
            priority: 5,
            when: {
              op: 'any',
              children: [
                { op: 'atObject', objectId: 'rest_west' },
                { op: 'atObject', objectId: 'rest_shelter' },
              ],
            },
            effects: [
              { op: 'changeStat', stat: 'energy', delta: 0.45 },
              { op: 'changeStat', stat: 'morale', delta: 0.15 },
            ],
            targetObjectId: 'rest_shelter',
            reason: 'shelterRevival',
            maxRecoveries: 2,
            recoveryWindowTicks: 120,
            recoveryCooldownTicks: 20,
          },
        ],
        teamStrategies: [],
        customEmergenceRules: [
          {
            id: 'emerge-forager',
            traitId: 'forager',
            name: 'Forager Emergence',
            description: 'Rewards repeated ration pickups and careful shelter rests across distinct ticks.',
            enabled: true,
            minEpisodeCount: 5,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.4,
            deactivationThreshold: 1.1,
            evidenceWindowTicks: 600,
            cooldownTicks: 150,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({
          enabled: true,
          tickLimit: 3600,
          checkpointIntervalTicks: 600,
          maxRecordedEvents: 4096,
          recoverySummary: 'Up to 2 recoveries per participant within 120 ticks at west or shelter rest pads; progress and score preserved.',
        }),
      })
    case 'resource-competition':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [
          {
            objectId: 'res_jackpot',
            actionId: 'collect_res_jackpot',
            kind: 'resource',
            periodTicks: 150,
            openTicks: 90,
            phaseOffsetTicks: 30,
            respawnCooldownTicks: 60,
          },
        ],
        zoneRules: [],
        teamStrategies: [
          {
            id: 'cobalt_competitive',
            name: 'Cobalt Competitive',
            teamId: 'cobalt',
            strategyId: 'competitive',
            preferTeamObjectives: false,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: false,
            fallbackToSolo: true,
            cooperationBias: 0.25,
            rivalryTolerance: 0.35,
          },
          {
            id: 'amber_opportunistic',
            name: 'Amber Opportunistic',
            teamId: 'amber',
            strategyId: 'opportunistic',
            preferTeamObjectives: false,
            shareCluesWithAllies: true,
            shareCluesWithRivals: true,
            yieldToTeammates: false,
            fallbackToSolo: true,
            cooperationBias: 0.55,
            rivalryTolerance: 0.5,
          },
        ],
        customEmergenceRules: [
          {
            id: 'emerge-vanguard',
            traitId: 'vanguard',
            name: 'Vanguard Emergence',
            description: 'Rewards repeated solo contested pickups and competitive scoring milestones.',
            enabled: true,
            minEpisodeCount: 5,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.6,
            deactivationThreshold: 1.2,
            evidenceWindowTicks: 540,
            cooldownTicks: 150,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({ tickLimit: 2400 }),
      })
    case 'long-term-progression':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: null,
        timedObjects: [
          {
            objectId: 'phase_one_seal',
            actionId: 'timed-passage--120--60--phase_one_seal',
            kind: 'passage',
            periodTicks: 120,
            openTicks: 60,
            phaseOffsetTicks: 0,
            respawnCooldownTicks: 0,
          },
          {
            objectId: 'phase_two_seal',
            actionId: 'timed-passage--180--90--phase_two_seal',
            kind: 'passage',
            periodTicks: 180,
            openTicks: 90,
            phaseOffsetTicks: 45,
            respawnCooldownTicks: 0,
          },
        ],
        zoneRules: [
          {
            id: 'circuit_recovery',
            name: 'Stage Pad Recovery',
            kind: 'recover',
            priority: 5,
            when: {
              op: 'any',
              children: [
                { op: 'atObject', objectId: 'rest_stage_1' },
                { op: 'atObject', objectId: 'rest_stage_2' },
                { op: 'atObject', objectId: 'rest_stage_3' },
              ],
            },
            effects: [
              { op: 'changeStat', stat: 'energy', delta: 0.4 },
              { op: 'changeStat', stat: 'focus', delta: 0.2 },
            ],
            targetObjectId: 'rest_stage_2',
            reason: 'stageCheckpointRecovery',
            maxRecoveries: 3,
            recoveryWindowTicks: 180,
            recoveryCooldownTicks: 30,
          },
        ],
        teamStrategies: [],
        customEmergenceRules: [
          {
            id: 'emerge-forager',
            traitId: 'forager',
            name: 'Forager Emergence',
            description: 'Sustained supply management across multi-stage checkpoints.',
            enabled: true,
            minEpisodeCount: 5,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.4,
            deactivationThreshold: 1.1,
            evidenceWindowTicks: 600,
            cooldownTicks: 150,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
          {
            id: 'emerge-mediator',
            traitId: 'mediator',
            name: 'Mediator Emergence',
            description: 'Long-horizon cooperative exchanges and shared route discoveries.',
            enabled: true,
            minEpisodeCount: 4,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.2,
            deactivationThreshold: 1.0,
            evidenceWindowTicks: 600,
            cooldownTicks: 120,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({
          enabled: true,
          tickLimit: 10800,
          unlimited: false,
          checkpointIntervalTicks: 600,
          maxRecordedEvents: 4096,
          maxCheckpoints: 128,
          maxHistoryEntries: 256,
          maxMessageHistory: 256,
          maxEpisodesPerAgent: 96,
          allowManualStop: true,
          recoverySummary: 'Three recoveries per participant within 180 ticks at stage rest pads; progress and score retained with bounded event-log compaction.',
        }),
      })
    case 'custom-sandbox':
      return deepFreeze({
        kind: 'scenarioExtensions',
        extensionsVersion: EXTENSIONS_VERSION,
        modeId,
        unlimitedRunPolicy: 'Explicit unlimited run (tickLimit: null, completionCondition: never). Runs continuously with bounded runtime buffers until manually stopped.',
        timedObjects: [
          {
            objectId: 'timed_window',
            actionId: 'timed-passage--90--45--sandbox_window',
            kind: 'passage',
            periodTicks: 90,
            openTicks: 45,
            phaseOffsetTicks: 0,
            respawnCooldownTicks: 0,
          },
        ],
        zoneRules: [
          {
            id: 'sandbox_recovery',
            name: 'Sandbox Recovery Pad',
            kind: 'recover',
            priority: 5,
            when: { op: 'atObject', objectId: 'sandbox_rest' },
            effects: [
              { op: 'changeStat', stat: 'energy', delta: 0.5 },
              { op: 'changeStat', stat: 'morale', delta: 0.2 },
            ],
            targetObjectId: 'sandbox_rest',
            reason: 'sandboxRecovery',
            maxRecoveries: 3,
            recoveryWindowTicks: 180,
            recoveryCooldownTicks: 15,
          },
        ],
        teamStrategies: [
          {
            id: 'cobalt_sandbox',
            name: 'Cobalt Balanced',
            teamId: 'cobalt',
            strategyId: 'balanced',
            preferTeamObjectives: true,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: true,
            cooperationBias: 0.5,
            rivalryTolerance: 0.45,
          },
          {
            id: 'amber_sandbox',
            name: 'Amber Balanced',
            teamId: 'amber',
            strategyId: 'balanced',
            preferTeamObjectives: true,
            shareCluesWithAllies: true,
            shareCluesWithRivals: false,
            yieldToTeammates: true,
            fallbackToSolo: true,
            cooperationBias: 0.5,
            rivalryTolerance: 0.45,
          },
        ],
        customEmergenceRules: [
          {
            id: 'emerge-forager',
            traitId: 'forager',
            name: 'Forager Emergence',
            description: 'Custom sandbox foraging rule (toggleable in Editor & Setup).',
            enabled: true,
            minEpisodeCount: 5,
            minDistinctTicks: 3,
            minSpanTicks: 90,
            activationThreshold: 2.4,
            deactivationThreshold: 1.1,
            evidenceWindowTicks: 600,
            cooldownTicks: 150,
            stepDelta: 0.08,
            maxIntensity: 0.32,
          },
        ],
        longDuration: baseLongDuration({
          enabled: true,
          tickLimit: null,
          unlimited: true,
          checkpointIntervalTicks: 600,
          maxRecordedEvents: 4096,
          maxCheckpoints: 128,
          maxHistoryEntries: 256,
          maxMessageHistory: 256,
          maxEpisodesPerAgent: 112,
          allowManualStop: true,
          recoverySummary: 'Unlimited sandbox: manual stop ends the run cleanly; recovery pads allow up to 3 revivals within 180 ticks while keeping progress and score.',
        }),
      })
  }
}

export const SCENARIO_EXTENSIONS_BY_ID: Readonly<Record<ScenarioModeId, ScenarioAuthoringExtensions>> = deepFreeze({
  'obstacle-course': createDefaultExtensionsForMode('obstacle-course'),
  'coop-gate': createDefaultExtensionsForMode('coop-gate'),
  'maze-puzzle': createDefaultExtensionsForMode('maze-puzzle'),
  'resource-survival': createDefaultExtensionsForMode('resource-survival'),
  'resource-competition': createDefaultExtensionsForMode('resource-competition'),
  'long-term-progression': createDefaultExtensionsForMode('long-term-progression'),
  'custom-sandbox': createDefaultExtensionsForMode('custom-sandbox'),
})
