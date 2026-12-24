import { ContentIdSchema, LIMITS, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { TraitDefinition } from '@traitverse/schema/index'
import { EPISODE_KINDS, EPISODE_OUTCOMES } from '../memory/episodic/types'
import type { EpisodeKind, EpisodeOutcome } from '../memory/episodic/types'
import { normalizeTraitCatalog } from '../personality/config'
import { LEARNING_LIMITS } from './types'
import type {
  EmergenceLimits,
  EmergenceMatchCriteria,
  EmergenceRegistry,
  EmergenceRule,
  EmergenceValidationIssue,
  EmergenceValidationResult,
} from './types'

const KIND_SET = new Set<string>(EPISODE_KINDS)
const OUTCOME_SET = new Set<string>(EPISODE_OUTCOMES)
const TAG_PATTERN = /^[a-z][a-z0-9_-]*$/

const REGISTRY_KEYS = new Set(['kind', 'registryVersion', 'limits', 'traits', 'rules'])
const LIMITS_KEYS = new Set([
  'maxEmergentTraitsPerRun',
  'maxActivationsPerTraitPerRun',
  'maxTotalActivationsPerRun',
  'maxTotalIntensityDeltaPerRun',
  'maxEvidenceRefsPerRule',
])
const RULE_KEYS = new Set([
  'id',
  'traitId',
  'name',
  'description',
  'enabled',
  'match',
  'minEpisodeCount',
  'minDistinctTicks',
  'minSpanTicks',
  'minDistinctCounterparts',
  'activationThreshold',
  'deactivationThreshold',
  'decayPerTick',
  'evidenceWindowTicks',
  'cooldownTicks',
  'stepDelta',
  'deactivationStepDelta',
  'maxIntensity',
  'maxActivationsPerRun',
  'maxDeactivationsPerRun',
])
const MATCH_KEYS = new Set([
  'kinds',
  'outcomes',
  'actionIds',
  'anyTags',
  'allTags',
  'minReward',
  'maxReward',
  'minSalience',
  'minConfidence',
  'requireCounterpart',
  'evidenceWeight',
  'useSalienceConfidenceWeight',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: readonly (string | number)[],
  issues: EmergenceValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !allowed.has(key)) {
      issues.push({ path: [...path, key], message: `Unexpected property '${key}'` })
    }
  }
}

function validateInteger(
  value: unknown,
  min: number,
  max: number,
  path: readonly (string | number)[],
  issues: EmergenceValidationIssue[],
): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    issues.push({ path, message: `Expected integer within [${min}, ${max}]` })
    return null
  }
  return value
}

function validateFinite(
  value: unknown,
  min: number,
  max: number,
  path: readonly (string | number)[],
  issues: EmergenceValidationIssue[],
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    issues.push({ path, message: `Expected finite number within [${min}, ${max}]` })
    return null
  }
  return value
}

function validateStringArray(
  value: unknown,
  path: readonly (string | number)[],
  issues: EmergenceValidationIssue[],
  checkItem: (item: string) => boolean,
  label: string,
  maxItems = 16,
  requireNonEmpty = false,
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    issues.push({ path, message: `Expected an array of ${label}` })
    return undefined
  }
  if (requireNonEmpty && value.length === 0) {
    issues.push({ path, message: `Expected non-empty array of ${label}` })
    return undefined
  }
  if (value.length > maxItems) {
    issues.push({ path, message: `Array exceeds maximum of ${maxItems} ${label}` })
    return undefined
  }
  const seen = new Set<string>()
  const parsed: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i]
    if (typeof raw !== 'string' || !checkItem(raw)) {
      issues.push({ path: [...path, i], message: `Invalid ${label}: ${String(raw)}` })
      continue
    }
    if (seen.has(raw)) {
      issues.push({ path: [...path, i], message: `Duplicate ${label}: ${raw}` })
      continue
    }
    seen.add(raw)
    parsed.push(raw)
  }
  return Object.freeze(parsed)
}

