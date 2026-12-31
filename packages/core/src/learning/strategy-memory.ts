/**
 * Bounded successful/unsuccessful strategy memory, cross-problem transfer, and
 * evidence-aware reconsideration after failures.
 *
 * All strategy scores, failure holds, and transfer weights are fictional,
 * deterministic game mechanics. Zero Node or browser globals; pure ES2022.
 */

export const STRATEGY_MEMORY_LIMITS = Object.freeze({
  hardMaxSuccessful: 256,
  hardMaxUnsuccessful: 256,
  hardMaxTotal: 512,
  hardMaxEvidencePerStrategy: 32,
  hardMaxFailureReasons: 16,
  hardMaxTagsPerSignature: 8,
  maxKeyLength: 160,
  maxReasonLength: 64,
  maxTick: 2_147_483_647,
})

export type StrategyActionFamily =
  | 'move'
  | 'explore'
  | 'collect'
  | 'puzzle'
  | 'switch'
  | 'rest'
  | 'social'
  | 'replan'
  | 'wait'
  | 'interact'

export type StrategyOutcome = 'success' | 'failure' | 'neutral' | 'partial'
export type StrategyOutcomeClass = 'successful' | 'unsuccessful' | 'mixed'
export type StrategyReconsiderationStatus = 'available' | 'backoff' | 'reconsiderReady'
export type StrategyInvalidationReason =
  | 'contextChanged'
  | 'newEvidence'
  | 'obstacleCleared'
  | 'stateChanged'
  | 'energyRecovered'
  | 'cooldownExpired'
  | 'failureStale'

export interface ProblemSignature {
  readonly actionFamily: StrategyActionFamily
  readonly domain: string
  readonly targetKind: string | null
  readonly energyBucket: 'low' | 'medium' | 'high' | null
  readonly crowded: boolean | null
  readonly blocked: boolean | null
  readonly mode: string | null
  readonly tags: readonly string[]
}

export interface StrategyReconsiderationState {
  readonly status: StrategyReconsiderationStatus
  readonly blockedUntilTick: number | null
  readonly attemptCountSinceFailure: number
  readonly lastInvalidationTick: number | null
  readonly lastInvalidationReason: StrategyInvalidationReason | null
  readonly lastFailureSignatureKey: string | null
  readonly persistentFailure: boolean
}

export interface StrategyFailureReasonEntry {
  readonly reason: string
  readonly count: number
  readonly lastTick: number
}

export interface StrategyRecord {
  readonly strategyKey: string
  readonly actionId: string
  readonly actionFamily: StrategyActionFamily
  readonly contextKey: string
  readonly subjectId: string | null
  readonly signature: ProblemSignature
  readonly outcomeClass: StrategyOutcomeClass
  readonly attempts: number
  readonly successCount: number
  readonly failureCount: number
  readonly partialCount: number
  readonly neutralCount: number
  readonly consecutiveFailures: number
  readonly consecutiveSuccesses: number
  readonly smoothedValue: number
  readonly meanReward: number
  readonly confidence: number
  readonly failureReasons: readonly StrategyFailureReasonEntry[]
  readonly evidenceEpisodeIds: readonly string[]
  readonly firstTick: number
  readonly lastTick: number
  readonly lastSuccessTick: number | null
  readonly lastFailureTick: number | null
  readonly reconsideration: StrategyReconsiderationState
}

export interface StrategyMemoryConfig {
  readonly maxSuccessfulStrategies: number
  readonly maxUnsuccessfulStrategies: number
  readonly maxTotalStrategies: number
  readonly maxEvidencePerStrategy: number
  readonly maxFailureReasons: number
  readonly smoothingAlpha: number
  readonly baseBackoffTicks: number
  readonly maxBackoffTicks: number
  readonly backoffFactor: number
  readonly persistentFailureThreshold: number
  readonly failureStaleTicks: number
  readonly transferMinSimilarity: number
  readonly transferDiscount: number
  readonly unsuccessfulTransferDiscount: number
  readonly decayHalfLifeTicks: number
  readonly successThreshold: number
  readonly failureThreshold: number
}

export interface StrategyMemoryState {
  readonly config: StrategyMemoryConfig
  readonly strategies: Map<string, StrategyRecord>
  evictedStrategies: number
  totalRecorded: number
  totalInvalidations: number
  lastUpdateTick: number
}

export interface StrategyOutcomeInput {
  readonly tick: number
  readonly actionId: string
  readonly contextKey: string
  readonly outcome: StrategyOutcome
  readonly reward: number
  readonly episodeId?: string | null | undefined
  readonly subjectId?: string | null | undefined
  readonly targetKind?: string | null | undefined
  readonly domain?: string | undefined
  readonly failureReason?: string | null | undefined
  readonly tags?: readonly string[] | undefined
  readonly energyBucket?: 'low' | 'medium' | 'high' | null | undefined
  readonly crowded?: boolean | null | undefined
  readonly blocked?: boolean | null | undefined
  readonly mode?: string | null | undefined
}

export interface StrategyOutcomeResult {
  readonly record: StrategyRecord
  readonly evictedKeys: readonly string[]
  readonly reconsiderationStatus: StrategyReconsiderationStatus
}

export interface StrategyTransferCandidate {
  readonly sourceStrategyKey: string
  readonly sourceActionId: string
  readonly sourceActionFamily: StrategyActionFamily
  readonly sourceContextKey: string
  readonly outcomeClass: StrategyOutcomeClass
  readonly similarity: number
  readonly smoothedValue: number
  readonly confidence: number
  readonly transferScore: number
  readonly attempts: number
  readonly sharedFeatures: readonly string[]
  readonly failureReasons: readonly string[]
  readonly evidenceEpisodeIds: readonly string[]
  readonly reconsiderationStatus: StrategyReconsiderationStatus
}

export interface StrategyTransferSuggestions {
  readonly recommended: readonly StrategyTransferCandidate[]
  readonly avoid: readonly StrategyTransferCandidate[]
}

export interface StrategyReconsiderationDecision {
  readonly strategyKey: string
  readonly status: StrategyReconsiderationStatus
  readonly allowRetry: boolean
  readonly remainingBackoffTicks: number
  readonly reason: StrategyInvalidationReason | 'noActiveHold' | 'backoffActive'
  readonly consecutiveFailures: number
  readonly persistentFailure: boolean
  readonly knownFailureReasons: readonly string[]
}

export interface StrategyInvalidationInput {
  readonly observedTick?: number | undefined
  readonly tick: number
  readonly reason: StrategyInvalidationReason
  readonly actionId?: string | undefined
  readonly actionFamily?: StrategyActionFamily | undefined
  readonly subjectId?: string | undefined
  readonly targetKind?: string | undefined
  readonly contextKey?: string | undefined
  readonly tags?: readonly string[] | undefined
}

export interface StrategyMemorySnapshot {
  readonly kind: 'strategyMemorySnapshot'
  readonly tick: number
  readonly totalStrategies: number
  readonly successfulCount: number
  readonly unsuccessfulCount: number
  readonly mixedCount: number
  readonly backoffCount: number
  readonly evictedStrategies: number
  readonly totalRecorded: number
  readonly totalInvalidations: number
  readonly maxSuccessfulStrategies: number
  readonly maxUnsuccessfulStrategies: number
  readonly maxTotalStrategies: number
  readonly successful: readonly StrategyRecord[]
  readonly unsuccessful: readonly StrategyRecord[]
  readonly mixed: readonly StrategyRecord[]
}

