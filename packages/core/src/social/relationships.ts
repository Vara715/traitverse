import type { AgentId } from '@traitverse/schema/index'
import type { DimensionVector } from '../personality/types'
import { clamp } from '../physics/movement'
import { byLexicalId } from '../perception/authoritative'
import type {
  DirectionalRelationship,
  RelationshipConfig,
  RelationshipDelta,
  RelationshipMetric,
  RelationshipOutcome,
  RelationshipState,
  RelationshipUpdateResult,
} from './types'

const EPSILON = 1e-9

export const RELATIONSHIP_METRICS: readonly RelationshipMetric[] = [
  'trust',
  'familiarity',
  'respect',
  'rivalry',
  'cooperationPropensity',
] as const

export function defaultRelationshipConfig(overrides?: Partial<RelationshipConfig>): RelationshipConfig {
  const config: RelationshipConfig = {
    decayMode: 'exponential',
    trustBaseline: 0.5,
    familiarityBaseline: 0,
    respectBaseline: 0.5,
    rivalryBaseline: 0,
    cooperationPropensityBaseline: 0.5,
    trustHalfLifeTicks: 600,
    familiarityHalfLifeTicks: 900,
    respectHalfLifeTicks: 750,
    rivalryHalfLifeTicks: 480,
    cooperationPropensityHalfLifeTicks: 600,
    trustLinearDecayPerTick: 1 / 1200,
    familiarityLinearDecayPerTick: 1 / 1800,
    respectLinearDecayPerTick: 1 / 1500,
    rivalryLinearDecayPerTick: 1 / 960,
    cooperationPropensityLinearDecayPerTick: 1 / 1200,
    maxStepDelta: 0.25,
    maxEdges: 90,
    maxHistoryPerEdge: 32,
    ...overrides,
  }
  validateRelationshipConfig(config)
  return config
}

function assertUnit(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be finite and within [0, 1]`)
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be finite and > 0`)
  }
}

export function validateRelationshipConfig(config: RelationshipConfig): void {
  assertUnit(config.trustBaseline, 'trustBaseline')
  assertUnit(config.familiarityBaseline, 'familiarityBaseline')
  assertUnit(config.respectBaseline, 'respectBaseline')
  assertUnit(config.rivalryBaseline, 'rivalryBaseline')
  assertUnit(config.cooperationPropensityBaseline, 'cooperationPropensityBaseline')
  assertPositive(config.trustHalfLifeTicks, 'trustHalfLifeTicks')
  assertPositive(config.familiarityHalfLifeTicks, 'familiarityHalfLifeTicks')
  assertPositive(config.respectHalfLifeTicks, 'respectHalfLifeTicks')
  assertPositive(config.rivalryHalfLifeTicks, 'rivalryHalfLifeTicks')
  assertPositive(config.cooperationPropensityHalfLifeTicks, 'cooperationPropensityHalfLifeTicks')
  assertUnit(config.trustLinearDecayPerTick, 'trustLinearDecayPerTick')
  assertUnit(config.familiarityLinearDecayPerTick, 'familiarityLinearDecayPerTick')
  assertUnit(config.respectLinearDecayPerTick, 'respectLinearDecayPerTick')
  assertUnit(config.rivalryLinearDecayPerTick, 'rivalryLinearDecayPerTick')
  assertUnit(config.cooperationPropensityLinearDecayPerTick, 'cooperationPropensityLinearDecayPerTick')
  assertUnit(config.maxStepDelta, 'maxStepDelta')
  if (!Number.isInteger(config.maxEdges) || config.maxEdges <= 0) {
    throw new RangeError('maxEdges must be a positive integer')
  }
  if (!Number.isInteger(config.maxHistoryPerEdge) || config.maxHistoryPerEdge < 0) {
    throw new RangeError('maxHistoryPerEdge must be a non-negative integer')
  }
}

export function createRelationshipState(overrides?: Partial<RelationshipConfig>): RelationshipState {
  return {
    config: defaultRelationshipConfig(overrides),
    edges: new Map(),
    lastDecayTick: 0,
  }
}

export function relationshipKey(from: AgentId, to: AgentId): string {
  return `${from}->${to}`
}

function baselineFor(config: RelationshipConfig, metric: RelationshipMetric): number {
  switch (metric) {
    case 'trust': return config.trustBaseline
    case 'familiarity': return config.familiarityBaseline
    case 'respect': return config.respectBaseline
    case 'rivalry': return config.rivalryBaseline
    case 'cooperationPropensity': return config.cooperationPropensityBaseline
  }
}

