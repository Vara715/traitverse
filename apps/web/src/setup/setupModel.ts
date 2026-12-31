import { BUDGET_EPSILON, fitTraitsToBudget } from './allocation'
import {
  BUILTIN_TRAITS,
  CAPABILITY_KEYS,
  DEFAULT_CAPABILITY_VALUE,
  DEFAULT_TRAIT_BUDGET,
  EQUAL_DEFAULT_CAPABILITIES,
  PRESET_CHARACTERS,
  generateSeededTraitMix,
  resolveCharacterCapabilities,
  shuffleStartingOrder,
  validateCharacterLineup,
} from '@traitverse/content/characters/index'
import type {
  CapabilityConfig,
  CapabilityKey,
  CapabilityValues,
  TraitBudgetMode,
} from '@traitverse/content/characters/index'
import {
  DEFAULT_ACTIONS,
  DEFAULT_CHARACTERS,
  DEFAULT_OBSTACLE_OBJECTIVES,
  DEFAULT_OBSTACLE_SEED,
  DEFAULT_TRAITS,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_TEAMS,
  RESERVE_CHARACTERS,
  SCENARIO_EXTENSIONS_BY_ID,
  buildObstacleCourseConfiguration,
  getCuratedScenario,
  validateScenarioExtensions,
} from '@traitverse/content/catalog/index'
import type { CourseRulesetSpec, ScenarioAuthoringExtensions } from '@traitverse/content/catalog/index'
import type { SetupRulesOverrides } from './SetupRulesPanel'
import { validateShowdownV3Options } from '@traitverse/content/scenarios/showdown/index'
import { CharacterTemplateSchema, TraitDefinitionSchema, parseConfiguration } from '@traitverse/schema/index'
import type { V3Options } from '@traitverse/schema/index'
import type { CharacterTemplate, Configuration, TraitDefinition } from '@traitverse/schema/index'
import { SeedSchema } from '@traitverse/schema/shared'
import { computeEffectiveDimensionsFromTraits } from '@traitverse/core/personality/index'
import { getQuickStartConfiguration } from '../app/courseCatalog'
import type { ScenarioId } from './ScenarioBrowser'
import { getScenario, scenarioRoster } from './ScenarioBrowser'

export const MIN_ROSTER = 2
export const MAX_ROSTER = 10
export { BUDGET_EPSILON } from './allocation'

export const TRAIT_DIMENSION_KEYS = [
  'persistence',
  'adaptability',
  'riskTolerance',
  'creativity',
  'planning',
  'cooperation',
  'competitiveness',
  'selfControl',
  'curiosity',
  'learningRate',
  'emotionalStability',
  'resourceEfficiency',
] as const

export type TraitDimensionKey = (typeof TRAIT_DIMENSION_KEYS)[number]

export const CAPABILITY_LABELS: Readonly<Record<CapabilityKey, string>> = {
  moveSpeed: 'Move speed',
  maxEnergy: 'Max energy',
  perceptionRange: 'Perception range',
  puzzleProficiency: 'Puzzle proficiency',
  interactionSkill: 'Interaction skill',
  planningCapacity: 'Planning capacity',
  learningCapacity: 'Learning capacity',
  memoryCapacity: 'Memory capacity',
}

export const DIMENSION_LABELS: Readonly<Record<TraitDimensionKey, string>> = {
  persistence: 'Persistence',
  adaptability: 'Adaptability',
  riskTolerance: 'Risk tolerance',
  creativity: 'Creativity',
  planning: 'Planning',
  cooperation: 'Cooperation',
  competitiveness: 'Competitiveness',
  selfControl: 'Self control',
  curiosity: 'Curiosity',
  learningRate: 'Learning rate',
  emotionalStability: 'Emotional stability',
  resourceEfficiency: 'Resource efficiency',
}

function uniqueById<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    result.push(item)
  }
  return result
}