export interface SerializedStrategyMemory {
  readonly kind: 'strategyMemory'
  readonly version: 1
  readonly config: StrategyMemoryConfig
  readonly strategies: readonly StrategyRecord[]
  readonly evictedStrategies: number
  readonly totalRecorded: number
  readonly totalInvalidations: number
  readonly lastUpdateTick: number
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_FAMILIES = new Set<string>([
  'move', 'explore', 'collect', 'puzzle', 'switch', 'rest', 'social', 'replan', 'wait', 'interact',
])
const VALID_OUTCOME_CLASSES = new Set<string>(['successful', 'unsuccessful', 'mixed'])
const VALID_RECONSIDER_STATUS = new Set<string>(['available', 'backoff', 'reconsiderReady'])
const VALID_INVALIDATION_REASONS = new Set<string>([
  'contextChanged',
  'newEvidence',
  'obstacleCleared',
  'stateChanged',
  'energyRecovered',
  'cooldownExpired',
  'failureStale',
])
const VALID_ENERGY = new Set<string>(['low', 'medium', 'high'])
const TRANSIENT_FAILURE_REASONS = new Set<string>([
  'stuck',
  'crowded',
  'cooldown',
  'reserved',
  'temporary-block',
  'blocked',
  'congestion',
  'busy',
])
const KEY_SEP = '::'

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function readStrictNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`)
  }
  return normalizeZero(value)
}

function clamp(value: number, min: number, max: number): number {
  const safe = readStrictNumber(value, 'strategyMemory.value')
  if (safe < min) return normalizeZero(min)
  if (safe > max) return normalizeZero(max)
  return safe
}

function assertInt(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer within [${min}, ${max}], received ${String(value)}`)
  }
  return normalizeZero(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return false
  }
  return true
}

function sanitizeToken(value: string, maxLen: number): string {
  return value.trim().toLowerCase().slice(0, maxLen)
}

function isSafeString(value: unknown, minLen: number, maxLen: number): value is string {
  return typeof value === 'string' && value.length >= minLen && value.length <= maxLen
}

export function inferStrategyActionFamily(actionId: string): StrategyActionFamily {
  const id = actionId.trim().toLowerCase()
  if (id === 'walk' || id === 'navigate' || id.startsWith('move') || id.startsWith('pass_') || id.startsWith('cross_')) {
    return 'move'
  }
  if (id === 'explore' || id.startsWith('explore') || id.startsWith('scout')) return 'explore'
  if (id === 'collect' || id.startsWith('collect') || id.startsWith('pickup') || id.startsWith('take')) {
    return 'collect'
  }
  if (id.includes('puzzle') || id.startsWith('solve') || id.startsWith('timed-passage')) return 'puzzle'
  if (id.includes('switch') || id.startsWith('toggle') || id.startsWith('press')) return 'switch'
  if (id === 'rest' || id.startsWith('rest') || id.startsWith('recover')) return 'rest'
  if (id.startsWith('social') || id.includes('alliance') || id.includes('clue') || id.startsWith('team-switch')) {
    return 'social'
  }
  if (id === 'replan' || id.startsWith('replan')) return 'replan'
  if (id === 'wait' || id.startsWith('wait')) return 'wait'
  return 'interact'
}

function parseContextTokens(contextKey: string): {
  targetKind: string | null
  energyBucket: 'low' | 'medium' | 'high' | null
  crowded: boolean | null
  blocked: boolean | null
  mode: string | null
} {
  let targetKind: string | null = null
  let energyBucket: 'low' | 'medium' | 'high' | null = null
  let crowded: boolean | null = null
  let blocked: boolean | null = null
  let mode: string | null = null

  const parts = contextKey.split('|')
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i]
    if (!raw) continue
    const part = raw.trim().toLowerCase()
    const colon = part.indexOf(':')
    if (colon > 0) {
      const k = part.slice(0, colon)
      const v = part.slice(colon + 1)
      if (k === 'target' && v && v !== 'none') targetKind = v.slice(0, 32)
      else if (k === 'energy' && VALID_ENERGY.has(v)) energyBucket = v as 'low' | 'medium' | 'high'
      else if (k === 'crowded' && (v === '0' || v === '1')) crowded = v === '1'
      else if ((k === 'stuck' || k === 'blocked') && (v === '0' || v === '1')) blocked = v === '1'
      else if (k === 'mode' && v) mode = v.slice(0, 32)
      continue
    }
    // Check explicit condition keywords before positional targetKind so
    // contexts like `walk|clear` and `walk|blocked` classify cleanly.
    if (part === 'blocked' || part === 'stuck') {
      blocked = true
    } else if (part === 'clear' || part === 'unblocked') {
      blocked = false
    } else if (part === 'crowded') {
      crowded = true
    } else if (i === 1 && part && part !== 'none' && !VALID_ENERGY.has(part)) {
      // Support adaptation.ts positional format: actionId|targetKind|energyBucket
      targetKind = part.slice(0, 32)
    } else if ((i === 1 || i === 2) && VALID_ENERGY.has(part)) {
      energyBucket = part as 'low' | 'medium' | 'high'
    }
  }
  return { targetKind, energyBucket, crowded, blocked, mode }
}

export function extractProblemSignature(input: {
  readonly actionId: string
  readonly contextKey: string
  readonly targetKind?: string | null | undefined
  readonly domain?: string | undefined
  readonly energyBucket?: 'low' | 'medium' | 'high' | null | undefined
  readonly crowded?: boolean | null | undefined
  readonly blocked?: boolean | null | undefined
  readonly mode?: string | null | undefined
  readonly tags?: readonly string[] | undefined
}): ProblemSignature {
  const parsed = parseContextTokens(input.contextKey)
  const actionFamily = inferStrategyActionFamily(input.actionId)
  const targetKind = input.targetKind !== undefined
    ? (input.targetKind ? sanitizeToken(input.targetKind, 32) : null)
    : parsed.targetKind
  const domain = input.domain
    ? sanitizeToken(input.domain, 32)
    : targetKind ?? actionFamily
  const energyBucket = input.energyBucket !== undefined ? input.energyBucket : parsed.energyBucket
  const crowded = input.crowded !== undefined ? input.crowded : parsed.crowded
  const blocked = input.blocked !== undefined ? input.blocked : parsed.blocked
  const mode = input.mode !== undefined
    ? (input.mode ? sanitizeToken(input.mode, 32) : null)
    : parsed.mode
  const tagSet = new Set<string>()
  if (input.tags) {
    for (const raw of input.tags) {
      const cleaned = sanitizeToken(raw, 32)
      if (!cleaned) continue
      tagSet.add(cleaned)
      if (tagSet.size >= STRATEGY_MEMORY_LIMITS.hardMaxTagsPerSignature) break
    }
  }
  return Object.freeze({
    actionFamily,
    domain,
    targetKind,
    energyBucket,
    crowded,
    blocked,
    mode,
    tags: Object.freeze([...tagSet].sort(byLexical)),
  })
}

export function signatureKey(signature: ProblemSignature): string {
  return [
    `f=${signature.actionFamily}`,
    `d=${signature.domain}`,
    `t=${signature.targetKind ?? 'none'}`,
    `e=${signature.energyBucket ?? 'any'}`,
    `c=${signature.crowded === null ? 'any' : signature.crowded ? '1' : '0'}`,
    `b=${signature.blocked === null ? 'any' : signature.blocked ? '1' : '0'}`,
    `m=${signature.mode ?? 'any'}`,
  ].join('|')
}