function decayValueTowardBaseline(
  current: number,
  baseline: number,
  deltaTicks: number,
  halfLifeTicks: number,
  linearRate: number,
  mode: RelationshipConfig['decayMode'],
): number {
  if (deltaTicks <= 0) return clamp(current, 0, 1)
  const diff = current - baseline
  if (Math.abs(diff) <= EPSILON) return baseline
  let next: number
  if (mode === 'linear') {
    const step = linearRate * deltaTicks
    next = Math.abs(diff) <= step ? baseline : current - Math.sign(diff) * step
  } else {
    next = baseline + diff * Math.pow(0.5, deltaTicks / halfLifeTicks)
  }
  if (Math.abs(next - baseline) <= EPSILON) return baseline
  return clamp(next, 0, 1)
}

function cloneRelationship(rel: DirectionalRelationship): DirectionalRelationship {
  return {
    ...rel,
    history: rel.history.map(entry => ({ ...entry, deltas: { ...entry.deltas } })),
  }
}

function isAtBaseline(rel: DirectionalRelationship, config: RelationshipConfig): boolean {
  return (
    Math.abs(rel.trust - config.trustBaseline) <= EPSILON &&
    Math.abs(rel.familiarity - config.familiarityBaseline) <= EPSILON &&
    Math.abs(rel.respect - config.respectBaseline) <= EPSILON &&
    Math.abs(rel.rivalry - config.rivalryBaseline) <= EPSILON &&
    Math.abs(rel.cooperationPropensity - config.cooperationPropensityBaseline) <= EPSILON
  )
}

function pruneEdges(state: RelationshipState, retainedKey?: string): void {
  if (state.edges.size <= state.config.maxEdges) return
  const entries = [...state.edges.entries()].filter(([key]) => key !== retainedKey).sort((a, b) => {
    const aBase = isAtBaseline(a[1], state.config) ? 0 : 1
    const bBase = isAtBaseline(b[1], state.config) ? 0 : 1
    return (
      aBase - bBase ||
      a[1].lastUpdateTick - b[1].lastUpdateTick ||
      a[1].interactionCount - b[1].interactionCount ||
      byLexicalId(a[0], b[0])
    )
  })
  const removeCount = state.edges.size - state.config.maxEdges
  for (let i = 0; i < removeCount; i++) {
    const item = entries[i]
    if (item) state.edges.delete(item[0])
  }
}

export function getOrCreateRelationship(
  state: RelationshipState,
  from: AgentId,
  to: AgentId,
  tick: number,
): DirectionalRelationship {
  if (from === to) throw new RangeError('Directional relationship requires distinct agents')
  const key = relationshipKey(from, to)
  let rel = state.edges.get(key)
  if (!rel) {
    rel = {
      from,
      to,
      trust: state.config.trustBaseline,
      familiarity: state.config.familiarityBaseline,
      respect: state.config.respectBaseline,
      rivalry: state.config.rivalryBaseline,
      cooperationPropensity: state.config.cooperationPropensityBaseline,
      lastUpdateTick: tick,
      lastDecayTick: tick,
      interactionCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      keptCommitments: 0,
      brokenCommitments: 0,
      history: [],
    }
    state.edges.set(key, rel)
    pruneEdges(state, key)
  }
  return rel
}

export function getRelationshipSnapshot(
  state: RelationshipState,
  from: AgentId,
  to: AgentId,
): DirectionalRelationship {
  if (from === to) throw new RangeError('Directional relationship requires distinct agents')
  const existing = state.edges.get(relationshipKey(from, to))
  if (existing) return cloneRelationship(existing)
  return {
    from,
    to,
    trust: state.config.trustBaseline,
    familiarity: state.config.familiarityBaseline,
    respect: state.config.respectBaseline,
    rivalry: state.config.rivalryBaseline,
    cooperationPropensity: state.config.cooperationPropensityBaseline,
    lastUpdateTick: 0,
    lastDecayTick: state.lastDecayTick,
    interactionCount: 0,
    positiveCount: 0,
    negativeCount: 0,
    keptCommitments: 0,
    brokenCommitments: 0,
    history: [],
  }
}

/**
 * Decay all directional relationships deterministically toward their configured
 * baselines. Exponential decay is exact across intermediate calls.
 */