/** Unified roster pool used by the setup editor (course, reserve, and preset templates). */
export const ROSTER_POOL: readonly CharacterTemplate[] = uniqueById([
  ...OBSTACLE_COURSE_CONFIGURATION.characters,
  ...DEFAULT_CHARACTERS,
  ...RESERVE_CHARACTERS,
  ...PRESET_CHARACTERS,
])

/** Built-in catalogs available in setup: course traits + six balanced preset traits. */
export const BASE_TRAITS: readonly TraitDefinition[] = uniqueById([
  ...OBSTACLE_COURSE_CONFIGURATION.traits,
  ...BUILTIN_TRAITS,
  ...DEFAULT_TRAITS,
])

export function getRosterPoolCharacter(id: string): CharacterTemplate | undefined {
  return ROSTER_POOL.find((character) => character.id === id)
}

export function resolveTraitCatalog(customTraits: readonly TraitDefinition[] = []): readonly TraitDefinition[] {
  const combined = uniqueById([...BASE_TRAITS, ...customTraits])
  const parsed = combined.map((trait) => TraitDefinitionSchema.parse(trait))
  return Object.freeze(parsed)
}

export function slugifyTraitId(value: string): string {
  const raw = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!raw) return ''
  const prefixed = /^[a-z]/.test(raw) ? raw : `trait-${raw}`
  return prefixed.slice(0, 48).replace(/-+$/g, '')
}

export function slugifyCharacterId(value: string): string {
  const raw = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!raw) return ''
  const prefixed = /^[a-z]/.test(raw) ? raw : `agent-${raw}`
  return prefixed.slice(0, 48).replace(/-+$/g, '')
}

export interface CustomCharacterDraft {
  readonly name: string
  readonly id?: string
  readonly color: string
  readonly traitId?: string
  readonly intensity?: number
}

export type CustomCharacterResult =
  | { readonly ok: true; readonly character: CharacterTemplate }
  | { readonly ok: false; readonly message: string }

export function buildCustomCharacter(
  draft: CustomCharacterDraft,
  existingIds: ReadonlySet<string>,
  catalog: readonly TraitDefinition[],
): CustomCharacterResult {
  const name = draft.name.trim()
  if (!name) return { ok: false, message: 'Enter a character name.' }
  const id = (draft.id?.trim() || slugifyCharacterId(name)).toLowerCase()
  if (!id) return { ok: false, message: 'Enter a character ID or a name that can form one.' }
  if (existingIds.has(id)) {
    return { ok: false, message: `Character ID "${id}" already exists. Choose a unique ID.` }
  }
  const chosenTrait = (draft.traitId
    ? catalog.find((trait) => trait.id === draft.traitId)
    : undefined) ?? catalog[0]
  if (!chosenTrait) {
    return { ok: false, message: 'At least one trait must exist in the catalog.' }
  }
  const intensityRaw = draft.intensity ?? 1
  const intensity = Number.isFinite(intensityRaw)
    ? Math.max(0, Math.min(1, Number(intensityRaw.toFixed(2))))
    : 1
  const parsed = CharacterTemplateSchema.safeParse({
    id,
    name,
    color: draft.color.trim(),
    traits: [{ traitId: chosenTrait.id, intensity }],
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : ''
    return { ok: false, message: `${path}${issue?.message ?? 'Invalid custom character.'}` }
  }
  return { ok: true, character: parsed.data }
}

export interface CustomTraitDraft {
  readonly name: string
  readonly id?: string
  readonly description?: string
  readonly color: string
  readonly modifiers: readonly { readonly dimension: TraitDimensionKey; readonly value: number }[]
}

export type CustomTraitResult =
  | { readonly ok: true; readonly trait: TraitDefinition }
  | { readonly ok: false; readonly message: string }

export function buildCustomTrait(
  draft: CustomTraitDraft,
  existingIds: ReadonlySet<string>,
): CustomTraitResult {
  const name = draft.name.trim()
  if (!name) return { ok: false, message: 'Enter a custom trait name.' }
  const id = (draft.id?.trim() || slugifyTraitId(name)).toLowerCase()
  if (!id) return { ok: false, message: 'Enter a trait ID or a name that can form one.' }
  if (existingIds.has(id)) {
    return { ok: false, message: `Trait ID "${id}" already exists. Choose a unique ID.` }
  }
  const modifiers = draft.modifiers.filter(
    (modifier) => Number.isFinite(modifier.value) && modifier.value !== 0,
  )
  if (modifiers.length === 0) {
    return { ok: false, message: 'Add at least one non-zero trait modifier.' }
  }
  const candidate = {
    id,
    name,
    description: draft.description?.trim() ?? '',
    color: draft.color,
    modifiers: modifiers.map((modifier) => ({
      dimension: modifier.dimension,
      value: Number(Math.max(-1, Math.min(1, modifier.value)).toFixed(2)),
    })),
  }
  const parsed = TraitDefinitionSchema.safeParse(candidate)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : ''
    return { ok: false, message: `${path}${issue?.message ?? 'Invalid custom trait.'}` }
  }
  return { ok: true, trait: parsed.data }
}