function validateMatchCriteria(
  raw: unknown,
  path: readonly (string | number)[],
  issues: EmergenceValidationIssue[],
): EmergenceMatchCriteria | null {
  if (!isPlainObject(raw)) {
    issues.push({ path, message: 'Expected match criteria object' })
    return null
  }
  checkUnknownKeys(raw, MATCH_KEYS, path, issues)

  const kinds = validateStringArray(
    raw.kinds,
    [...path, 'kinds'],
    issues,
    (k) => KIND_SET.has(k),
    'episode kind',
    16,
    true,
  ) as readonly EpisodeKind[] | undefined
  const outcomes = validateStringArray(
    raw.outcomes,
    [...path, 'outcomes'],
    issues,
    (o) => OUTCOME_SET.has(o),
    'episode outcome',
    8,
    true,
  ) as readonly EpisodeOutcome[] | undefined
  const actionIds = validateStringArray(
    raw.actionIds,
    [...path, 'actionIds'],
    issues,
    (id) => ContentIdSchema.safeParse(id).success,
    'action ID',
    LIMITS.actions,
    true,
  )
  const anyTags = validateStringArray(
    raw.anyTags,
    [...path, 'anyTags'],
    issues,
    (tag) => tag.length >= 1 && tag.length <= 32 && TAG_PATTERN.test(tag),
    'tag',
    16,
    true,
  )
  const allTags = validateStringArray(
    raw.allTags,
    [...path, 'allTags'],
    issues,
    (tag) => tag.length >= 1 && tag.length <= 32 && TAG_PATTERN.test(tag),
    'tag',
    16,
    true,
  )

  const minReward = raw.minReward === undefined
    ? undefined
    : validateFinite(raw.minReward, -1, 1, [...path, 'minReward'], issues) ?? undefined
  const maxReward = raw.maxReward === undefined
    ? undefined
    : validateFinite(raw.maxReward, -1, 1, [...path, 'maxReward'], issues) ?? undefined
  if (minReward !== undefined && maxReward !== undefined && minReward > maxReward) {
    issues.push({ path: [...path, 'minReward'], message: 'minReward must be <= maxReward' })
  }
  const minSalience = raw.minSalience === undefined
    ? undefined
    : validateFinite(raw.minSalience, 0, 1, [...path, 'minSalience'], issues) ?? undefined
  const minConfidence = raw.minConfidence === undefined
    ? undefined
    : validateFinite(raw.minConfidence, 0, 1, [...path, 'minConfidence'], issues) ?? undefined
  let requireCounterpart: boolean | undefined
  if (raw.requireCounterpart !== undefined) {
    if (typeof raw.requireCounterpart !== 'boolean') {
      issues.push({ path: [...path, 'requireCounterpart'], message: 'Expected boolean' })
    } else {
      requireCounterpart = raw.requireCounterpart
    }
  }

  const evidenceWeight = validateFinite(raw.evidenceWeight, 0.01, 10, [...path, 'evidenceWeight'], issues)
  if (typeof raw.useSalienceConfidenceWeight !== 'boolean') {
    issues.push({ path: [...path, 'useSalienceConfidenceWeight'], message: 'Expected boolean' })
  }

  if (
    !kinds &&
    !outcomes &&
    !actionIds &&
    !anyTags &&
    !allTags &&
    minReward === undefined &&
    maxReward === undefined &&
    requireCounterpart !== true
  ) {
    issues.push({ path, message: 'Match criteria must include at least one constraining filter' })
  }

  if (evidenceWeight === null || typeof raw.useSalienceConfidenceWeight !== 'boolean') return null
  return Object.freeze({
    ...(kinds !== undefined ? { kinds } : {}),
    ...(outcomes !== undefined ? { outcomes } : {}),
    ...(actionIds !== undefined ? { actionIds } : {}),
    ...(anyTags !== undefined ? { anyTags } : {}),
    ...(allTags !== undefined ? { allTags } : {}),
    ...(minReward !== undefined ? { minReward } : {}),
    ...(maxReward !== undefined ? { maxReward } : {}),
    ...(minSalience !== undefined ? { minSalience } : {}),
    ...(minConfidence !== undefined ? { minConfidence } : {}),
    ...(requireCounterpart !== undefined ? { requireCounterpart } : {}),
    evidenceWeight,
    useSalienceConfidenceWeight: raw.useSalienceConfidenceWeight,
  })
}