export function compareProblemSignatures(
  a: ProblemSignature,
  b: ProblemSignature,
): { readonly similarity: number; readonly sharedFeatures: readonly string[] } {
  // Opposite blockage states represent fundamentally opposing problem conditions
  // (e.g. `clear` vs `blocked`) and must not bleed strategies across each other.
  if (a.blocked !== null && b.blocked !== null && a.blocked !== b.blocked) {
    return Object.freeze({ similarity: 0, sharedFeatures: Object.freeze([]) })
  }
  let matched = 0
  let total = 0
  const sharedFeatures: string[] = []

  const checkField = (label: string, weight: number, av: unknown, bv: unknown, allowNullMatch = false) => {
    if (av === null && bv === null && !allowNullMatch) return
    total += weight
    if (av !== null && bv !== null && av === bv) {
      matched += weight
      sharedFeatures.push(`${label}:${String(av)}`)
    }
  }

  checkField('family', 3.0, a.actionFamily, b.actionFamily)
  checkField('domain', 2.5, a.domain, b.domain)
  checkField('target', 2.0, a.targetKind, b.targetKind)
  checkField('energy', 1.0, a.energyBucket, b.energyBucket)
  checkField('crowded', 0.8, a.crowded, b.crowded)
  checkField('blocked', 1.2, a.blocked, b.blocked)
  checkField('mode', 1.0, a.mode, b.mode)

  if (a.tags.length > 0 || b.tags.length > 0) {
    const setA = new Set(a.tags)
    const setB = new Set(b.tags)
    const union = new Set([...setA, ...setB])
    let intersection = 0
    for (const tag of setA) {
      if (setB.has(tag)) {
        intersection += 1
        sharedFeatures.push(`tag:${tag}`)
      }
    }
    if (union.size > 0) {
      total += 2.0
      matched += 2.0 * (intersection / union.size)
    }
  }

  if (total <= 0) return Object.freeze({ similarity: 0, sharedFeatures: Object.freeze([]) })
  return Object.freeze({
    similarity: clamp(matched / total, 0, 1),
    sharedFeatures: Object.freeze(sharedFeatures.sort(byLexical)),
  })
}

export function defaultStrategyMemoryConfig(
  overrides?: Partial<StrategyMemoryConfig>,
): StrategyMemoryConfig {
  const maxSuccessfulStrategies = assertInt(
    overrides?.maxSuccessfulStrategies ?? 48,
    1,
    STRATEGY_MEMORY_LIMITS.hardMaxSuccessful,
    'strategyMemory.maxSuccessfulStrategies',
  )
  const maxUnsuccessfulStrategies = assertInt(
    overrides?.maxUnsuccessfulStrategies ?? 48,
    1,
    STRATEGY_MEMORY_LIMITS.hardMaxUnsuccessful,
    'strategyMemory.maxUnsuccessfulStrategies',
  )
  const maxTotalStrategies = assertInt(
    overrides?.maxTotalStrategies ?? Math.min(96, maxSuccessfulStrategies + maxUnsuccessfulStrategies),
    1,
    STRATEGY_MEMORY_LIMITS.hardMaxTotal,
    'strategyMemory.maxTotalStrategies',
  )
  const maxEvidencePerStrategy = assertInt(
    overrides?.maxEvidencePerStrategy ?? 12,
    1,
    STRATEGY_MEMORY_LIMITS.hardMaxEvidencePerStrategy,
    'strategyMemory.maxEvidencePerStrategy',
  )
  const maxFailureReasons = assertInt(
    overrides?.maxFailureReasons ?? 6,
    1,
    STRATEGY_MEMORY_LIMITS.hardMaxFailureReasons,
    'strategyMemory.maxFailureReasons',
  )
  const smoothingAlpha = readStrictNumber(overrides?.smoothingAlpha ?? 0.3, 'strategyMemory.smoothingAlpha')
  if (smoothingAlpha <= 0 || smoothingAlpha > 1) {
    throw new RangeError('strategyMemory.smoothingAlpha must be within (0, 1]')
  }
  const baseBackoffTicks = assertInt(
    overrides?.baseBackoffTicks ?? 24,
    0,
    STRATEGY_MEMORY_LIMITS.maxTick,
    'strategyMemory.baseBackoffTicks',
  )
  const maxBackoffTicks = assertInt(
    overrides?.maxBackoffTicks ?? 360,
    baseBackoffTicks,
    STRATEGY_MEMORY_LIMITS.maxTick,
    'strategyMemory.maxBackoffTicks',
  )
  const backoffFactor = readStrictNumber(overrides?.backoffFactor ?? 2, 'strategyMemory.backoffFactor')
  if (backoffFactor < 1 || backoffFactor > 8) {
    throw new RangeError('strategyMemory.backoffFactor must be within [1, 8]')
  }
  const persistentFailureThreshold = assertInt(
    overrides?.persistentFailureThreshold ?? 3,
    1,
    100,
    'strategyMemory.persistentFailureThreshold',
  )
  const failureStaleTicks = assertInt(
    overrides?.failureStaleTicks ?? 360,
    1,
    STRATEGY_MEMORY_LIMITS.maxTick,
    'strategyMemory.failureStaleTicks',
  )
  const transferMinSimilarity = clamp(
    overrides?.transferMinSimilarity ?? 0.35,
    0,
    1,
  )
  const transferDiscount = clamp(overrides?.transferDiscount ?? 0.6, 0, 1)
  const unsuccessfulTransferDiscount = clamp(overrides?.unsuccessfulTransferDiscount ?? 0.5, 0, 1)
  const decayHalfLifeTicks = readStrictNumber(
    overrides?.decayHalfLifeTicks ?? 900,
    'strategyMemory.decayHalfLifeTicks',
  )
  if (decayHalfLifeTicks <= 0) {
    throw new RangeError('strategyMemory.decayHalfLifeTicks must be > 0')
  }
  const successThreshold = clamp(overrides?.successThreshold ?? 0.15, -1, 1)
  const failureThreshold = clamp(overrides?.failureThreshold ?? -0.1, -1, 1)
  if (failureThreshold >= successThreshold) {
    throw new RangeError('strategyMemory.failureThreshold must be < successThreshold')
  }
  return Object.freeze({
    maxSuccessfulStrategies,
    maxUnsuccessfulStrategies,
    maxTotalStrategies,
    maxEvidencePerStrategy,
    maxFailureReasons,
    smoothingAlpha,
    baseBackoffTicks,
    maxBackoffTicks,
    backoffFactor,
    persistentFailureThreshold,
    failureStaleTicks,
    transferMinSimilarity,
    transferDiscount,
    unsuccessfulTransferDiscount,
    decayHalfLifeTicks,
    successThreshold,
    failureThreshold,
  })
}

export function createStrategyMemoryState(
  overrides?: Partial<StrategyMemoryConfig>,
): StrategyMemoryState {
  return {
    config: defaultStrategyMemoryConfig(overrides),
    strategies: new Map(),
    evictedStrategies: 0,
    totalRecorded: 0,
    totalInvalidations: 0,
    lastUpdateTick: 0,
  }
}