export interface TraitPreviewRow {
  readonly dimension: TraitDimensionKey
  readonly label: string
  readonly value: number
}

/** Evaluate a custom or built-in trait at full intensity with the same core formula used by agents. */
export function previewTraitEffect(trait: TraitDefinition): {
  readonly rows: readonly TraitPreviewRow[]
  readonly summary: string
} {
  const effective = computeEffectiveDimensionsFromTraits({
    assignments: [{ traitId: trait.id, intensity: 1 }],
    catalog: [trait],
  })
  const rows = TRAIT_DIMENSION_KEYS.map((dimension) => ({
    dimension,
    label: DIMENSION_LABELS[dimension],
    value: effective.values[dimension],
  })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || a.label.localeCompare(b.label))
  const nonZero = rows.filter((row) => Math.abs(row.value) > BUDGET_EPSILON)
  const summary = nonZero.length === 0
    ? 'No net dimension changes at intensity 1.00.'
    : nonZero
        .map((row) => `${row.label} ${row.value > 0 ? '+' : ''}${row.value.toFixed(2)}`)
        .join(' · ')
  return { rows, summary }
}

/** Course templates predate the six-trait catalog and spell Hard Work differently. */
export function balancedCharacter(character: CharacterTemplate, budget: number): CharacterTemplate {
  const traits = BUILTIN_TRAITS.map(({ id }) => ({
    traitId: id,
    intensity: character.traits.find(entry => entry.traitId === id
      || (id === 'hard-work' && entry.traitId === 'hard_work'))?.intensity ?? 0,
  }))
  return fitCharacterToBudget({ ...character, traits }, budget)
}

/** Resolve against roster order before the seeded spawn shuffle. */
export function resolveTeams(
  characters: readonly CharacterTemplate[],
  assignments: Readonly<Record<string, string>>,
  teams: CourseRulesetSpec['teams'],
): CourseRulesetSpec['teams'] {
  const options = teams.length ? teams : OBSTACLE_COURSE_TEAMS
  const members = characters.map(({ id }, index) => {
    const chosen = Object.hasOwn(assignments, id) ? assignments[id] : undefined
    const original = options.find(team => team.memberTemplateIds.includes(id))
    return {
      id,
      team: chosen ?? original?.id ?? options[index % options.length]!.id,
    }
  })
  return options.map(team => ({
    ...team,
    memberTemplateIds: members.filter(member => member.team === team.id).map(member => member.id),
  }))
}

export interface SetupLaunchInput {
  readonly scenarioId: ScenarioId
  readonly seed: number
  readonly characters: readonly CharacterTemplate[]
  readonly customTraits?: readonly TraitDefinition[]
  readonly budgetMode?: TraitBudgetMode
  readonly randomizeOrder?: boolean
  readonly capabilityConfig?: CapabilityConfig
  readonly teamAssignments?: Readonly<Record<string, string>>
  readonly pristineTemplateSet?: 'course' | 'presets' | null
  readonly rulesOverrides?: SetupRulesOverrides | undefined
}