export function validateEmergenceRegistry(
  raw: unknown,
  knownBaseTraitIds?: ReadonlySet<string>,
): EmergenceValidationResult {
  const issues: EmergenceValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [{ path: [], message: 'Expected plain emergence registry object' }] }
  }
  checkUnknownKeys(raw, REGISTRY_KEYS, [], issues)
  if (raw.kind !== 'emergenceRegistry') {
    issues.push({ path: ['kind'], message: `Expected kind 'emergenceRegistry'` })
  }
  if (raw.registryVersion !== 1) {
    issues.push({ path: ['registryVersion'], message: 'Expected registryVersion 1' })
  }

  // Limits
  let limits: EmergenceLimits | null = null
  if (!isPlainObject(raw.limits)) {
    issues.push({ path: ['limits'], message: 'Expected limits object' })
  } else {
    checkUnknownKeys(raw.limits, LIMITS_KEYS, ['limits'], issues)
    const maxEmergentTraitsPerRun = validateInteger(
      raw.limits.maxEmergentTraitsPerRun,
      1,
      LIMITS.traits,
      ['limits', 'maxEmergentTraitsPerRun'],
      issues,
    )
    const maxActivationsPerTraitPerRun = validateInteger(
      raw.limits.maxActivationsPerTraitPerRun,
      1,
      32,
      ['limits', 'maxActivationsPerTraitPerRun'],
      issues,
    )
    const maxTotalActivationsPerRun = validateInteger(
      raw.limits.maxTotalActivationsPerRun,
      1,
      128,
      ['limits', 'maxTotalActivationsPerRun'],
      issues,
    )
    const maxTotalIntensityDeltaPerRun = validateFinite(
      raw.limits.maxTotalIntensityDeltaPerRun,
      0.01,
      4,
      ['limits', 'maxTotalIntensityDeltaPerRun'],
      issues,
    )
    const maxEvidenceRefsPerRule = validateInteger(
      raw.limits.maxEvidenceRefsPerRule,
      2,
      LEARNING_LIMITS.hardMaxEvidenceRefs,
      ['limits', 'maxEvidenceRefsPerRule'],
      issues,
    )
    if (
      maxEmergentTraitsPerRun !== null &&
      maxActivationsPerTraitPerRun !== null &&
      maxTotalActivationsPerRun !== null &&
      maxTotalIntensityDeltaPerRun !== null &&
      maxEvidenceRefsPerRule !== null
    ) {
      limits = Object.freeze({
        maxEmergentTraitsPerRun,
        maxActivationsPerTraitPerRun,
        maxTotalActivationsPerRun,
        maxTotalIntensityDeltaPerRun,
        maxEvidenceRefsPerRule,
      })
    }
  }

  // Traits
  const traits: TraitDefinition[] = []
  const traitIds = new Set<string>()
  if (!Array.isArray(raw.traits)) {
    issues.push({ path: ['traits'], message: 'Expected traits array' })
  } else if (raw.traits.length > LIMITS.traits) {
    issues.push({ path: ['traits'], message: `Traits exceed maximum of ${LIMITS.traits}` })
  } else {
    for (let i = 0; i < raw.traits.length; i += 1) {
      const parsed = TraitDefinitionSchema.safeParse(raw.traits[i])
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          issues.push({ path: ['traits', i, ...issue.path], message: issue.message })
        }
        continue
      }
      if (traitIds.has(parsed.data.id)) {
        issues.push({ path: ['traits', i, 'id'], message: `Duplicate emergent trait ID: ${parsed.data.id}` })
        continue
      }
      traitIds.add(parsed.data.id)
      traits.push(parsed.data)
    }
  }

  // Rules
  const rules: EmergenceRule[] = []
  const ruleIds = new Set<string>()
  if (!Array.isArray(raw.rules)) {
    issues.push({ path: ['rules'], message: 'Expected rules array' })
  } else if (raw.rules.length > LEARNING_LIMITS.hardMaxEmergenceRules) {
    issues.push({
      path: ['rules'],
      message: `Rules exceed maximum of ${LEARNING_LIMITS.hardMaxEmergenceRules}`,
    })
  } else {
    for (let i = 0; i < raw.rules.length; i += 1) {
      const rawRule = raw.rules[i]
      const base = ['rules', i] as const
      if (!isPlainObject(rawRule)) {
        issues.push({ path: [...base], message: 'Expected plain rule object' })
        continue
      }
      checkUnknownKeys(rawRule, RULE_KEYS, base, issues)
      const id = typeof rawRule.id === 'string' && ContentIdSchema.safeParse(rawRule.id).success
        ? rawRule.id
        : null
      if (!id) {
        issues.push({ path: [...base, 'id'], message: `Invalid rule ID: ${String(rawRule.id)}` })
      } else if (ruleIds.has(id)) {
        issues.push({ path: [...base, 'id'], message: `Duplicate emergence rule ID: ${id}` })
      } else {
        ruleIds.add(id)
      }
      const traitId = typeof rawRule.traitId === 'string' && ContentIdSchema.safeParse(rawRule.traitId).success
        ? rawRule.traitId
        : null
      if (!traitId) {
        issues.push({ path: [...base, 'traitId'], message: `Invalid traitId: ${String(rawRule.traitId)}` })
      } else if (!traitIds.has(traitId) && !knownBaseTraitIds?.has(traitId)) {
        issues.push({ path: [...base, 'traitId'], message: `Unknown emergent trait reference: ${traitId}` })
      }
      const name = typeof rawRule.name === 'string' && rawRule.name.length >= 1 && rawRule.name.length <= 80
        ? rawRule.name
        : null
      if (!name) issues.push({ path: [...base, 'name'], message: 'Expected name of 1..80 characters' })
      const description = typeof rawRule.description === 'string' && rawRule.description.length <= 512
        ? rawRule.description
        : null
      if (description === null) {
        issues.push({ path: [...base, 'description'], message: 'Expected description up to 512 characters' })
      }
      if (typeof rawRule.enabled !== 'boolean') {
        issues.push({ path: [...base, 'enabled'], message: 'Expected boolean enabled flag' })
      }

      const match = validateMatchCriteria(rawRule.match, [...base, 'match'], issues)
      const maxRefs = limits?.maxEvidenceRefsPerRule ?? LEARNING_LIMITS.hardMaxEvidenceRefs
      const minEpisodeCount = validateInteger(rawRule.minEpisodeCount, 2, maxRefs, [...base, 'minEpisodeCount'], issues)
      const minDistinctTicks = validateInteger(rawRule.minDistinctTicks, 2, maxRefs, [...base, 'minDistinctTicks'], issues)
      const minSpanTicks = validateInteger(rawRule.minSpanTicks, 1, LIMITS.tick, [...base, 'minSpanTicks'], issues)
      const minDistinctCounterparts = validateInteger(
        rawRule.minDistinctCounterparts,
        0,
        LIMITS.agents,
        [...base, 'minDistinctCounterparts'],
        issues,
      )
      const activationThreshold = validateFinite(
        rawRule.activationThreshold,
        0.01,
        100,
        [...base, 'activationThreshold'],
        issues,
      )
      const deactivationThreshold = validateFinite(
        rawRule.deactivationThreshold,
        0,
        100,
        [...base, 'deactivationThreshold'],
        issues,
      )
      if (
        activationThreshold !== null &&
        deactivationThreshold !== null &&
        deactivationThreshold >= activationThreshold
      ) {
        issues.push({
          path: [...base, 'deactivationThreshold'],
          message: 'deactivationThreshold must be strictly less than activationThreshold for hysteresis',
        })
      }
      const decayPerTick = validateFinite(rawRule.decayPerTick, 0, 1, [...base, 'decayPerTick'], issues)
      const evidenceWindowTicks = validateInteger(
        rawRule.evidenceWindowTicks,
        1,
        LIMITS.tick,
        [...base, 'evidenceWindowTicks'],
        issues,
      )
      const cooldownTicks = validateInteger(rawRule.cooldownTicks, 0, LIMITS.tick, [...base, 'cooldownTicks'], issues)
      const stepDelta = validateFinite(rawRule.stepDelta, 0.001, 0.25, [...base, 'stepDelta'], issues)
      const deactivationStepDelta = validateFinite(
        rawRule.deactivationStepDelta,
        0,
        0.25,
        [...base, 'deactivationStepDelta'],
        issues,
      )
      const maxIntensity = validateFinite(rawRule.maxIntensity, 0.001, 1, [...base, 'maxIntensity'], issues)
      const maxActivationsPerRun = validateInteger(
        rawRule.maxActivationsPerRun,
        1,
        limits?.maxActivationsPerTraitPerRun ?? 32,
        [...base, 'maxActivationsPerRun'],
        issues,
      )
      const maxDeactivationsPerRun = validateInteger(
        rawRule.maxDeactivationsPerRun,
        0,
        32,
        [...base, 'maxDeactivationsPerRun'],
        issues,
      )

      if (
        minEpisodeCount !== null &&
        minDistinctTicks !== null &&
        minDistinctTicks > minEpisodeCount
      ) {
        issues.push({
          path: [...base, 'minDistinctTicks'],
          message: 'minDistinctTicks cannot exceed minEpisodeCount',
        })
      }

      if (
        id &&
        traitId &&
        name &&
        description !== null &&
        typeof rawRule.enabled === 'boolean' &&
        match &&
        minEpisodeCount !== null &&
        minDistinctTicks !== null &&
        minSpanTicks !== null &&
        minDistinctCounterparts !== null &&
        activationThreshold !== null &&
        deactivationThreshold !== null &&
        decayPerTick !== null &&
        evidenceWindowTicks !== null &&
        cooldownTicks !== null &&
        stepDelta !== null &&
        deactivationStepDelta !== null &&
        maxIntensity !== null &&
        maxActivationsPerRun !== null &&
        maxDeactivationsPerRun !== null
      ) {
        rules.push(
          Object.freeze({
            id,
            traitId,
            name,
            description,
            enabled: rawRule.enabled,
            match,
            minEpisodeCount,
            minDistinctTicks,
            minSpanTicks,
            minDistinctCounterparts,
            activationThreshold,
            deactivationThreshold,
            decayPerTick,
            evidenceWindowTicks,
            cooldownTicks,
            stepDelta,
            deactivationStepDelta,
            maxIntensity,
            maxActivationsPerRun,
            maxDeactivationsPerRun,
          }),
        )
      }
    }
  }

  if (issues.length > 0 || !limits) {
    return { ok: false, issues: Object.freeze(issues) }
  }
  return {
    ok: true,
    registry: Object.freeze({
      kind: 'emergenceRegistry',
      registryVersion: 1,
      limits,
      traits: Object.freeze(traits),
      rules: Object.freeze(rules),
    }),
  }
}

