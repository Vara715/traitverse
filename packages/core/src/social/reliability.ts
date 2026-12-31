import type { AgentId } from '@traitverse/schema/index'
import type { DecayMode } from '../memory/beliefs/types'
import { byLexicalId } from '../perception/authoritative'
import { clamp } from '../physics/movement'
import { computeEffectiveCooperationPropensity, getRelationshipSnapshot, relationshipKey } from './relationships'
import type { RelationshipState } from './types'
import type { DimensionVector } from '../personality/types'

const EPSILON = 1e-9

export const RELIABILITY_DOMAINS = [
  'overall',
  'information',
  'commitment',
  'assistance',
  'negotiation',
] as const

export type ReliabilityDomain = (typeof RELIABILITY_DOMAINS)[number]

export type ReliabilityOutcome =
  | 'clueVerified'
  | 'clueContradicted'
  | 'commitmentFulfilled'
  | 'commitmentBroken'
  | 'commitmentExpired'
  | 'assistanceHonored'
  | 'assistanceDefaulted'
  | 'assistanceDeclined'
  | 'negotiationHonored'
  | 'negotiationReneged'
  | 'roleFulfilled'
  | 'roleFailed'

export interface ReliabilityConfig {
  readonly priorAlpha: number
  readonly priorBeta: number
  readonly decayMode: DecayMode
  readonly halfLifeTicks: number
  readonly linearDecayPerTick: number
  readonly maxStepWeight: number
  readonly maxEdges: number
  readonly maxHistoryPerEdge: number
}

export interface DomainReliabilityStats {
  positiveEvidence: number
  negativeEvidence: number
  score: number
  sampleCount: number
  confidence: number
}

export interface ReliabilityHistoryEntry {
  readonly tick: number
  readonly domain: ReliabilityDomain
  readonly outcome: ReliabilityOutcome
  readonly weight: number
  readonly evidenceId: string | null
  readonly scoreBefore: number
  readonly scoreAfter: number
  readonly clamped: boolean
}

export interface DirectionalReliabilityEdge {
  readonly from: AgentId
  readonly to: AgentId
  readonly domains: Record<ReliabilityDomain, DomainReliabilityStats>
  lastUpdateTick: number
  lastDecayTick: number
  history: ReliabilityHistoryEntry[]
}

export interface ReliabilityState {
  readonly config: ReliabilityConfig
  readonly edges: Map<string, DirectionalReliabilityEdge>
  lastDecayTick: number
}

export interface ReliabilityUpdateInput {
  readonly from: AgentId
  readonly to: AgentId
  readonly outcome: ReliabilityOutcome
  readonly tick: number
  readonly weight?: number | undefined
  readonly evidenceId?: string | null | undefined
  readonly domain?: Exclude<ReliabilityDomain, 'overall'> | undefined
}

export interface ReliabilityUpdateResult {
  readonly edge: DirectionalReliabilityEdge
  readonly domain: Exclude<ReliabilityDomain, 'overall'>
  readonly domainScoreBefore: number
  readonly domainScoreAfter: number
  readonly overallScoreBefore: number
  readonly overallScoreAfter: number
  readonly clamped: boolean
}

export interface ObservedReliabilitySummary {
  readonly score: number
  readonly confidence: number
  readonly sampleCount: number
  readonly positiveEvidence: number
  readonly negativeEvidence: number
}

export interface EffectiveClueReliability {
  readonly directReliability: number
  readonly directSampleCount: number
  readonly originReliability: number
  readonly originSampleCount: number
  readonly effectiveReliability: number
  readonly hopDecay: number
  readonly effectiveConfidence: number
}

export interface SerializedReliabilityState {
  readonly config: ReliabilityConfig
  readonly edges: DirectionalReliabilityEdge[]
  readonly lastDecayTick: number
}

export interface ExtendedRelationshipProfile {
  readonly from: AgentId
  readonly to: AgentId
  readonly trust: number
  readonly familiarity: number
  readonly respect: number
  readonly rivalry: number
  readonly reliability: number
  readonly reliabilityConfidence: number
  readonly reliabilitySamples: number
  readonly willingnessToCooperate: number
  readonly lastUpdateTick: number
  readonly interactionCount: number
  readonly positiveCount: number
  readonly negativeCount: number
  readonly keptCommitments: number
  readonly brokenCommitments: number
}