export type SetupBuildResult =
  | {
      readonly ok: true
      readonly config: Configuration
      readonly templateSetLabel: string
      readonly capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
      readonly ruleset?: CourseRulesetSpec | undefined
      readonly extensions?: ScenarioAuthoringExtensions | undefined
    }
  | { readonly ok: false; readonly message: string }

export function buildSetupConfiguration(input: SetupLaunchInput): SetupBuildResult {
  try {
    return buildValidatedSetup(input)
  } catch (reason) {
    return { ok: false, message: reason instanceof Error ? reason.message : 'Invalid setup.' }
  }
}

function buildValidatedSetup(input: SetupLaunchInput): SetupBuildResult {
  const parsedSeed = SeedSchema.safeParse(input.seed)
  if (!parsedSeed.success) {
    return { ok: false, message: 'Seed must be a whole number from 0 to 4294967295.' }
  }
  const scenario = getScenario(input.scenarioId)
  const customTraits = input.customTraits ?? []
  let catalog: readonly TraitDefinition[]
  try {
    catalog = input.budgetMode?.mode === 'equal' ? BUILTIN_TRAITS : resolveTraitCatalog(customTraits)
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Trait catalog is invalid.',
    }
  }

  const budgetMode: TraitBudgetMode = input.budgetMode ?? { mode: 'unrestricted' }
  let validatedCharacters: readonly CharacterTemplate[]
  try {
    validatedCharacters = validateCharacterLineup(input.characters, catalog, budgetMode)
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Roster is invalid.',
    }
  }

  let capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
  try {
    capabilitiesByCharacterId = resolveCharacterCapabilities(
      validatedCharacters.map((character) => character.id),
      input.capabilityConfig,
    )
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Capability settings are invalid.',
    }
  }

  const profiles = Object.values(capabilitiesByCharacterId)
  if (budgetMode.mode === 'equal' && profiles.some(profile =>
    CAPABILITY_KEYS.some(key => profile[key] !== profiles[0]![key]))) {
    return { ok: false, message: 'Balanced mode requires identical starting capabilities. Use a shared baseline or switch to Sandbox.' }
  }
  const tuned = profiles.some(profile => CAPABILITY_KEYS.some(key => profile[key] !== DEFAULT_CAPABILITY_VALUE))
  const overrides = input.rulesOverrides
  const v3: V3Options | undefined = overrides?.v3 !== undefined
    ? validateShowdownV3Options(overrides.v3)
    : undefined
  const configure = (config: Configuration, adaptive: boolean): Configuration => {
    if (!tuned && !adaptive && !v3) return config
    return parseConfiguration({
      ...config,
      runtime: {
        version: 1,
        ...config.runtime,
        ...(tuned || adaptive ? { adaptive: true } : {}),
        ...(tuned ? { capabilitiesByCharacterId } : {}),
        ...(v3 ? { v3 } : {}),
      },
    })
  }

  const orderedCharacters = input.randomizeOrder
    ? shuffleStartingOrder(validatedCharacters, parsedSeed.data)
    : validatedCharacters
  const effectiveTickLimit = overrides?.unlimited === true
    ? null
    : overrides?.tickLimit !== undefined
      ? overrides.tickLimit
      : scenario.tickLimit

  // Preserve the exact canonical Quick Start configuration for untouched rosters and default rules.
  if (
    !overrides &&
    !Object.keys(input.teamAssignments ?? {}).length &&
    input.pristineTemplateSet &&
    !input.randomizeOrder &&
    customTraits.length === 0 &&
    ((budgetMode.mode === 'unrestricted' && input.pristineTemplateSet === 'course') ||
      (budgetMode.mode === 'equal' && input.pristineTemplateSet === 'presets'))
  ) {
    const quick = getQuickStartConfiguration(input.pristineTemplateSet, parsedSeed.data)
    if (!quick.ok) return { ok: false, message: quick.message }
    const defaultScenario = scenario.id === 'obstacle-course' || scenario.id === 'preset-lab'
    if (defaultScenario && quick.config.scenario.tickLimit === effectiveTickLimit &&
      JSON.stringify(quick.config.characters) === JSON.stringify(validatedCharacters)) {
      return {
        ok: true,
        config: configure(quick.config, false),
        templateSetLabel: quick.templateSet.label,
        capabilitiesByCharacterId,
      }
    }
  }

  const curated = getCuratedScenario(scenario.curatedId ?? 'obstacle-course')
  const useCuratedGeometry = scenario.id !== 'obstacle-course' &&
    scenario.id !== 'obstacle-endurance' &&
    scenario.id !== 'preset-lab'
  const built = buildObstacleCourseConfiguration({
    map: useCuratedGeometry ? curated.map : undefined,
    seed: parsedSeed.data,
    characters: orderedCharacters,
    traits: catalog,
    actions: useCuratedGeometry ? curated.configuration.actions : DEFAULT_ACTIONS,
    objectives: useCuratedGeometry ? curated.configuration.scenario.objectives : DEFAULT_OBSTACLE_OBJECTIVES,
    tickLimit: effectiveTickLimit,
  })
  if (!built.ok) {
    return {
      ok: false,
      message: built.errors[0]?.message ?? 'Unable to build a valid scenario configuration.',
    }
  }

  const baseRuleset = curated.ruleset
  const mode = overrides?.primaryMode ?? scenario.primaryRankingMode ?? baseRuleset.primaryMode
  const useTeams = mode === 'teamObjective'
  const teams = useTeams || baseRuleset.teams.length
    ? resolveTeams(validatedCharacters, useTeams ? input.teamAssignments ?? {} : {}, baseRuleset.teams)
    : []
  const baseTeams = teams.filter(team => team.memberTemplateIds.length > 0)
  if (useTeams && (baseTeams.length < 2 ||
    baseTeams.flatMap(team => team.memberTemplateIds).length !== validatedCharacters.length)) {
    return { ok: false, message: 'Assign each character to a squad and keep both squads represented.' }
  }
  if (useTeams && !baseRuleset.objectives.some(o => o.teamRule || o.terminal)) {
    return { ok: false, message: 'Choose a map with a finish objective for team play.' }
  }
  const resolvedCompletion = overrides?.unlimited === true
    ? 'never'
    : useTeams
      ? 'teamCompleted'
      : overrides?.primaryMode === 'lastActive'
        ? 'lastActive'
        : overrides?.primaryMode !== undefined &&
            (baseRuleset.endConditions.completionCondition === 'teamCompleted' ||
              baseRuleset.endConditions.completionCondition === 'lastActive')
          ? (effectiveTickLimit === null ? 'never' : 'allActiveFinished')
          : baseRuleset.endConditions.completionCondition
  const resolvedRuleset: CourseRulesetSpec = {
    ...baseRuleset,
    primaryMode: mode,
    objectives: baseRuleset.objectives.map(objective => {
      if (useTeams && objective.terminal && !objective.teamRule) {
        return {
          ...objective, mode: 'teamObjective' as const,
          teamRule: { aggregation: 'allMembers' as const, quorumCount: null, requireActiveOnly: false },
        }
      }
      if (!useTeams && objective.mode === 'teamObjective') {
        return { ...objective, mode: 'completionOrder' as const, teamRule: null }
      }
      return objective
    }),
    teams: baseTeams,
    recoveryPolicy: {
      ...baseRuleset.recoveryPolicy,
      enabled: overrides?.recoveryEnabled ?? baseRuleset.recoveryPolicy.enabled,
      ...(overrides?.recoveryWindowTicks !== undefined
        ? { windowTicks: overrides.recoveryWindowTicks }
        : {}),
      ...(overrides?.recoveryEnabled === true && baseRuleset.recoveryPolicy.maxRecoveriesPerParticipant === 0
        ? { maxRecoveriesPerParticipant: 1 }
        : {}),
    },
    endConditions: {
      ...baseRuleset.endConditions,
      tickLimit: effectiveTickLimit,
      allowManualStop: overrides?.allowManualStop ?? baseRuleset.endConditions.allowManualStop,
      tiePolicy: overrides?.tiePolicy ?? baseRuleset.endConditions.tiePolicy,
      completionCondition: resolvedCompletion,
    },
  }

  const baseExt = SCENARIO_EXTENSIONS_BY_ID[scenario.modeId ?? 'obstacle-course']
  const builtObjIds = new Set(built.value.scenario.objects.map(obj => obj.id))
  const builtActionIds = new Set(built.value.actions.map(action => action.id))
  const resolvedTimedObjects = scenario.id === 'clue-puzzle'
    ? [
        {
          objectId: 'timed_arch',
          actionId: 'timed-passage--60--30--north_window',
          kind: 'passage' as const,
          periodTicks: 60,
          openTicks: 30,
          phaseOffsetTicks: 0,
          respawnCooldownTicks: 0,
        },
      ]
    : baseExt.timedObjects.filter(
        item => builtObjIds.has(item.objectId) && (item.actionId === null || builtActionIds.has(item.actionId)),
      )
  const resolvedZoneRules = baseExt.zoneRules.filter(
    rule => rule.targetObjectId === null || builtObjIds.has(rule.targetObjectId),
  )
  const resolvedExtensions: ScenarioAuthoringExtensions = {
    ...baseExt,
    timedObjects: resolvedTimedObjects,
    zoneRules: resolvedZoneRules,
    unlimitedRunPolicy:
      effectiveTickLimit === null
        ? (baseExt.unlimitedRunPolicy ?? 'Unlimited run (tickLimit: null) with bounded runtime buffers until manually stopped.')
        : null,
    teamStrategies: baseExt.teamStrategies
      .filter(strat => baseTeams.some(team => team.id === strat.teamId))
      .map(strat => ({ ...strat, strategyId: overrides?.teamStrategyId ?? strat.strategyId })),
    customEmergenceRules: overrides?.customEmergenceEnabled !== undefined
      ? baseExt.customEmergenceRules.map(rule => ({ ...rule, enabled: overrides.customEmergenceEnabled! }))
      : baseExt.customEmergenceRules,
    longDuration: {
      ...baseExt.longDuration,
      enabled: overrides?.longDurationEnabled ?? baseExt.longDuration.enabled,
      tickLimit: effectiveTickLimit,
      unlimited: effectiveTickLimit === null,
      allowManualStop: resolvedRuleset.endConditions.allowManualStop,
      checkpointIntervalTicks: overrides?.checkpointIntervalTicks ?? baseExt.longDuration.checkpointIntervalTicks,
      maxRecordedEvents: overrides?.maxRecordedEvents ?? baseExt.longDuration.maxRecordedEvents,
    },
  }
  const extCheck = validateScenarioExtensions(resolvedExtensions, {
    knownObjectIds: builtObjIds,
    knownActionIds: builtActionIds,
    knownTeamIds: new Set(resolvedRuleset.teams.map(team => team.id)),
  })

  const label = input.pristineTemplateSet === 'course' && !input.randomizeOrder && !useCuratedGeometry && !overrides
    ? 'Course templates'
    : input.pristineTemplateSet === 'presets' && !input.randomizeOrder && !useCuratedGeometry && !overrides
      ? 'Balanced trait presets'
      : `${orderedCharacters.length}-agent ${scenario.name}`

  return {
    ok: true,
    config: configure(built.value, true),
    templateSetLabel: label,
    capabilitiesByCharacterId,
    ruleset: resolvedRuleset,
    ...(extCheck.ok ? { extensions: extCheck.value } : {}),
  }
}