export function parseEmergenceRegistry(
  raw: unknown,
  knownBaseTraitIds?: ReadonlySet<string>,
): EmergenceRegistry {
  const result = validateEmergenceRegistry(raw, knownBaseTraitIds)
  if (!result.ok) {
    const first = result.issues[0]
    const path = first ? first.path.join('.') : ''
    throw new Error(
      `Invalid emergence registry${path ? ` at ${path}` : ''}: ${first?.message ?? 'validation failed'}`,
    )
  }
  return result.registry
}

function traitsEqual(a: TraitDefinition, b: TraitDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Produce a unified frozen trait catalog containing both the original catalog and
 * validated emergent trait definitions without mutating either input.
 */
export function extendTraitCatalogWithEmergence(
  baseCatalog: readonly TraitDefinition[],
  registry: EmergenceRegistry,
): readonly TraitDefinition[] {
  const combined = [...baseCatalog]
  const byId = new Map<string, TraitDefinition>()
  for (const trait of baseCatalog) {
    byId.set(trait.id, trait)
  }
  for (const emergent of registry.traits) {
    const existing = byId.get(emergent.id)
    if (existing) {
      if (!traitsEqual(existing, emergent)) {
        throw new Error(`Conflicting trait definition for emergent trait ID: ${emergent.id}`)
      }
      continue
    }
    byId.set(emergent.id, emergent)
    combined.push(emergent)
  }
  return normalizeTraitCatalog(combined)
}

/**
 * Default validated emergence registry mirroring `content/emergence/registry.json`.
 * All emergent traits follow the identical `TraitDefinitionSchema` format with balanced tradeoffs.
 */
export const DEFAULT_EMERGENCE_REGISTRY: EmergenceRegistry = parseEmergenceRegistry({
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
      id: 'pathfinder',
      name: 'Pathfinder',
      description:
        'Emergent fictional trait shaped by repeated successful exploration and route discoveries, trading off persistence, restraint, and frugality.',
      color: '#0284c7',
      modifiers: [
        { dimension: 'curiosity', value: 0.5 },
        { dimension: 'adaptability', value: 0.4 },
        { dimension: 'planning', value: 0.2 },
        { dimension: 'persistence', value: -0.4 },
        { dimension: 'selfControl', value: -0.4 },
        { dimension: 'resourceEfficiency', value: -0.3 },
      ],
    },
    {
      id: 'resilient',
      name: 'Resilient',
      description:
        'Emergent fictional trait shaped by repeated recovery after setbacks, trading off risk appetite, improvisation, and curiosity.',
      color: '#0d9488',
      modifiers: [
        { dimension: 'emotionalStability', value: 0.6 },
        { dimension: 'persistence', value: 0.5 },
        { dimension: 'riskTolerance', value: -0.4 },
        { dimension: 'creativity', value: -0.4 },
        { dimension: 'curiosity', value: -0.3 },
      ],
    },
    {
      id: 'strategist',
      name: 'Strategist',
      description:
        'Emergent fictional trait shaped by repeated puzzle, switch, and planning successes, trading off risk-taking, improvisation, and curiosity.',
      color: '#4338ca',
      modifiers: [
        { dimension: 'planning', value: 0.6 },
        { dimension: 'resourceEfficiency', value: 0.4 },
        { dimension: 'learningRate', value: 0.2 },
        { dimension: 'riskTolerance', value: -0.5 },
        { dimension: 'creativity', value: -0.4 },
        { dimension: 'curiosity', value: -0.3 },
      ],
    },
    {
      id: 'collaborator',
      name: 'Collaborator',
      description:
        'Emergent fictional trait shaped by repeated cooperative exchanges and alliances, trading off rivalry, risk appetite, and solo persistence.',
      color: '#16a34a',
      modifiers: [
        { dimension: 'cooperation', value: 0.7 },
        { dimension: 'adaptability', value: 0.3 },
        { dimension: 'emotionalStability', value: 0.2 },
        { dimension: 'competitiveness', value: -0.6 },
        { dimension: 'riskTolerance', value: -0.3 },
        { dimension: 'persistence', value: -0.3 },
      ],
    },
    {
      id: 'lone-wolf',
      name: 'Lone Wolf',
      description:
        'Emergent fictional trait shaped by repeated solo and competitive episodes, trading off cooperation, steadiness, and adaptability.',
      color: '#dc2626',
      modifiers: [
        { dimension: 'competitiveness', value: 0.6 },
        { dimension: 'riskTolerance', value: 0.4 },
        { dimension: 'selfControl', value: 0.2 },
        { dimension: 'cooperation', value: -0.7 },
        { dimension: 'emotionalStability', value: -0.3 },
        { dimension: 'adaptability', value: -0.2 },
      ],
    },
    {
      id: 'cautious',
      name: 'Cautious',
      description:
        'Emergent fictional trait shaped by repeated setbacks and careful recovery rests, trading off risk appetite, creativity, and rivalry.',
      color: '#ca8a04',
      modifiers: [
        { dimension: 'selfControl', value: 0.5 },
        { dimension: 'resourceEfficiency', value: 0.4 },
        { dimension: 'planning', value: 0.3 },
        { dimension: 'riskTolerance', value: -0.7 },
        { dimension: 'creativity', value: -0.3 },
        { dimension: 'competitiveness', value: -0.2 },
      ],
    },
  ],
  rules: [
    {
      id: 'emerge-pathfinder',
      traitId: 'pathfinder',
      name: 'Pathfinder Emergence',
      description:
        'Activates after repeated successful exploration or route discovery episodes across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['discovery', 'actionOutcome'],
        outcomes: ['success'],
        anyTags: ['exploration', 'shortcut', 'route'],
        minReward: 0.1,
        minSalience: 0.2,
        minConfidence: 0.3,
        requireCounterpart: false,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 5,
      minDistinctTicks: 3,
      minSpanTicks: 60,
      minDistinctCounterparts: 0,
      activationThreshold: 2.5,
      deactivationThreshold: 1.2,
      decayPerTick: 0.004,
      evidenceWindowTicks: 480,
      cooldownTicks: 120,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-resilient',
      traitId: 'resilient',
      name: 'Resilient Emergence',
      description:
        'Activates after repeated recovery successes following setbacks across multiple ticks.',
      enabled: true,
      match: {
        kinds: ['actionOutcome', 'milestone', 'rest'],
        outcomes: ['success'],
        anyTags: ['recovery', 'setback-recovered', 'comeback'],
        minReward: 0,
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
      activationThreshold: 2.4,
      deactivationThreshold: 1.1,
      decayPerTick: 0.003,
      evidenceWindowTicks: 540,
      cooldownTicks: 150,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-strategist',
      traitId: 'strategist',
      name: 'Strategist Emergence',
      description:
        'Activates after repeated successful puzzle, switch, and planning interactions across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['interaction', 'milestone'],
        outcomes: ['success'],
        anyTags: ['planning', 'puzzle', 'switch'],
        minReward: 0.1,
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
      activationThreshold: 2.5,
      deactivationThreshold: 1.2,
      decayPerTick: 0.003,
      evidenceWindowTicks: 540,
      cooldownTicks: 150,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-collaborator',
      traitId: 'collaborator',
      name: 'Collaborator Emergence',
      description:
        'Activates after repeated cooperative social exchanges with identified counterparts across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['social'],
        outcomes: ['success', 'partial'],
        anyTags: ['cooperative', 'alliance', 'shared-info'],
        minReward: 0.05,
        minSalience: 0.2,
        minConfidence: 0.3,
        requireCounterpart: true,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 4,
      minDistinctTicks: 3,
      minSpanTicks: 80,
      minDistinctCounterparts: 1,
      activationThreshold: 2.2,
      deactivationThreshold: 1.0,
      decayPerTick: 0.004,
      evidenceWindowTicks: 480,
      cooldownTicks: 120,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-lone-wolf',
      traitId: 'lone-wolf',
      name: 'Lone Wolf Emergence',
      description:
        'Activates after repeated solo competitive or conflict episodes across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['actionOutcome', 'social'],
        outcomes: ['success', 'failure', 'partial'],
        anyTags: ['solo', 'competitive', 'rivalry', 'conflict'],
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
      decayPerTick: 0.004,
      evidenceWindowTicks: 480,
      cooldownTicks: 150,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
    {
      id: 'emerge-cautious',
      traitId: 'cautious',
      name: 'Cautious Emergence',
      description:
        'Activates after repeated setbacks or deliberate energy-conserving rests across distinct ticks.',
      enabled: true,
      match: {
        kinds: ['setback', 'rest'],
        outcomes: ['failure', 'success', 'neutral', 'partial'],
        anyTags: ['setback', 'caution', 'rest'],
        minSalience: 0.2,
        minConfidence: 0.3,
        requireCounterpart: false,
        evidenceWeight: 1.0,
        useSalienceConfidenceWeight: true,
      },
      minEpisodeCount: 5,
      minDistinctTicks: 3,
      minSpanTicks: 60,
      minDistinctCounterparts: 0,
      activationThreshold: 2.3,
      deactivationThreshold: 1.1,
      decayPerTick: 0.004,
      evidenceWindowTicks: 480,
      cooldownTicks: 120,
      stepDelta: 0.08,
      deactivationStepDelta: 0.08,
      maxIntensity: 0.32,
      maxActivationsPerRun: 3,
      maxDeactivationsPerRun: 3,
    },
  ],
})