export function decayRelationships(state: RelationshipState, tick: number): number {
  if (!Number.isInteger(tick) || tick < 0) {
    throw new RangeError('Decay tick must be a non-negative integer')
  }
  const { config } = state
  let updated = 0
  for (const rel of state.edges.values()) {
    const dt = tick - rel.lastDecayTick
    if (dt <= 0) continue
    rel.trust = decayValueTowardBaseline(
      rel.trust,
      config.trustBaseline,
      dt,
      config.trustHalfLifeTicks,
      config.trustLinearDecayPerTick,
      config.decayMode,
    )
    rel.familiarity = decayValueTowardBaseline(
      rel.familiarity,
      config.familiarityBaseline,
      dt,
      config.familiarityHalfLifeTicks,
      config.familiarityLinearDecayPerTick,
      config.decayMode,
    )
    rel.respect = decayValueTowardBaseline(
      rel.respect,
      config.respectBaseline,
      dt,
      config.respectHalfLifeTicks,
      config.respectLinearDecayPerTick,
      config.decayMode,
    )
    rel.rivalry = decayValueTowardBaseline(
      rel.rivalry,
      config.rivalryBaseline,
      dt,
      config.rivalryHalfLifeTicks,
      config.rivalryLinearDecayPerTick,
      config.decayMode,
    )
    rel.cooperationPropensity = decayValueTowardBaseline(
      rel.cooperationPropensity,
      config.cooperationPropensityBaseline,
      dt,
      config.cooperationPropensityHalfLifeTicks,
      config.cooperationPropensityLinearDecayPerTick,
      config.decayMode,
    )
    rel.lastDecayTick = tick
    updated += 1
  }
  if (tick > state.lastDecayTick) state.lastDecayTick = tick
  return updated
}

function decaySingleEdge(rel: DirectionalRelationship, config: RelationshipConfig, tick: number): void {
  const dt = tick - rel.lastDecayTick
  if (dt <= 0) return
  rel.trust = decayValueTowardBaseline(rel.trust, config.trustBaseline, dt, config.trustHalfLifeTicks, config.trustLinearDecayPerTick, config.decayMode)
  rel.familiarity = decayValueTowardBaseline(rel.familiarity, config.familiarityBaseline, dt, config.familiarityHalfLifeTicks, config.familiarityLinearDecayPerTick, config.decayMode)
  rel.respect = decayValueTowardBaseline(rel.respect, config.respectBaseline, dt, config.respectHalfLifeTicks, config.respectLinearDecayPerTick, config.decayMode)
  rel.rivalry = decayValueTowardBaseline(rel.rivalry, config.rivalryBaseline, dt, config.rivalryHalfLifeTicks, config.rivalryLinearDecayPerTick, config.decayMode)
  rel.cooperationPropensity = decayValueTowardBaseline(
    rel.cooperationPropensity,
    config.cooperationPropensityBaseline,
    dt,
    config.cooperationPropensityHalfLifeTicks,
    config.cooperationPropensityLinearDecayPerTick,
    config.decayMode,
  )
  rel.lastDecayTick = tick
}

/**
 * Apply a strictly bounded directional update from `from` toward `to`.
 * Does not mutate the reverse edge (`to -> from`).
 */
export function updateDirectionalRelationship(
  state: RelationshipState,
  from: AgentId,
  to: AgentId,
  deltas: RelationshipDelta,
  tick: number,
  reason: string,
  options?: {
    readonly countInteraction?: boolean | undefined
    readonly sentiment?: 'positive' | 'negative' | 'neutral' | undefined
    readonly keptCommitment?: boolean | undefined
    readonly brokenCommitment?: boolean | undefined
  },
): RelationshipUpdateResult {
  if (!Number.isInteger(tick) || tick < 0) {
    throw new RangeError('Relationship update tick must be a non-negative integer')
  }
  const rel = getOrCreateRelationship(state, from, to, tick)
  decaySingleEdge(rel, state.config, tick)

  const maxStep = state.config.maxStepDelta
  let clamped = false
  const appliedDeltas: Record<RelationshipMetric, number> = {
    trust: 0,
    familiarity: 0,
    respect: 0,
    rivalry: 0,
    cooperationPropensity: 0,
  }

  for (const metric of RELATIONSHIP_METRICS) {
    const raw = deltas[metric]
    if (raw === undefined) continue
    if (!Number.isFinite(raw)) {
      clamped = true
      continue
    }
    const step = clamp(raw, -maxStep, maxStep)
    if (Math.abs(step - raw) > EPSILON) clamped = true
    const before = rel[metric]
    const after = clamp(before + step, 0, 1)
    if (Math.abs((before + step) - after) > EPSILON) clamped = true
    rel[metric] = after
    appliedDeltas[metric] = after - before
  }

  rel.lastUpdateTick = tick
  rel.lastDecayTick = tick
  if (options?.countInteraction !== false) rel.interactionCount += 1
  if (options?.sentiment === 'positive') rel.positiveCount += 1
  else if (options?.sentiment === 'negative') rel.negativeCount += 1
  if (options?.keptCommitment) rel.keptCommitments += 1
  if (options?.brokenCommitment) rel.brokenCommitments += 1

  if (state.config.maxHistoryPerEdge > 0) {
    rel.history.push({
      tick,
      reason,
      deltas: { ...appliedDeltas },
      clamped,
    })
    if (rel.history.length > state.config.maxHistoryPerEdge) {
      rel.history.splice(0, rel.history.length - state.config.maxHistoryPerEdge)
    }
  }

  return {
    relationship: cloneRelationship(rel),
    appliedDeltas,
    clamped,
  }
}