export interface SetupFairnessInput {
  readonly seed: number
  readonly characters: readonly CharacterTemplate[]
  readonly catalog: readonly TraitDefinition[]
  readonly budgetMode: TraitBudgetMode
  readonly capabilityConfig?: CapabilityConfig | undefined
}

export type FairnessStatus = 'fair' | 'info' | 'warning' | 'invalid'

export interface FairnessIndicator {
  readonly id: string
  readonly label: string
  readonly status: FairnessStatus
  readonly statusLabel: string
  readonly detail: string
}

export interface CapabilitySpreadRow {
  readonly key: CapabilityKey
  readonly label: string
  readonly min: number
  readonly max: number
  readonly spread: number
}

export function characterTraitTotal(character: CharacterTemplate): number {
  return character.traits.reduce((sum, entry) => sum + entry.intensity, 0)
}

export function pruneCapabilityConfig(
  capabilityConfig: CapabilityConfig | undefined,
  characterIds: readonly string[],
): CapabilityConfig | undefined {
  if (!capabilityConfig || capabilityConfig.mode !== 'configured') return capabilityConfig
  const activeIds = new Set(characterIds)
  const perCharacter = Object.fromEntries(
    Object.entries(capabilityConfig.perCharacter ?? {}).filter(([characterId]) => activeIds.has(characterId)),
  )
  return { ...capabilityConfig, perCharacter }
}