const OUTCOME_SPECS: Readonly<Record<ReliabilityOutcome, {
  readonly domain: Exclude<ReliabilityDomain, 'overall'>
  readonly polarity: 'positive' | 'negative'
  readonly baseWeight: number
}>> = Object.freeze({
  clueVerified: { domain: 'information', polarity: 'positive', baseWeight: 1.0 },
  clueContradicted: { domain: 'information', polarity: 'negative', baseWeight: 1.25 },
  commitmentFulfilled: { domain: 'commitment', polarity: 'positive', baseWeight: 1.2 },
  commitmentBroken: { domain: 'commitment', polarity: 'negative', baseWeight: 1.6 },
  commitmentExpired: { domain: 'commitment', polarity: 'negative', baseWeight: 0.45 },
  assistanceHonored: { domain: 'assistance', polarity: 'positive', baseWeight: 1.0 },
  assistanceDefaulted: { domain: 'assistance', polarity: 'negative', baseWeight: 1.3 },
  assistanceDeclined: { domain: 'assistance', polarity: 'negative', baseWeight: 0.2 },
  negotiationHonored: { domain: 'negotiation', polarity: 'positive', baseWeight: 0.8 },
  negotiationReneged: { domain: 'negotiation', polarity: 'negative', baseWeight: 1.4 },
  roleFulfilled: { domain: 'commitment', polarity: 'positive', baseWeight: 1.0 },
  roleFailed: { domain: 'commitment', polarity: 'negative', baseWeight: 1.2 },
})

const MAX_EVIDENCE_ID_LENGTH = 120

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be finite and > 0`)
  }
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer`)
  }
}

function assertNonNegativeInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`)
  }
}

export function defaultReliabilityConfig(overrides?: Partial<ReliabilityConfig>): ReliabilityConfig {
  const config: ReliabilityConfig = {
    priorAlpha: 1,
    priorBeta: 1,
    decayMode: 'exponential',
    halfLifeTicks: 720,
    linearDecayPerTick: 1 / 1440,
    maxStepWeight: 2,
    maxEdges: 90,
    maxHistoryPerEdge: 32,
    ...overrides,
  }
  validateReliabilityConfig(config)
  return config
}

export function validateReliabilityConfig(config: ReliabilityConfig): void {
  assertPositive(config.priorAlpha, 'reliability.priorAlpha')
  assertPositive(config.priorBeta, 'reliability.priorBeta')
  if (config.decayMode !== 'exponential' && config.decayMode !== 'linear') {
    throw new RangeError('reliability.decayMode must be exponential or linear')
  }
  assertPositive(config.halfLifeTicks, 'reliability.halfLifeTicks')
  if (!Number.isFinite(config.linearDecayPerTick) || config.linearDecayPerTick < 0 || config.linearDecayPerTick > 1) {
    throw new RangeError('reliability.linearDecayPerTick must be finite and within [0, 1]')
  }
  assertPositive(config.maxStepWeight, 'reliability.maxStepWeight')
  assertPositiveInt(config.maxEdges, 'reliability.maxEdges')
  assertNonNegativeInt(config.maxHistoryPerEdge, 'reliability.maxHistoryPerEdge')
}

function computeScore(pos: number, neg: number, config: ReliabilityConfig): number {
  const denom = config.priorAlpha + config.priorBeta + pos + neg
  if (denom <= 0) return 0.5
  return clamp((config.priorAlpha + pos) / denom, 0, 1)
}

function computeConfidence(pos: number, neg: number, config: ReliabilityConfig): number {
  const total = Math.max(0, pos) + Math.max(0, neg)
  const prior = config.priorAlpha + config.priorBeta
  return clamp(total / (total + prior), 0, 1)
}

function createEmptyStats(config: ReliabilityConfig): DomainReliabilityStats {
  return {
    positiveEvidence: 0,
    negativeEvidence: 0,
    score: computeScore(0, 0, config),
    sampleCount: 0,
    confidence: 0,
  }
}

function createEdge(from: AgentId, to: AgentId, tick: number, config: ReliabilityConfig): DirectionalReliabilityEdge {
  return {
    from,
    to,
    domains: {
      overall: createEmptyStats(config),
      information: createEmptyStats(config),
      commitment: createEmptyStats(config),
      assistance: createEmptyStats(config),
      negotiation: createEmptyStats(config),
    },
    lastUpdateTick: tick,
    lastDecayTick: tick,
    history: [],
  }
}

function cloneStats(stats: DomainReliabilityStats): DomainReliabilityStats {
  return { ...stats }
}

function cloneEdge(edge: DirectionalReliabilityEdge): DirectionalReliabilityEdge {
  return {
    from: edge.from,
    to: edge.to,
    domains: {
      overall: cloneStats(edge.domains.overall),
      information: cloneStats(edge.domains.information),
      commitment: cloneStats(edge.domains.commitment),
      assistance: cloneStats(edge.domains.assistance),
      negotiation: cloneStats(edge.domains.negotiation),
    },
    lastUpdateTick: edge.lastUpdateTick,
    lastDecayTick: edge.lastDecayTick,
    history: edge.history.map(entry => ({ ...entry })),
  }
}

export function createReliabilityState(overrides?: Partial<ReliabilityConfig>): ReliabilityState {
  return {
    config: defaultReliabilityConfig(overrides),
    edges: new Map(),
    lastDecayTick: 0,
  }
}

function decayEvidence(value: number, dt: number, config: ReliabilityConfig): number {
  if (value <= EPSILON || dt <= 0) return value <= EPSILON ? 0 : value
  const next = config.decayMode === 'linear'
    ? Math.max(0, value - config.linearDecayPerTick * dt)
    : value * Math.pow(0.5, dt / config.halfLifeTicks)
  return next <= EPSILON ? 0 : next
}

function decaySingleEdge(edge: DirectionalReliabilityEdge, config: ReliabilityConfig, tick: number): boolean {
  const dt = tick - edge.lastDecayTick
  if (dt <= 0) return false
  for (const domain of RELIABILITY_DOMAINS) {
    const stats = edge.domains[domain]
    stats.positiveEvidence = decayEvidence(stats.positiveEvidence, dt, config)
    stats.negativeEvidence = decayEvidence(stats.negativeEvidence, dt, config)
    stats.score = computeScore(stats.positiveEvidence, stats.negativeEvidence, config)
    stats.confidence = computeConfidence(stats.positiveEvidence, stats.negativeEvidence, config)
  }
  edge.lastDecayTick = tick
  return true
}

function isBaselineEdge(edge: DirectionalReliabilityEdge): boolean {
  const overall = edge.domains.overall
  return overall.positiveEvidence <= EPSILON && overall.negativeEvidence <= EPSILON && overall.sampleCount === 0
}

function pruneEdges(state: ReliabilityState): void {
  if (state.edges.size <= state.config.maxEdges) return
  const entries = [...state.edges.entries()].sort((a, b) => {
    const aBase = isBaselineEdge(a[1]) ? 0 : 1
    const bBase = isBaselineEdge(b[1]) ? 0 : 1
    return (
      aBase - bBase ||
      a[1].lastUpdateTick - b[1].lastUpdateTick ||
      a[1].domains.overall.sampleCount - b[1].domains.overall.sampleCount ||
      byLexicalId(a[0], b[0])
    )
  })
  const removeCount = state.edges.size - state.config.maxEdges
  for (let i = 0; i < removeCount; i++) {
    const entry = entries[i]
    if (entry) state.edges.delete(entry[0])
  }
}

export function decayReliability(state: ReliabilityState, tick: number): number {
  assertNonNegativeInt(tick, 'reliability.tick')
  if (state.edges.size === 0) {
    if (tick > state.lastDecayTick) state.lastDecayTick = tick
    return 0
  }
  let updated = 0
  for (const edge of state.edges.values()) {
    if (decaySingleEdge(edge, state.config, tick)) updated += 1
  }
  if (tick > state.lastDecayTick) state.lastDecayTick = tick
  return updated
}

export function getReliabilitySnapshot(
  state: ReliabilityState,
  from: AgentId,
  to: AgentId,
): DirectionalReliabilityEdge {
  if (from === to) throw new RangeError('Directional reliability requires distinct agents')
  const existing = state.edges.get(relationshipKey(from, to))
  if (existing) return cloneEdge(existing)
  return createEdge(from, to, state.lastDecayTick, state.config)
}

export function getObservedReliability(
  state: ReliabilityState,
  observerId: AgentId,
  sourceId: AgentId,
  domain: ReliabilityDomain = 'overall',
): ObservedReliabilitySummary {
  if (observerId === sourceId) {
    return { score: 1, confidence: 1, sampleCount: 0, positiveEvidence: 0, negativeEvidence: 0 }
  }
  const existing = state.edges.get(relationshipKey(observerId, sourceId))
  if (!existing) {
    return {
      score: computeScore(0, 0, state.config),
      confidence: 0,
      sampleCount: 0,
      positiveEvidence: 0,
      negativeEvidence: 0,
    }
  }
  const stats = existing.domains[domain]
  return {
    score: stats.score,
    confidence: stats.confidence,
    sampleCount: stats.sampleCount,
    positiveEvidence: stats.positiveEvidence,
    negativeEvidence: stats.negativeEvidence,
  }
}

/**
 * Record one directional reliability observation from `from` (observer) about
 * `to` (observed counterpart). Never mutates the reverse direction `to -> from`.
 */
export function recordReliabilityOutcome(
  state: ReliabilityState,
  input: ReliabilityUpdateInput,
): ReliabilityUpdateResult {
  if (input.from === input.to) {
    throw new RangeError('Directional reliability update requires distinct agents')
  }
  assertNonNegativeInt(input.tick, 'reliability.tick')
  const spec = OUTCOME_SPECS[input.outcome]
  if (!spec) {
    throw new RangeError(`Unknown reliability outcome: ${String(input.outcome)}`)
  }
  const targetDomain = input.domain ?? spec.domain
  const rawWeight = input.weight === undefined ? spec.baseWeight : spec.baseWeight * input.weight
  if (!Number.isFinite(rawWeight) || rawWeight < 0) {
    throw new RangeError('reliability weight must be finite and >= 0')
  }
  const clampedWeight = clamp(rawWeight, 0, state.config.maxStepWeight)
  const clamped = Math.abs(clampedWeight - rawWeight) > EPSILON

  const key = relationshipKey(input.from, input.to)
  let edge = state.edges.get(key)
  if (!edge) {
    edge = createEdge(input.from, input.to, input.tick, state.config)
    state.edges.set(key, edge)
  }
  decaySingleEdge(edge, state.config, input.tick)

  const domainStats = edge.domains[targetDomain]
  const overallStats = edge.domains.overall
  const domainScoreBefore = domainStats.score
  const overallScoreBefore = overallStats.score

  if (spec.polarity === 'positive') {
    domainStats.positiveEvidence += clampedWeight
    overallStats.positiveEvidence += clampedWeight
  } else {
    domainStats.negativeEvidence += clampedWeight
    overallStats.negativeEvidence += clampedWeight
  }
  domainStats.sampleCount += 1
  overallStats.sampleCount += 1
  domainStats.score = computeScore(domainStats.positiveEvidence, domainStats.negativeEvidence, state.config)
  domainStats.confidence = computeConfidence(domainStats.positiveEvidence, domainStats.negativeEvidence, state.config)
  overallStats.score = computeScore(overallStats.positiveEvidence, overallStats.negativeEvidence, state.config)
  overallStats.confidence = computeConfidence(overallStats.positiveEvidence, overallStats.negativeEvidence, state.config)

  edge.lastUpdateTick = input.tick
  edge.lastDecayTick = input.tick
  pruneEdges(state)
  if (input.tick > state.lastDecayTick) state.lastDecayTick = input.tick

  if (state.config.maxHistoryPerEdge > 0) {
    const evidenceId = input.evidenceId ? input.evidenceId.slice(0, MAX_EVIDENCE_ID_LENGTH) : null
    edge.history.push({
      tick: input.tick,
      domain: targetDomain,
      outcome: input.outcome,
      weight: clampedWeight,
      evidenceId,
      scoreBefore: domainScoreBefore,
      scoreAfter: domainStats.score,
      clamped,
    })
    if (edge.history.length > state.config.maxHistoryPerEdge) {
      edge.history.splice(0, edge.history.length - state.config.maxHistoryPerEdge)
    }
  }

  return {
    edge: cloneEdge(edge),
    domain: targetDomain,
    domainScoreBefore,
    domainScoreAfter: domainStats.score,
    overallScoreBefore,
    overallScoreAfter: overallStats.score,
    clamped,
  }
}

/**
 * Compute bounded effective reliability and scaled confidence for a received
 * clue, incorporating both the direct sender and original observer when relayed.
 */
export function computeEffectiveClueReliability(
  state: ReliabilityState,
  recipientId: AgentId,
  directFrom: AgentId,
  originAgentId: AgentId,
  hops: number,
  rawConfidence: number,
): EffectiveClueReliability {
  const safeHops = Number.isInteger(hops) && hops >= 0 ? hops : 0
  const safeRaw = Number.isFinite(rawConfidence) ? clamp(rawConfidence, 0, 1) : 0
  const direct = getObservedReliability(state, recipientId, directFrom, 'information')
  const origin = originAgentId !== directFrom
    ? getObservedReliability(state, recipientId, originAgentId, 'information')
    : direct
  // An unreliable intermediary or unreliable origin caps confidence cleanly.
  const effectiveReliability = originAgentId !== directFrom && originAgentId !== recipientId
    ? clamp(Math.min(direct.score, 0.5 * direct.score + 0.5 * origin.score), 0, 1)
    : clamp(direct.score, 0, 1)
  const hopDecay = Math.pow(0.85, safeHops)
  const effectiveConfidence = clamp(safeRaw * effectiveReliability * hopDecay, 0, 1)
  return {
    directReliability: direct.score,
    directSampleCount: direct.sampleCount,
    originReliability: origin.score,
    originSampleCount: origin.sampleCount,
    effectiveReliability,
    hopDecay,
    effectiveConfidence,
  }
}

export function serializeReliabilityState(state: ReliabilityState): SerializedReliabilityState {
  const edges = [...state.edges.values()]
    .sort((a, b) => byLexicalId(relationshipKey(a.from, a.to), relationshipKey(b.from, b.to)))
    .map(cloneEdge)
  return {
    config: { ...state.config },
    edges,
    lastDecayTick: state.lastDecayTick,
  }
}

export function restoreReliabilityState(data: SerializedReliabilityState): ReliabilityState {
  const config = defaultReliabilityConfig(data.config)
  const edges = new Map<string, DirectionalReliabilityEdge>()
  for (const edge of data.edges) {
    if (edge.from === edge.to) {
      throw new RangeError('Serialized reliability edge requires distinct agents')
    }
    const cloned = cloneEdge(edge)
    if (cloned.history.length > config.maxHistoryPerEdge) {
      cloned.history.splice(0, cloned.history.length - config.maxHistoryPerEdge)
    }
    for (const domain of RELIABILITY_DOMAINS) {
      const stats = cloned.domains[domain]
      stats.positiveEvidence = Math.max(0, Number.isFinite(stats.positiveEvidence) ? stats.positiveEvidence : 0)
      stats.negativeEvidence = Math.max(0, Number.isFinite(stats.negativeEvidence) ? stats.negativeEvidence : 0)
      stats.sampleCount = Math.max(0, Math.floor(Number.isFinite(stats.sampleCount) ? stats.sampleCount : 0))
      stats.score = computeScore(stats.positiveEvidence, stats.negativeEvidence, config)
      stats.confidence = computeConfidence(stats.positiveEvidence, stats.negativeEvidence, config)
    }
    edges.set(relationshipKey(cloned.from, cloned.to), cloned)
  }
  const lastDecayTick = Number.isFinite(data.lastDecayTick) && data.lastDecayTick >= 0
    ? Math.floor(data.lastDecayTick)
    : (() => { throw new RangeError('Serialized reliability lastDecayTick must be a finite non-negative number') })()
  const state: ReliabilityState = {
    config,
    edges,
    lastDecayTick,
  }
  pruneEdges(state)
  return state
}

/**
 * Return a detached directional relationship profile combining trust,
 * familiarity, respect, rivalry, observed reliability, and willingness to
 * cooperate. Never reads or mutates the reverse direction `to -> from`.
 */
export function getExtendedRelationshipProfile(
  relationships: RelationshipState,
  reliability: ReliabilityState,
  from: AgentId,
  to: AgentId,
  options?: {
    readonly dimensions?: DimensionVector | undefined
    readonly cooperationAllowed?: boolean | undefined
  },
): ExtendedRelationshipProfile {
  const rel = getRelationshipSnapshot(relationships, from, to)
  const observed = getObservedReliability(reliability, from, to, 'overall')
  const willingnessToCooperate = computeEffectiveCooperationPropensity(rel, {
    dimensions: options?.dimensions,
    cooperationAllowed: options?.cooperationAllowed,
    reliability: observed.score,
  })
  return {
    from: rel.from,
    to: rel.to,
    trust: rel.trust,
    familiarity: rel.familiarity,
    respect: rel.respect,
    rivalry: rel.rivalry,
    reliability: observed.score,
    reliabilityConfidence: observed.confidence,
    reliabilitySamples: observed.sampleCount,
    willingnessToCooperate,
    lastUpdateTick: Math.max(rel.lastUpdateTick, observed.sampleCount > 0 ? (reliability.edges.get(relationshipKey(from, to))?.lastUpdateTick ?? 0) : 0),
    interactionCount: rel.interactionCount,
    positiveCount: rel.positiveCount,
    negativeCount: rel.negativeCount,
    keptCommitments: rel.keptCommitments,
    brokenCommitments: rel.brokenCommitments,
  }
}