export const OUTCOME_DELTAS: Readonly<Record<RelationshipOutcome, {
  readonly deltas: RelationshipDelta
  readonly sentiment: 'positive' | 'negative' | 'neutral'
  readonly keptCommitment?: boolean
  readonly brokenCommitment?: boolean
}>> = Object.freeze({
  encounter: {
    deltas: { familiarity: 0.03 },
    sentiment: 'neutral',
  },
  messageDelivered: {
    deltas: { familiarity: 0.04, cooperationPropensity: 0.01 },
    sentiment: 'neutral',
  },
  clueIntegrated: {
    deltas: { trust: 0.045, respect: 0.03, familiarity: 0.02, cooperationPropensity: 0.03, rivalry: -0.01 },
    sentiment: 'positive',
  },
  clueVerified: {
    deltas: { trust: 0.09, respect: 0.06, familiarity: 0.04, cooperationPropensity: 0.06, rivalry: -0.02 },
    sentiment: 'positive',
  },
  clueContradicted: {
    deltas: { trust: -0.14, respect: -0.05, familiarity: 0.02, cooperationPropensity: -0.1, rivalry: 0.05 },
    sentiment: 'negative',
  },
  requestAccepted: {
    deltas: { trust: 0.06, familiarity: 0.04, respect: 0.03, cooperationPropensity: 0.05, rivalry: -0.02 },
    sentiment: 'positive',
  },
  requestRefused: {
    deltas: { trust: -0.03, familiarity: 0.02, cooperationPropensity: -0.04, rivalry: 0.02 },
    sentiment: 'negative',
  },
  offerAccepted: {
    deltas: { trust: 0.05, familiarity: 0.04, respect: 0.03, cooperationPropensity: 0.05, rivalry: -0.02 },
    sentiment: 'positive',
  },
  offerRefused: {
    deltas: { respect: -0.01, familiarity: 0.01, cooperationPropensity: -0.03, rivalry: 0.02 },
    sentiment: 'negative',
  },
  allianceAccepted: {
    deltas: { trust: 0.08, familiarity: 0.06, respect: 0.05, cooperationPropensity: 0.08, rivalry: -0.05 },
    sentiment: 'positive',
  },
  allianceRefused: {
    deltas: { trust: -0.04, familiarity: 0.02, cooperationPropensity: -0.05, rivalry: 0.04 },
    sentiment: 'negative',
  },
  allianceDepartedClean: {
    deltas: { trust: -0.02, cooperationPropensity: -0.03 },
    sentiment: 'neutral',
  },
  allianceDepartedBreaking: {
    deltas: { trust: -0.16, respect: -0.1, cooperationPropensity: -0.14, rivalry: 0.09 },
    sentiment: 'negative',
    brokenCommitment: true,
  },
  commitmentFulfilled: {
    deltas: { trust: 0.14, familiarity: 0.08, respect: 0.1, cooperationPropensity: 0.12, rivalry: -0.06 },
    sentiment: 'positive',
    keptCommitment: true,
  },
  commitmentBroken: {
    deltas: { trust: -0.2, respect: -0.12, cooperationPropensity: -0.16, rivalry: 0.12 },
    sentiment: 'negative',
    brokenCommitment: true,
  },
  commitmentExpired: {
    deltas: { trust: -0.06, respect: -0.03, cooperationPropensity: -0.06, rivalry: 0.03 },
    sentiment: 'negative',
  },
  cooperationSuccess: {
    deltas: { trust: 0.1, familiarity: 0.05, respect: 0.08, cooperationPropensity: 0.09, rivalry: -0.04 },
    sentiment: 'positive',
  },
  competitiveWin: {
    deltas: { respect: 0.03, rivalry: 0.07, cooperationPropensity: -0.02 },
    sentiment: 'neutral',
  },
  competitiveLoss: {
    deltas: { respect: 0.06, rivalry: 0.1, cooperationPropensity: -0.04 },
    sentiment: 'neutral',
  },
})