export function deriveCapabilitySpreads(
  characterIds: readonly string[],
  capabilityConfig?: CapabilityConfig,
): { readonly capabilities: Readonly<Record<string, CapabilityValues>>; readonly rows: readonly CapabilitySpreadRow[]; readonly equal: boolean } {
  let capabilities: Readonly<Record<string, CapabilityValues>>
  try {
    capabilities = resolveCharacterCapabilities(characterIds, pruneCapabilityConfig(capabilityConfig, characterIds))
  } catch {
    capabilities = Object.fromEntries(
      characterIds.map((id) => [id, EQUAL_DEFAULT_CAPABILITIES]),
    ) as Record<string, CapabilityValues>
  }
  const rows = CAPABILITY_KEYS.map((key) => {
    const values = characterIds.map((id) => capabilities[id]?.[key] ?? DEFAULT_CAPABILITY_VALUE)
    const min = values.length > 0 ? Math.min(...values) : DEFAULT_CAPABILITY_VALUE
    const max = values.length > 0 ? Math.max(...values) : DEFAULT_CAPABILITY_VALUE
    return {
      key,
      label: CAPABILITY_LABELS[key],
      min,
      max,
      spread: Number((max - min).toFixed(4)),
    }
  })
  return {
    capabilities,
    rows,
    equal: rows.every((row) => row.spread <= BUDGET_EPSILON),
  }
}