function classifyOutcome(
  smoothedValue: number,
  successCount: number,
  failureCount: number,
  config: StrategyMemoryConfig,
): StrategyOutcomeClass {
  if (smoothedValue >= config.successThreshold && successCount >= failureCount) return 'successful'
  if (smoothedValue <= config.failureThreshold || (failureCount > 0 && successCount === 0)) return 'unsuccessful'
  return 'mixed'
}

function decayedConfidence(record: StrategyRecord, currentTick: number, halfLifeTicks: number): number {
  const dt = Math.max(0, currentTick - record.lastTick)
  if (dt <= 0) return record.confidence
  return clamp(record.confidence * Math.pow(0.5, dt / halfLifeTicks), 0, 1)
}

function evictionScore(record: StrategyRecord, currentTick: number, halfLifeTicks: number): number {
  const conf = decayedConfidence(record, currentTick, halfLifeTicks)
  return conf * (1 + Math.log(1 + record.attempts))
}

function selectVictimKey(
  candidates: readonly StrategyRecord[],
  currentTick: number,
  halfLifeTicks: number,
): string | null {
  if (candidates.length === 0) return null
  let worst = candidates[0]!
  let worstScore = evictionScore(worst, currentTick, halfLifeTicks)
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i]!
    const score = evictionScore(candidate, currentTick, halfLifeTicks)
    if (
      score < worstScore ||
      (score === worstScore && candidate.lastTick < worst.lastTick) ||
      (score === worstScore && candidate.lastTick === worst.lastTick && byLexical(candidate.strategyKey, worst.strategyKey) < 0)
    ) {
      worst = candidate
      worstScore = score
    }
  }
  return worst.strategyKey
}

function enforceStrategyBounds(state: StrategyMemoryState, currentTick: number): string[] {
  const { config, strategies } = state
  const evicted: string[] = []

  const evictFromFilter = (
    limit: number,
    predicate: (entry: StrategyRecord) => boolean,
  ) => {
    for (;;) {
      const matching: StrategyRecord[] = []
      for (const entry of strategies.values()) {
        if (predicate(entry)) matching.push(entry)
      }
      if (matching.length <= limit) break
      const victim = selectVictimKey(matching, currentTick, config.decayHalfLifeTicks)
      if (!victim) break
      strategies.delete(victim)
      state.evictedStrategies += 1
      evicted.push(victim)
    }
  }

  evictFromFilter(config.maxSuccessfulStrategies, (entry) => entry.outcomeClass === 'successful')
  evictFromFilter(config.maxUnsuccessfulStrategies, (entry) => entry.outcomeClass === 'unsuccessful')
  evictFromFilter(config.maxTotalStrategies, () => true)
  return evicted
}

function mergeFailureReasons(
  existing: readonly StrategyFailureReasonEntry[],
  reason: string | null | undefined,
  tick: number,
  maxReasons: number,
): readonly StrategyFailureReasonEntry[] {
  if (!reason) return existing
  const normalized = sanitizeToken(reason, STRATEGY_MEMORY_LIMITS.maxReasonLength)
  if (!normalized) return existing
  const list = existing.map((item) => ({ ...item }))
  const found = list.find((item) => item.reason === normalized)
  if (found) {
    found.count += 1
    found.lastTick = Math.max(found.lastTick, tick)
  } else {
    list.push({ reason: normalized, count: 1, lastTick: tick })
  }
  list.sort((a, b) => b.count - a.count || b.lastTick - a.lastTick || byLexical(a.reason, b.reason))
  return Object.freeze(list.slice(0, maxReasons).map((item) => Object.freeze(item)))
}

function mergeEvidenceIds(
  existing: readonly string[],
  episodeId: string | null | undefined,
  maxEvidence: number,
): readonly string[] {
  if (!episodeId) return existing
  const cleaned = episodeId.trim()
  if (!cleaned || cleaned.length > 128) return existing
  const next = existing.filter((id) => id !== cleaned)
  next.push(cleaned)
  if (next.length > maxEvidence) next.splice(0, next.length - maxEvidence)
  return Object.freeze(next)
}

function computeBackoffTicks(
  failureReason: string | null | undefined,
  consecutiveFailures: number,
  config: StrategyMemoryConfig,
): { ticks: number; persistent: boolean } {
  const normalized = failureReason ? sanitizeToken(failureReason, 64) : ''
  const isTransient = normalized.length > 0 && TRANSIENT_FAILURE_REASONS.has(normalized)
  const persistent = consecutiveFailures >= config.persistentFailureThreshold && !isTransient
  const base = isTransient ? Math.max(1, Math.round(config.baseBackoffTicks * 0.5)) : config.baseBackoffTicks
  const exp = Math.min(8, Math.max(0, consecutiveFailures - 1))
  const scaled = Math.round(base * Math.pow(config.backoffFactor, exp))
  const ticks = Math.min(config.maxBackoffTicks, scaled)
  return { ticks, persistent }
}

function cloneSignature(sig: ProblemSignature): ProblemSignature {
  return Object.freeze({ ...sig, tags: Object.freeze([...sig.tags]) })
}

function cloneRecord(record: StrategyRecord): StrategyRecord {
  return Object.freeze({
    ...record,
    signature: cloneSignature(record.signature),
    failureReasons: Object.freeze(record.failureReasons.map((r) => Object.freeze({ ...r }))),
    evidenceEpisodeIds: Object.freeze([...record.evidenceEpisodeIds]),
    reconsideration: Object.freeze({ ...record.reconsideration }),
  })
}

export function buildStrategyKey(actionId: string, contextKey: string): string {
  return `${actionId.trim()}${KEY_SEP}${contextKey.trim() || 'default'}`
}