export function applyRelationshipOutcome(
  state: RelationshipState,
  from: AgentId,
  to: AgentId,
  outcome: RelationshipOutcome,
  tick: number,
  scale = 1,
): RelationshipUpdateResult {
  const spec = OUTCOME_DELTAS[outcome]
  const safeScale = Number.isFinite(scale) ? clamp(scale, 0, 2) : 1
  const scaledDeltas: Record<string, number> = {}
  for (const metric of RELATIONSHIP_METRICS) {
    const base = spec.deltas[metric]
    if (base !== undefined) scaledDeltas[metric] = base * safeScale
  }
  return updateDirectionalRelationship(
    state,
    from,
    to,
    scaledDeltas,
    tick,
    outcome,
    {
      sentiment: spec.sentiment,
      ...(spec.keptCommitment !== undefined ? { keptCommitment: spec.keptCommitment } : {}),
      ...(spec.brokenCommitment !== undefined ? { brokenCommitment: spec.brokenCommitment } : {}),
    },
  )
}

/**
 * Compute an agent's bounded effective cooperation propensity toward `to`,
 * blending the stored directional edge metrics with optional personality
 * dimensions. Returns 0 when the scenario disallows cooperation.
 */
export function computeEffectiveCooperationPropensity(
  relationship: DirectionalRelationship,
  options?: {
    readonly dimensions?: DimensionVector | undefined
    readonly cooperationAllowed?: boolean | undefined
    readonly reliability?: number | undefined
  },
): number {
  if (options?.cooperationAllowed === false) return 0
  const relSignal =
    0.45 * relationship.cooperationPropensity +
    0.30 * relationship.trust +
    0.15 * relationship.respect +
    0.10 * relationship.familiarity -
    0.30 * relationship.rivalry
  const reliabilityShift =
    options?.reliability !== undefined && Number.isFinite(options.reliability)
      ? 0.25 * (clamp(options.reliability, 0, 1) - 0.5)
      : 0
  const normalizedRel = clamp(relSignal + 0.15 + reliabilityShift, 0, 1)
  const dims = options?.dimensions
  if (!dims) return normalizedRel
  // Personality dimensions live in [-1, 1]; map into a bounded shift in [-0.35, +0.35].
  const traitShift = clamp(
    0.22 * dims.cooperation -
      0.16 * dims.competitiveness +
      0.06 * dims.selfControl +
      0.04 * dims.emotionalStability -
      0.04 * dims.riskTolerance,
    -0.35,
    0.35,
  )
  return clamp(normalizedRel + traitShift, 0, 1)
}

export function resetRelationshipEdge(
  state: RelationshipState,
  from: AgentId,
  to: AgentId,
  tick: number,
): DirectionalRelationship {
  const rel = getOrCreateRelationship(state, from, to, tick)
  for (const metric of RELATIONSHIP_METRICS) {
    rel[metric] = baselineFor(state.config, metric)
  }
  rel.lastUpdateTick = tick
  rel.lastDecayTick = tick
  rel.interactionCount = 0
  rel.positiveCount = 0
  rel.negativeCount = 0
  rel.keptCommitments = 0
  rel.brokenCommitments = 0
  rel.history = []
  return cloneRelationship(rel)
}

export function serializeRelationshipState(state: RelationshipState): {
  readonly config: RelationshipConfig
  readonly edges: DirectionalRelationship[]
  readonly lastDecayTick: number
} {
  const edges = [...state.edges.values()]
    .sort((a, b) => byLexicalId(relationshipKey(a.from, a.to), relationshipKey(b.from, b.to)))
    .map(cloneRelationship)
  return {
    config: { ...state.config },
    edges,
    lastDecayTick: state.lastDecayTick,
  }
}

export function restoreRelationshipState(data: {
  readonly config: RelationshipConfig
  readonly edges: readonly DirectionalRelationship[]
  readonly lastDecayTick: number
}): RelationshipState {
  const config = defaultRelationshipConfig(data.config)
  const edges = new Map<string, DirectionalRelationship>()
  for (const edge of data.edges) {
    const restored = cloneRelationship(edge)
    if (restored.history.length > config.maxHistoryPerEdge) {
      restored.history.splice(0, restored.history.length - config.maxHistoryPerEdge)
    }
    edges.set(relationshipKey(edge.from, edge.to), restored)
  }
  const state = { config, edges, lastDecayTick: data.lastDecayTick }
  pruneEdges(state)
  return state
}