export function deriveFairnessIndicators(input: SetupFairnessInput): readonly FairnessIndicator[] {
  const count = input.characters.length
  const countValid = count >= MIN_ROSTER && count <= MAX_ROSTER
  const indicators: FairnessIndicator[] = [
    {
      id: 'roster-size',
      label: 'Roster size',
      status: countValid ? 'fair' : 'invalid',
      statusLabel: countValid ? 'Valid' : 'Invalid',
      detail: `${count} of ${MIN_ROSTER}–${MAX_ROSTER} agents selected.`,
    },
  ]

  const seedValid = SeedSchema.safeParse(input.seed).success
  indicators.push({
    id: 'seed',
    label: 'Seed',
    status: seedValid ? 'fair' : 'invalid',
    statusLabel: seedValid ? 'Valid' : 'Invalid',
    detail: seedValid
      ? `Deterministic seed ${input.seed} drives decisions, starts, and tie-breaking.`
      : 'Seed must be a whole number from 0 to 4294967295.',
  })

  const traitIndex = new Map(input.catalog.map((trait) => [trait.id, trait]))
  const missingRefs: string[] = []
  const totals: number[] = []
  for (const character of input.characters) {
    let total = 0
    for (const entry of character.traits) {
      if (!traitIndex.has(entry.traitId)) missingRefs.push(`${character.name}: ${entry.traitId}`)
      total += entry.intensity
    }
    totals.push(total)
  }
  const minTotal = totals.length > 0 ? Math.min(...totals) : 0
  const maxTotal = totals.length > 0 ? Math.max(...totals) : 0
  if (input.budgetMode.mode === 'equal') {
    const budget = input.budgetMode.budget
    const offBudget = input.characters.filter(
      (character) => Math.abs(characterTraitTotal(character) - budget) > BUDGET_EPSILON,
    )
    const budgetOk = offBudget.length === 0 && missingRefs.length === 0
    indicators.push({
      id: 'trait-budget',
      label: 'Trait budget',
      status: budgetOk ? 'fair' : 'warning',
      statusLabel: budgetOk ? 'Fair' : 'Review',
      detail: budgetOk
        ? `Every agent totals exactly ${budget.toFixed(2)} intensity.`
        : `${offBudget.length} agent(s) do not total ${budget.toFixed(2)} (totals ${minTotal.toFixed(2)}–${maxTotal.toFixed(2)}).`,
    })
  } else {
    indicators.push({
      id: 'trait-budget',
      label: 'Trait budget',
      status: missingRefs.length === 0 ? 'info' : 'invalid',
      statusLabel: missingRefs.length === 0 ? 'Unrestricted' : 'Invalid',
      detail: missingRefs.length === 0
        ? `Unrestricted intensities in [0, 1]; per-agent totals range ${minTotal.toFixed(2)}–${maxTotal.toFixed(2)}.`
        : `Unknown trait reference(s): ${missingRefs.join(', ')}.`,
    })
  }

  const spreads = deriveCapabilitySpreads(
    input.characters.map((character) => character.id),
    input.capabilityConfig,
  )
  const maxSpread = spreads.rows.reduce((max, row) => Math.max(max, row.spread), 0)
  const capabilityMode = input.capabilityConfig?.mode ?? 'equal'
  const sharedValues = input.characters.flatMap((character) =>
    CAPABILITY_KEYS.map((key) => spreads.capabilities[character.id]?.[key] ?? DEFAULT_CAPABILITY_VALUE),
  )
  const minShared = sharedValues.length > 0 ? Math.min(...sharedValues) : DEFAULT_CAPABILITY_VALUE
  const maxShared = sharedValues.length > 0 ? Math.max(...sharedValues) : DEFAULT_CAPABILITY_VALUE
  const sharedBaselineLabel = Math.abs(maxShared - minShared) <= BUDGET_EPSILON
    ? `${Math.round(minShared * 100)}% baseline`
    : `${Math.round(minShared * 100)}%–${Math.round(maxShared * 100)}% shared values`
  indicators.push({
    id: 'capability-parity',
    label: 'Capability fairness',
    status: spreads.equal ? 'fair' : 'info',
    statusLabel: spreads.equal ? 'Fair' : 'Varied',
    detail: spreads.equal
      ? `All agents share identical starting capabilities (${sharedBaselineLabel}).`
      : `${capabilityMode === 'configured' ? 'Configured' : 'Shared'} capability settings vary by up to ${Math.round(maxSpread * 100)} percentage points.`,
  })

  indicators.push({
    id: 'starting-positions',
    label: 'Starting positions',
    status: 'fair',
    statusLabel: 'Fair',
    detail: `${count} distinct course spawn slots are assigned from the roster order${count <= 6 ? '' : ' and reserve slots'}.`,
  })

  return indicators
}

/** Return a new character whose included intensities total `budget` (or 1.0 each when budget exceeds trait count). */
export function fitCharacterToBudget(character: CharacterTemplate, budget: number): CharacterTemplate {
  return { ...character, traits: fitTraitsToBudget(character.traits, budget) }
}

export function makeBalancedTraitMix(
  character: CharacterTemplate,
  catalog: readonly TraitDefinition[],
  budgetMode: TraitBudgetMode,
  seed: number,
): CharacterTemplate {
  const mix = generateSeededTraitMix(catalog, seed, budgetMode)
  return {
    id: character.id,
    name: character.name,
    color: character.color,
    traits: mix,
  }
}

export {
  CAPABILITY_KEYS,
  DEFAULT_TRAIT_BUDGET,
  PRESET_CHARACTERS,
  DEFAULT_OBSTACLE_SEED,
  scenarioRoster,
}