export function recordStrategyOutcome(
  state: StrategyMemoryState,
  input: StrategyOutcomeInput,
): StrategyOutcomeResult {
  const { config } = state
  const tick = assertInt(input.tick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategy.tick')
  if (!isSafeString(input.actionId, 1, 64)) {
    throw new RangeError('strategy.actionId must be 1..64 characters')
  }
  const contextKey = (input.contextKey.trim() || 'default').slice(0, 96)
  const strategyKey = buildStrategyKey(input.actionId, contextKey)
  const reward = clamp(input.reward, -1, 1)
  const signature = extractProblemSignature({
    actionId: input.actionId,
    contextKey,
    targetKind: input.targetKind,
    domain: input.domain,
    energyBucket: input.energyBucket,
    crowded: input.crowded,
    blocked: input.blocked,
    mode: input.mode,
    tags: input.tags,
  })
  const sigKey = signatureKey(signature)

  const existing = state.strategies.get(strategyKey)
  const attempts = (existing?.attempts ?? 0) + 1
  const successCount = (existing?.successCount ?? 0) + (input.outcome === 'success' ? 1 : 0)
  const failureCount = (existing?.failureCount ?? 0) + (input.outcome === 'failure' ? 1 : 0)
  const partialCount = (existing?.partialCount ?? 0) + (input.outcome === 'partial' ? 1 : 0)
  const neutralCount = (existing?.neutralCount ?? 0) + (input.outcome === 'neutral' ? 1 : 0)
  const consecutiveFailures = input.outcome === 'failure' ? (existing?.consecutiveFailures ?? 0) + 1 : 0
  const consecutiveSuccesses = input.outcome === 'success' ? (existing?.consecutiveSuccesses ?? 0) + 1 : 0

  const prevValue = existing?.smoothedValue ?? 0
  const smoothedValue = clamp(prevValue + config.smoothingAlpha * (reward - prevValue), -1, 1)
  const prevMean = existing?.meanReward ?? 0
  const meanReward = clamp(prevMean + (reward - prevMean) / attempts, -1, 1)
  const confidence = clamp(attempts / (attempts + 2), 0, 1)
  const outcomeClass = classifyOutcome(smoothedValue, successCount, failureCount, config)

  const failureReasons = input.outcome === 'failure'
    ? mergeFailureReasons(existing?.failureReasons ?? Object.freeze([]), input.failureReason ?? 'failure', tick, config.maxFailureReasons)
    : existing?.failureReasons ?? Object.freeze([])
  const evidenceEpisodeIds = mergeEvidenceIds(
    existing?.evidenceEpisodeIds ?? Object.freeze([]),
    input.episodeId,
    config.maxEvidencePerStrategy,
  )

  let reconsideration: StrategyReconsiderationState
  if (input.outcome === 'failure') {
    const backoff = computeBackoffTicks(input.failureReason, consecutiveFailures, config)
    reconsideration = Object.freeze({
      status: backoff.ticks > 0 ? 'backoff' : 'reconsiderReady',
      blockedUntilTick: Math.min(STRATEGY_MEMORY_LIMITS.maxTick, tick + backoff.ticks),
      attemptCountSinceFailure: 0,
      lastInvalidationTick: existing?.reconsideration.lastInvalidationTick ?? null,
      lastInvalidationReason: existing?.reconsideration.lastInvalidationReason ?? null,
      lastFailureSignatureKey: sigKey,
      persistentFailure: backoff.persistent,
    })
  } else if (input.outcome === 'success') {
    reconsideration = Object.freeze({
      status: 'available',
      blockedUntilTick: null,
      attemptCountSinceFailure: 0,
      lastInvalidationTick: existing?.reconsideration.lastInvalidationTick ?? null,
      lastInvalidationReason: existing?.reconsideration.lastInvalidationReason ?? null,
      lastFailureSignatureKey: null,
      persistentFailure: false,
    })
  } else {
    const prior = existing?.reconsideration
    const attemptCountSinceFailure = (prior?.attemptCountSinceFailure ?? 0) + (prior?.blockedUntilTick != null ? 1 : 0)
    reconsideration = Object.freeze({
      status: prior && prior.blockedUntilTick !== null && tick < prior.blockedUntilTick ? 'backoff' : 'available',
      blockedUntilTick: prior?.blockedUntilTick ?? null,
      attemptCountSinceFailure,
      lastInvalidationTick: prior?.lastInvalidationTick ?? null,
      lastInvalidationReason: prior?.lastInvalidationReason ?? null,
      lastFailureSignatureKey: prior?.lastFailureSignatureKey ?? null,
      persistentFailure: prior?.persistentFailure ?? false,
    })
  }

  const mergedTags = Object.freeze(
    [...new Set([...(existing?.signature.tags ?? []), ...signature.tags])]
      .sort(byLexical)
      .slice(0, STRATEGY_MEMORY_LIMITS.hardMaxTagsPerSignature),
  )

  const record: StrategyRecord = Object.freeze({
    strategyKey,
    actionId: input.actionId.trim(),
    actionFamily: signature.actionFamily,
    contextKey,
    subjectId: input.subjectId ?? existing?.subjectId ?? null,
    signature: Object.freeze({ ...signature, tags: mergedTags }),
    outcomeClass,
    attempts,
    successCount,
    failureCount,
    partialCount,
    neutralCount,
    consecutiveFailures,
    consecutiveSuccesses,
    smoothedValue,
    meanReward,
    confidence,
    failureReasons,
    evidenceEpisodeIds,
    firstTick: existing ? Math.min(existing.firstTick, tick) : tick,
    lastTick: existing ? Math.max(existing.lastTick, tick) : tick,
    lastSuccessTick: input.outcome === 'success'
      ? (existing?.lastSuccessTick !== null && existing?.lastSuccessTick !== undefined
          ? Math.max(existing.lastSuccessTick, tick)
          : tick)
      : existing?.lastSuccessTick ?? null,
    lastFailureTick: input.outcome === 'failure'
      ? (existing?.lastFailureTick !== null && existing?.lastFailureTick !== undefined
          ? Math.max(existing.lastFailureTick, tick)
          : tick)
      : existing?.lastFailureTick ?? null,
    reconsideration,
  })

  state.strategies.set(strategyKey, record)
  state.totalRecorded += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  const evictedKeys = enforceStrategyBounds(state, tick)

  return Object.freeze({
    record,
    evictedKeys: Object.freeze(evictedKeys),
    reconsiderationStatus: record.reconsideration.status,
  })
}

export function evaluateReconsideration(
  state: StrategyMemoryState,
  strategyKey: string,
  currentTick: number,
  currentSignature?: ProblemSignature | null | undefined,
): StrategyReconsiderationDecision {
  const safeTick = assertInt(currentTick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'reconsideration.tick')
  const record = state.strategies.get(strategyKey)
  const rec = record?.reconsideration
  const blockedUntilTick = rec?.blockedUntilTick ?? null
  if (!record || !rec || blockedUntilTick === null) {
    return Object.freeze({
      strategyKey,
      status: 'available',
      allowRetry: true,
      remainingBackoffTicks: 0,
      reason: 'noActiveHold',
      consecutiveFailures: record?.consecutiveFailures ?? 0,
      persistentFailure: rec?.persistentFailure ?? false,
      knownFailureReasons: Object.freeze(record ? record.failureReasons.map((r) => r.reason) : []),
    })
  }

  const reasons = Object.freeze(record.failureReasons.map((r) => r.reason))
  if (
    currentSignature &&
    rec.lastFailureSignatureKey !== null &&
    signatureKey(currentSignature) !== rec.lastFailureSignatureKey
  ) {
    return Object.freeze({
      strategyKey,
      status: 'reconsiderReady',
      allowRetry: true,
      remainingBackoffTicks: 0,
      reason: 'contextChanged',
      consecutiveFailures: record.consecutiveFailures,
      persistentFailure: rec.persistentFailure,
      knownFailureReasons: reasons,
    })
  }
  if (
    record.lastFailureTick !== null &&
    safeTick - record.lastFailureTick >= state.config.failureStaleTicks
  ) {
    return Object.freeze({
      strategyKey,
      status: 'reconsiderReady',
      allowRetry: true,
      remainingBackoffTicks: 0,
      reason: 'failureStale',
      consecutiveFailures: record.consecutiveFailures,
      persistentFailure: rec.persistentFailure,
      knownFailureReasons: reasons,
    })
  }
  if (rec.status === 'reconsiderReady' && rec.lastInvalidationReason !== null) {
    return Object.freeze({
      strategyKey,
      status: 'reconsiderReady',
      allowRetry: true,
      remainingBackoffTicks: 0,
      reason: rec.lastInvalidationReason,
      consecutiveFailures: record.consecutiveFailures,
      persistentFailure: rec.persistentFailure,
      knownFailureReasons: reasons,
    })
  }
  const remaining = Math.max(0, blockedUntilTick - safeTick)
  if (remaining === 0) {
    return Object.freeze({
      strategyKey,
      status: 'reconsiderReady',
      allowRetry: true,
      remainingBackoffTicks: 0,
      reason: 'cooldownExpired',
      consecutiveFailures: record.consecutiveFailures,
      persistentFailure: rec.persistentFailure,
      knownFailureReasons: reasons,
    })
  }
  return Object.freeze({
    strategyKey,
    status: 'backoff',
    allowRetry: false,
    remainingBackoffTicks: remaining,
    reason: 'backoffActive',
    consecutiveFailures: record.consecutiveFailures,
    persistentFailure: rec.persistentFailure,
    knownFailureReasons: reasons,
  })
}

/**
 * Lift active failure holds on strategies affected by newly observed evidence
 * (e.g., an obstacle clearing, object state changing, energy recovering, or new clue).
 */
export function invalidateFailedStrategiesForEvidence(
  state: StrategyMemoryState,
  input: StrategyInvalidationInput,
): readonly string[] {
  const safeTick = assertInt(input.tick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'invalidation.tick')
  const observedTick = assertInt(input.observedTick ?? safeTick, 0, safeTick, 'invalidation.observedTick')
  const tagSet = input.tags ? new Set(input.tags.map((t) => sanitizeToken(t, 32))) : null
  const invalidated: string[] = []

  const sortedKeys = [...state.strategies.keys()].sort(byLexical)
  for (const key of sortedKeys) {
    const record = state.strategies.get(key)!
    const until = record.reconsideration.blockedUntilTick
    if (until === null || until <= safeTick || record.lastFailureTick === null ||
        observedTick < record.lastFailureTick) continue

    // Broad tags may target a set of strategies only when no narrower
    // identifier contradicts them. Never release a hold on another object.
    if (input.actionId !== undefined && input.actionId !== record.actionId) continue
    if (input.contextKey !== undefined && input.contextKey.trim() !== record.contextKey) continue
    if (input.actionFamily !== undefined && input.actionFamily !== record.actionFamily) continue
    if (input.subjectId !== undefined && input.subjectId !== record.subjectId) continue
    if (input.targetKind !== undefined && sanitizeToken(input.targetKind, 32) !== record.signature.targetKind) continue
    if (input.actionId === undefined && input.contextKey === undefined && input.actionFamily === undefined &&
        input.subjectId === undefined && input.targetKind === undefined &&
        !record.signature.tags.some(tag => tagSet?.has(tag))) continue

    const updated: StrategyRecord = Object.freeze({
      ...record,
      reconsideration: Object.freeze({
        ...record.reconsideration,
        status: 'reconsiderReady',
        blockedUntilTick: safeTick,
        lastInvalidationTick: safeTick,
        lastInvalidationReason: input.reason,
        persistentFailure: false,
      }),
    })
    state.strategies.set(key, updated)
    state.totalInvalidations += 1
    invalidated.push(key)
  }

  if (safeTick > state.lastUpdateTick) state.lastUpdateTick = safeTick
  return Object.freeze(invalidated)
}

export function queryStrategiesByClass(
  state: StrategyMemoryState,
  outcomeClass: StrategyOutcomeClass,
  currentTick = state.lastUpdateTick,
  limit = 16,
): readonly StrategyRecord[] {
  const safeTick = assertInt(currentTick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'queryStrategies.tick')
  const safeLimit = assertInt(limit, 1, STRATEGY_MEMORY_LIMITS.hardMaxTotal, 'queryStrategies.limit')
  const items: StrategyRecord[] = []
  for (const record of state.strategies.values()) {
    if (record.outcomeClass === outcomeClass) items.push(record)
  }
  items.sort((a, b) => {
    const scoreA = Math.abs(a.smoothedValue) * decayedConfidence(a, safeTick, state.config.decayHalfLifeTicks)
    const scoreB = Math.abs(b.smoothedValue) * decayedConfidence(b, safeTick, state.config.decayHalfLifeTicks)
    return scoreB - scoreA || b.lastTick - a.lastTick || byLexical(a.strategyKey, b.strategyKey)
  })
  return Object.freeze(items.slice(0, safeLimit).map(cloneRecord))
}

export function querySuccessfulStrategies(
  state: StrategyMemoryState,
  currentTick = state.lastUpdateTick,
  limit = 16,
): readonly StrategyRecord[] {
  return queryStrategiesByClass(state, 'successful', currentTick, limit)
}

export function queryUnsuccessfulStrategies(
  state: StrategyMemoryState,
  currentTick = state.lastUpdateTick,
  limit = 16,
): readonly StrategyRecord[] {
  return queryStrategiesByClass(state, 'unsuccessful', currentTick, limit)
}

/**
 * Transfer proven successful strategies and known failure warnings from related
 * problems whose signature similarity meets `transferMinSimilarity`.
 */
export function suggestTransferredStrategies(
  state: StrategyMemoryState,
  targetSignature: ProblemSignature,
  currentTick = state.lastUpdateTick,
  options?: {
    readonly excludeContextKey?: string | undefined
    readonly excludeStrategyKey?: string | undefined
    readonly actionFamily?: StrategyActionFamily | undefined
    readonly minSimilarity?: number | undefined
    readonly limit?: number | undefined
  },
): StrategyTransferSuggestions {
  const safeTick = assertInt(currentTick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'transfer.tick')
  const minSimilarity = options?.minSimilarity ?? state.config.transferMinSimilarity
  const limit = assertInt(options?.limit ?? 8, 1, 64, 'transfer.limit')
  const recommended: StrategyTransferCandidate[] = []
  const avoid: StrategyTransferCandidate[] = []

  const sorted = [...state.strategies.values()].sort((a, b) => byLexical(a.strategyKey, b.strategyKey))
  for (const record of sorted) {
    if (record.strategyKey === options?.excludeStrategyKey) continue
    if (options?.actionFamily !== undefined && record.actionFamily !== options.actionFamily) continue
    if (options?.excludeContextKey !== undefined && record.contextKey === options.excludeContextKey) {
      continue
    }
    const { similarity, sharedFeatures } = compareProblemSignatures(record.signature, targetSignature)
    if (similarity <= 0 || similarity < minSimilarity) continue
    const effConf = decayedConfidence(record, safeTick, state.config.decayHalfLifeTicks)
    if (effConf <= 0) continue
    const recDecision = evaluateReconsideration(state, record.strategyKey, safeTick, targetSignature)

    if (record.outcomeClass === 'successful' && record.smoothedValue > 0) {
      const score = normalizeZero(similarity * effConf * record.smoothedValue * state.config.transferDiscount)
      recommended.push(Object.freeze({
        sourceStrategyKey: record.strategyKey,
        sourceActionId: record.actionId,
        sourceActionFamily: record.actionFamily,
        sourceContextKey: record.contextKey,
        outcomeClass: record.outcomeClass,
        similarity,
        smoothedValue: record.smoothedValue,
        confidence: effConf,
        transferScore: score,
        attempts: record.attempts,
        sharedFeatures,
        failureReasons: Object.freeze(record.failureReasons.map((r) => r.reason)),
        evidenceEpisodeIds: Object.freeze([...record.evidenceEpisodeIds]),
        reconsiderationStatus: recDecision.status,
      }))
    } else if (record.outcomeClass === 'unsuccessful') {
      const penaltyBase = Math.max(0.1, -record.smoothedValue)
      const score = normalizeZero(similarity * effConf * penaltyBase * state.config.unsuccessfulTransferDiscount)
      avoid.push(Object.freeze({
        sourceStrategyKey: record.strategyKey,
        sourceActionId: record.actionId,
        sourceActionFamily: record.actionFamily,
        sourceContextKey: record.contextKey,
        outcomeClass: record.outcomeClass,
        similarity,
        smoothedValue: record.smoothedValue,
        confidence: effConf,
        transferScore: score,
        attempts: record.attempts,
        sharedFeatures,
        failureReasons: Object.freeze(record.failureReasons.map((r) => r.reason)),
        evidenceEpisodeIds: Object.freeze([...record.evidenceEpisodeIds]),
        reconsiderationStatus: recDecision.status,
      }))
    }
  }

  recommended.sort((a, b) => b.transferScore - a.transferScore || b.similarity - a.similarity || byLexical(a.sourceStrategyKey, b.sourceStrategyKey))
  avoid.sort((a, b) => b.transferScore - a.transferScore || b.similarity - a.similarity || byLexical(a.sourceStrategyKey, b.sourceStrategyKey))
  return Object.freeze({
    recommended: Object.freeze(recommended.slice(0, limit)),
    avoid: Object.freeze(avoid.slice(0, limit)),
  })
}

export function snapshotStrategyMemory(
  state: StrategyMemoryState,
  currentTick = state.lastUpdateTick,
): StrategyMemorySnapshot {
  const safeTick = assertInt(currentTick, 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategySnapshot.tick')
  const successful: StrategyRecord[] = []
  const unsuccessful: StrategyRecord[] = []
  const mixed: StrategyRecord[] = []
  let backoffCount = 0

  for (const key of [...state.strategies.keys()].sort(byLexical)) {
    const rec = state.strategies.get(key)!
    if (evaluateReconsideration(state, key, safeTick).status === 'backoff') backoffCount += 1
    if (rec.outcomeClass === 'successful') successful.push(cloneRecord(rec))
    else if (rec.outcomeClass === 'unsuccessful') unsuccessful.push(cloneRecord(rec))
    else mixed.push(cloneRecord(rec))
  }

  return Object.freeze({
    kind: 'strategyMemorySnapshot',
    tick: safeTick,
    totalStrategies: state.strategies.size,
    successfulCount: successful.length,
    unsuccessfulCount: unsuccessful.length,
    mixedCount: mixed.length,
    backoffCount,
    evictedStrategies: state.evictedStrategies,
    totalRecorded: state.totalRecorded,
    totalInvalidations: state.totalInvalidations,
    maxSuccessfulStrategies: state.config.maxSuccessfulStrategies,
    maxUnsuccessfulStrategies: state.config.maxUnsuccessfulStrategies,
    maxTotalStrategies: state.config.maxTotalStrategies,
    successful: Object.freeze(successful),
    unsuccessful: Object.freeze(unsuccessful),
    mixed: Object.freeze(mixed),
  })
}

export function clearStrategyMemory(state: StrategyMemoryState): void {
  state.strategies.clear()
  state.evictedStrategies = 0
  state.totalRecorded = 0
  state.totalInvalidations = 0
  state.lastUpdateTick = 0
}

export function serializeStrategyMemory(state: StrategyMemoryState): SerializedStrategyMemory {
  const strategies = [...state.strategies.keys()]
    .sort(byLexical)
    .map((key) => cloneRecord(state.strategies.get(key)!))
  return Object.freeze({
    kind: 'strategyMemory',
    version: 1,
    config: Object.freeze({ ...state.config }),
    strategies: Object.freeze(strategies),
    evictedStrategies: state.evictedStrategies,
    totalRecorded: state.totalRecorded,
    totalInvalidations: state.totalInvalidations,
    lastUpdateTick: state.lastUpdateTick,
  })
}

export function restoreStrategyMemory(data: unknown): StrategyMemoryState {
  if (!isPlainObject(data) || data['kind'] !== 'strategyMemory' || data['version'] !== 1) {
    throw new Error('Unsupported serialized strategy memory format')
  }
  if (data['config'] !== undefined && !isPlainObject(data['config'])) {
    throw new RangeError('Invalid serialized strategy memory config')
  }
  const config = defaultStrategyMemoryConfig(data['config'] as Partial<StrategyMemoryConfig>)
  const rawList = data['strategies']
  if (!Array.isArray(rawList) || rawList.length > config.maxTotalStrategies) {
    throw new RangeError('Serialized strategy memory exceeds maxTotalStrategies')
  }
  const strategies = new Map<string, StrategyRecord>()
  let successfulCount = 0
  let unsuccessfulCount = 0
  for (const raw of rawList) {
    if (!isPlainObject(raw)) throw new Error('Invalid serialized strategy record')
    const strategyKey = raw['strategyKey']
    const actionId = raw['actionId']
    const contextKey = raw['contextKey']
    const actionFamily = raw['actionFamily']
    const outcomeClass = raw['outcomeClass']
    if (
      !isSafeString(strategyKey, 1, STRATEGY_MEMORY_LIMITS.maxKeyLength) ||
      !isSafeString(actionId, 1, 64) ||
      !isSafeString(contextKey, 1, 96) ||
      !VALID_FAMILIES.has(String(actionFamily)) ||
      !VALID_OUTCOME_CLASSES.has(String(outcomeClass))
    ) {
      throw new RangeError('Invalid serialized strategy record identifiers')
    }
    if (strategies.has(strategyKey)) {
      throw new Error(`Duplicate serialized strategyKey: ${strategyKey}`)
    }
    const smoothedValue = readStrictNumber(raw['smoothedValue'], `strategy.${strategyKey}.smoothedValue`)
    if (smoothedValue < -1 || smoothedValue > 1) {
      throw new RangeError(`Serialized strategy smoothedValue out of bounds: ${strategyKey}`)
    }
    const meanReward = readStrictNumber(raw['meanReward'], `strategy.${strategyKey}.meanReward`)
    if (meanReward < -1 || meanReward > 1) {
      throw new RangeError(`Serialized strategy meanReward out of bounds: ${strategyKey}`)
    }
    const confidence = readStrictNumber(raw['confidence'], `strategy.${strategyKey}.confidence`)
    if (confidence < 0 || confidence > 1) {
      throw new RangeError(`Serialized strategy confidence out of bounds: ${strategyKey}`)
    }
    const rawSig = raw['signature']
    if (!isPlainObject(rawSig) || !VALID_FAMILIES.has(String(rawSig['actionFamily']))) {
      throw new RangeError(`Invalid serialized strategy signature: ${strategyKey}`)
    }
    const rawRec = raw['reconsideration']
    if (!isPlainObject(rawRec) || !VALID_RECONSIDER_STATUS.has(String(rawRec['status']))) {
      throw new RangeError(`Invalid serialized strategy reconsideration: ${strategyKey}`)
    }
    const rawReasons = raw['failureReasons']
    if (!Array.isArray(rawReasons) || rawReasons.length > config.maxFailureReasons) {
      throw new RangeError(`Serialized strategy failureReasons exceed limit: ${strategyKey}`)
    }
    const rawEvidence = raw['evidenceEpisodeIds']
    if (!Array.isArray(rawEvidence) || rawEvidence.length > config.maxEvidencePerStrategy) {
      throw new RangeError(`Serialized strategy evidenceEpisodeIds exceed limit: ${strategyKey}`)
    }

    if (raw['subjectId'] !== null && typeof raw['subjectId'] !== 'string') {
      throw new RangeError(`Invalid serialized strategy subjectId: ${strategyKey}`)
    }
    const rawEnergy = rawSig['energyBucket']
    if (rawEnergy !== null && (typeof rawEnergy !== 'string' || !VALID_ENERGY.has(rawEnergy))) {
      throw new RangeError(`Invalid serialized strategy energyBucket: ${strategyKey}`)
    }
    const rawInvalidationReason = rawRec['lastInvalidationReason']
    if (
      rawInvalidationReason !== null &&
      (typeof rawInvalidationReason !== 'string' || !VALID_INVALIDATION_REASONS.has(rawInvalidationReason))
    ) {
      throw new RangeError(`Invalid serialized strategy lastInvalidationReason: ${strategyKey}`)
    }
    if (!Array.isArray(rawSig['tags']) || rawSig['tags'].length > STRATEGY_MEMORY_LIMITS.hardMaxTagsPerSignature) {
      throw new RangeError(`Invalid serialized strategy tags: ${strategyKey}`)
    }
    for (const tag of rawSig['tags']) {
      if (typeof tag !== 'string' || tag.length > 32) {
        throw new RangeError(`Invalid serialized strategy tag entry: ${strategyKey}`)
      }
    }
    for (const epId of rawEvidence) {
      if (typeof epId !== 'string' || epId.length === 0 || epId.length > 128) {
        throw new RangeError(`Invalid serialized strategy evidenceEpisodeId: ${strategyKey}`)
      }
    }

    const record: StrategyRecord = Object.freeze({
      strategyKey,
      actionId,
      actionFamily: actionFamily as StrategyActionFamily,
      contextKey,
      subjectId: raw['subjectId'] === null ? null : raw['subjectId'],
      signature: Object.freeze({
        actionFamily: rawSig['actionFamily'] as StrategyActionFamily,
        domain: String(rawSig['domain']),
        targetKind: rawSig['targetKind'] === null ? null : String(rawSig['targetKind']),
        energyBucket: rawEnergy === null ? null : rawEnergy as 'low' | 'medium' | 'high',
        crowded: rawSig['crowded'] === null ? null : Boolean(rawSig['crowded']),
        blocked: rawSig['blocked'] === null ? null : Boolean(rawSig['blocked']),
        mode: rawSig['mode'] === null ? null : String(rawSig['mode']),
        tags: Object.freeze(rawSig['tags'].slice(0, STRATEGY_MEMORY_LIMITS.hardMaxTagsPerSignature) as string[]),
      }),
      outcomeClass: outcomeClass as StrategyOutcomeClass,
      attempts: assertInt(readStrictNumber(raw['attempts'], `strategy.${strategyKey}.attempts`), 1, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.attempts`),
      successCount: assertInt(readStrictNumber(raw['successCount'], `strategy.${strategyKey}.successCount`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.successCount`),
      failureCount: assertInt(readStrictNumber(raw['failureCount'], `strategy.${strategyKey}.failureCount`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.failureCount`),
      partialCount: assertInt(readStrictNumber(raw['partialCount'], `strategy.${strategyKey}.partialCount`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.partialCount`),
      neutralCount: assertInt(readStrictNumber(raw['neutralCount'], `strategy.${strategyKey}.neutralCount`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.neutralCount`),
      consecutiveFailures: assertInt(readStrictNumber(raw['consecutiveFailures'], `strategy.${strategyKey}.consecutiveFailures`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.consecutiveFailures`),
      consecutiveSuccesses: assertInt(readStrictNumber(raw['consecutiveSuccesses'], `strategy.${strategyKey}.consecutiveSuccesses`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.consecutiveSuccesses`),
      smoothedValue,
      meanReward,
      confidence,
      failureReasons: Object.freeze(
        rawReasons.map((item) => {
          if (!isPlainObject(item) || typeof item['reason'] !== 'string') {
            throw new RangeError('Invalid failure reason entry')
          }
          return Object.freeze({
            reason: item['reason'].slice(0, STRATEGY_MEMORY_LIMITS.maxReasonLength),
            count: assertInt(readStrictNumber(item['count'], 'failureReason.count'), 1, STRATEGY_MEMORY_LIMITS.maxTick, 'failureReason.count'),
            lastTick: assertInt(readStrictNumber(item['lastTick'], 'failureReason.lastTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'failureReason.lastTick'),
          })
        }),
      ),
      evidenceEpisodeIds: Object.freeze([...rawEvidence] as string[]),
      firstTick: assertInt(readStrictNumber(raw['firstTick'], `strategy.${strategyKey}.firstTick`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.firstTick`),
      lastTick: assertInt(readStrictNumber(raw['lastTick'], `strategy.${strategyKey}.lastTick`), 0, STRATEGY_MEMORY_LIMITS.maxTick, `strategy.${strategyKey}.lastTick`),
      lastSuccessTick: raw['lastSuccessTick'] === null ? null : assertInt(readStrictNumber(raw['lastSuccessTick'], 'lastSuccessTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'lastSuccessTick'),
      lastFailureTick: raw['lastFailureTick'] === null ? null : assertInt(readStrictNumber(raw['lastFailureTick'], 'lastFailureTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'lastFailureTick'),
      reconsideration: Object.freeze({
        status: rawRec['status'] as StrategyReconsiderationStatus,
        blockedUntilTick: rawRec['blockedUntilTick'] === null ? null : assertInt(readStrictNumber(rawRec['blockedUntilTick'], 'blockedUntilTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'blockedUntilTick'),
        attemptCountSinceFailure: assertInt(readStrictNumber(rawRec['attemptCountSinceFailure'], 'attemptCountSinceFailure'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'attemptCountSinceFailure'),
        lastInvalidationTick: rawRec['lastInvalidationTick'] === null ? null : assertInt(readStrictNumber(rawRec['lastInvalidationTick'], 'lastInvalidationTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'lastInvalidationTick'),
        lastInvalidationReason: rawInvalidationReason === null ? null : rawInvalidationReason as StrategyInvalidationReason,
        lastFailureSignatureKey: rawRec['lastFailureSignatureKey'] === null ? null : String(rawRec['lastFailureSignatureKey']),
        persistentFailure: Boolean(rawRec['persistentFailure']),
      }),
    })
    if (record.lastTick < record.firstTick) {
      throw new RangeError(`Serialized strategy lastTick precedes firstTick: ${strategyKey}`)
    }
    if (record.outcomeClass === 'successful') successfulCount += 1
    if (record.outcomeClass === 'unsuccessful') unsuccessfulCount += 1
    strategies.set(strategyKey, record)
  }

  if (successfulCount > config.maxSuccessfulStrategies || unsuccessfulCount > config.maxUnsuccessfulStrategies) {
    throw new RangeError('Serialized strategy memory exceeds per-class strategy limits')
  }

  return {
    config,
    strategies,
    evictedStrategies: assertInt(readStrictNumber(data['evictedStrategies'], 'strategyMemory.evictedStrategies'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategyMemory.evictedStrategies'),
    totalRecorded: assertInt(readStrictNumber(data['totalRecorded'], 'strategyMemory.totalRecorded'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategyMemory.totalRecorded'),
    totalInvalidations: assertInt(readStrictNumber(data['totalInvalidations'], 'strategyMemory.totalInvalidations'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategyMemory.totalInvalidations'),
    lastUpdateTick: assertInt(readStrictNumber(data['lastUpdateTick'], 'strategyMemory.lastUpdateTick'), 0, STRATEGY_MEMORY_LIMITS.maxTick, 'strategyMemory.lastUpdateTick'),
  }
}
