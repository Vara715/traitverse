/**
 * Bounded, observation-only evidence ingestion pipeline converting direct sightings,
 * contacts, peer reports/clues, contradictions, and state changes into validated,
 * deduplicated, reliability-weighted learning records and failure invalidations.
 *
 * Never accepts future ticks, self-reports, excessive relay hops, or hidden world data.
 * Zero Node or browser globals; pure ES2022.
 */

import { AgentIdSchema, ContentIdSchema, ObjectIdSchema } from '@traitverse/schema/index'

export const EVIDENCE_INGESTION_LIMITS = Object.freeze({
  hardMaxDedupKeys: 1024,
  hardMaxProvenance: 256,
  maxHopsHard: 8,
  maxDetailLength: 200,
  maxTick: 2_147_483_647,
})

export type EvidenceSourceKind = 'sight' | 'self' | 'contact' | 'report' | 'social'
export type EvidenceEventType =
  | 'observation'
  | 'stateChange'
  | 'obstacleCleared'
  | 'contradiction'
  | 'actionOutcome'
  | 'energyRecovered'
  | 'discovery'

export type EvidenceRejectionReason =
  | 'futureTick'
  | 'staleEvidence'
  | 'selfReport'
  | 'maxHopsExceeded'
  | 'invalidConfidence'
  | 'belowMinConfidence'
  | 'duplicate'
  | 'invalidId'

export interface EvidenceIngestionConfig {
  readonly maxDedupKeys: number
  readonly maxProvenanceEntries: number
  readonly maxAgeTicks: number
  readonly maxHops: number
  readonly hopDecayFactor: number
  readonly minEffectiveConfidence: number
  readonly defaultTrust: number
  readonly contactReliability: number
  readonly reportReliability: number
}

export interface ObservedEvidenceInput {
  readonly tick: number
  readonly observedTick: number
  readonly source: EvidenceSourceKind
  readonly eventType: EvidenceEventType
  readonly selfAgentId: string
  readonly reporterId?: string | null | undefined
  readonly subjectId?: string | null | undefined
  readonly actionId?: string | null | undefined
  readonly targetKind?: string | null | undefined
  readonly contextKey?: string | null | undefined
  readonly rawConfidence: number
  readonly trust?: number | undefined
  readonly hops?: number | undefined
  readonly rewardHint?: number | undefined
  readonly salience?: number | undefined
  readonly tags?: readonly string[] | undefined
  readonly detail?: string | undefined
}

export interface IngestedEvidenceRecord {
  readonly dedupKey: string
  readonly tick: number
  readonly observedTick: number
  readonly source: EvidenceSourceKind
  readonly eventType: EvidenceEventType
  readonly reporterId: string | null
  readonly subjectId: string | null
  readonly actionId: string | null
  readonly targetKind: string | null
  readonly hops: number
  readonly rawConfidence: number
  readonly effectiveConfidence: number
  readonly shouldInvalidateFailures: boolean
  readonly invalidationReason:
    | 'contextChanged'
    | 'newEvidence'
    | 'obstacleCleared'
    | 'stateChanged'
    | 'energyRecovered'
    | null
  readonly detail: string
}

export interface EvidenceIngestionState {
  readonly config: EvidenceIngestionConfig
  readonly dedupKeys: string[]
  readonly dedupSet: Set<string>
  readonly provenance: IngestedEvidenceRecord[]
  ingestedCount: number
  deduplicatedCount: number
  rejectedCount: number
  invalidatedStrategyCount: number
  lastUpdateTick: number
}

export interface EvidenceIngestionResult {
  readonly accepted: boolean
  readonly deduplicated: boolean
  readonly rejectionReason: EvidenceRejectionReason | null
  readonly record: IngestedEvidenceRecord | null
}

export interface EvidenceIngestionSnapshot {
  readonly kind: 'evidenceIngestionSnapshot'
  readonly tick: number
  readonly ingestedCount: number
  readonly deduplicatedCount: number
  readonly rejectedCount: number
  readonly invalidatedStrategyCount: number
  readonly dedupSize: number
  readonly maxDedupKeys: number
  readonly provenanceCount: number
  readonly maxProvenanceEntries: number
  readonly recentProvenance: readonly IngestedEvidenceRecord[]
}

export interface SerializedEvidenceIngestion {
  readonly kind: 'evidenceIngestion'
  readonly version: 1
  readonly config: EvidenceIngestionConfig
  readonly dedupKeys: readonly string[]
  readonly provenance: readonly IngestedEvidenceRecord[]
  readonly ingestedCount: number
  readonly deduplicatedCount: number
  readonly rejectedCount: number
  readonly invalidatedStrategyCount: number
  readonly lastUpdateTick: number
}

const VALID_SOURCES = new Set<string>(['sight', 'self', 'contact', 'report', 'social'])
const VALID_EVENTS = new Set<string>([
  'observation',
  'stateChange',
  'obstacleCleared',
  'contradiction',
  'actionOutcome',
  'energyRecovered',
  'discovery',
])
const VALID_INVALIDATION_REASONS = new Set<string>([
  'contextChanged',
  'newEvidence',
  'obstacleCleared',
  'stateChanged',
  'energyRecovered',
])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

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
  const safe = readStrictNumber(value, 'evidenceIngestion.value')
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

export function defaultEvidenceIngestionConfig(
  overrides?: Partial<EvidenceIngestionConfig>,
): EvidenceIngestionConfig {
  const maxDedupKeys = assertInt(
    overrides?.maxDedupKeys ?? 256,
    1,
    EVIDENCE_INGESTION_LIMITS.hardMaxDedupKeys,
    'evidenceIngestion.maxDedupKeys',
  )
  const maxProvenanceEntries = assertInt(
    overrides?.maxProvenanceEntries ?? 64,
    1,
    EVIDENCE_INGESTION_LIMITS.hardMaxProvenance,
    'evidenceIngestion.maxProvenanceEntries',
  )
  const maxAgeTicks = assertInt(
    overrides?.maxAgeTicks ?? 360,
    1,
    EVIDENCE_INGESTION_LIMITS.maxTick,
    'evidenceIngestion.maxAgeTicks',
  )
  const maxHops = assertInt(
    overrides?.maxHops ?? 2,
    0,
    EVIDENCE_INGESTION_LIMITS.maxHopsHard,
    'evidenceIngestion.maxHops',
  )
  const hopDecayFactor = clamp(overrides?.hopDecayFactor ?? 0.85, 0.1, 1)
  const minEffectiveConfidence = clamp(overrides?.minEffectiveConfidence ?? 0.05, 0, 1)
  const defaultTrust = clamp(overrides?.defaultTrust ?? 0.6, 0, 1)
  const contactReliability = clamp(overrides?.contactReliability ?? 0.85, 0, 1)
  const reportReliability = clamp(overrides?.reportReliability ?? 0.8, 0, 1)

  return Object.freeze({
    maxDedupKeys,
    maxProvenanceEntries,
    maxAgeTicks,
    maxHops,
    hopDecayFactor,
    minEffectiveConfidence,
    defaultTrust,
    contactReliability,
    reportReliability,
  })
}

export function createEvidenceIngestionState(
  overrides?: Partial<EvidenceIngestionConfig>,
): EvidenceIngestionState {
  return {
    config: defaultEvidenceIngestionConfig(overrides),
    dedupKeys: [],
    dedupSet: new Set(),
    provenance: [],
    ingestedCount: 0,
    deduplicatedCount: 0,
    rejectedCount: 0,
    invalidatedStrategyCount: 0,
    lastUpdateTick: 0,
  }
}

export function buildEvidenceDedupKey(input: {
  readonly source: EvidenceSourceKind
  readonly eventType: EvidenceEventType
  readonly observedTick: number
  readonly reporterId?: string | null | undefined
  readonly subjectId?: string | null | undefined
  readonly actionId?: string | null | undefined
}): string {
  return [
    input.source,
    input.eventType,
    String(input.observedTick),
    input.reporterId ?? '-',
    input.subjectId ?? '-',
    input.actionId ?? '-',
  ].join('|')
}

function invalidationForEventType(
  eventType: EvidenceEventType,
): IngestedEvidenceRecord['invalidationReason'] {
  switch (eventType) {
    case 'obstacleCleared':
      return 'obstacleCleared'
    case 'stateChange':
      return 'stateChanged'
    case 'contradiction':
      return 'newEvidence'
    case 'energyRecovered':
      return 'energyRecovered'
    case 'discovery':
      return 'contextChanged'
    default:
      return null
  }
}

export function computeEffectiveEvidenceConfidence(
  source: EvidenceSourceKind,
  rawConfidence: number,
  hops: number,
  trust: number | undefined,
  config: EvidenceIngestionConfig,
): number {
  const safeRaw = clamp(rawConfidence, 0, 1)
  if (source === 'sight' || source === 'self') return safeRaw
  if (source === 'contact') return clamp(safeRaw * config.contactReliability, 0, 1)
  const safeTrust = trust === undefined ? config.defaultTrust : clamp(trust, 0, 1)
  const hopScale = Math.pow(config.hopDecayFactor, Math.max(0, hops))
  return clamp(safeRaw * config.reportReliability * safeTrust * hopScale, 0, 1)
}

/**
 * Validate, deduplicate, reliability-weight, and record one observed evidence item.
 * Returns whether failed strategies should be invalidated for reconsideration.
 */
export function ingestEvidence(
  state: EvidenceIngestionState,
  input: ObservedEvidenceInput,
): EvidenceIngestionResult {
  const { config } = state
  if (!VALID_SOURCES.has(input.source) || !VALID_EVENTS.has(input.eventType)) {
    throw new RangeError(`Invalid evidence source/eventType: ${String(input.source)}/${String(input.eventType)}`)
  }
  const tick = assertInt(input.tick, 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidence.tick')
  const observedTick = assertInt(input.observedTick, 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidence.observedTick')
  const reject = (reason: EvidenceRejectionReason): EvidenceIngestionResult => {
    state.rejectedCount += 1
    if (reason === 'duplicate') state.deduplicatedCount += 1
    if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
    return Object.freeze({ accepted: false, deduplicated: reason === 'duplicate', rejectionReason: reason, record: null })
  }

  if (!AgentIdSchema.safeParse(input.selfAgentId).success ||
      (input.reporterId != null && !AgentIdSchema.safeParse(input.reporterId).success) ||
      (input.subjectId != null && !ObjectIdSchema.safeParse(input.subjectId).success &&
        !AgentIdSchema.safeParse(input.subjectId).success) ||
      (input.actionId != null && !ContentIdSchema.safeParse(input.actionId).success) ||
      (input.targetKind != null && !ContentIdSchema.safeParse(input.targetKind).success)) {
    return reject('invalidId')
  }
  if (observedTick > tick) return reject('futureTick')
  if (tick - observedTick > config.maxAgeTicks) return reject('staleEvidence')

  const isReport = input.source === 'report' || input.source === 'social'
  if (isReport && !input.reporterId) return reject('invalidId')
  if (isReport && input.reporterId === input.selfAgentId) {
    return reject('selfReport')
  }
  const hops = input.hops ?? 0
  if (!Number.isInteger(hops) || hops < 0 || hops > config.maxHops) {
    return reject('maxHopsExceeded')
  }
  if (!Number.isFinite(input.rawConfidence) || input.rawConfidence < 0 || input.rawConfidence > 1 ||
      (input.trust !== undefined && (!Number.isFinite(input.trust) || input.trust < 0 || input.trust > 1))) {
    return reject('invalidConfidence')
  }

  const effectiveConfidence = computeEffectiveEvidenceConfidence(
    input.source,
    input.rawConfidence,
    hops,
    input.trust,
    config,
  )
  if (effectiveConfidence <= 0 || effectiveConfidence < config.minEffectiveConfidence) {
    return reject('belowMinConfidence')
  }

  const dedupKey = buildEvidenceDedupKey({
    source: input.source,
    eventType: input.eventType,
    observedTick,
    reporterId: input.reporterId ?? null,
    subjectId: input.subjectId ?? null,
    actionId: input.actionId ?? null,
  })
  if (state.dedupSet.has(dedupKey)) {
    return reject('duplicate')
  }

  state.dedupSet.add(dedupKey)
  state.dedupKeys.push(dedupKey)
  while (state.dedupKeys.length > config.maxDedupKeys) {
    const oldest = state.dedupKeys.shift()
    if (oldest !== undefined) state.dedupSet.delete(oldest)
  }

  const invalidationReason = invalidationForEventType(input.eventType)
  const record: IngestedEvidenceRecord = Object.freeze({
    dedupKey,
    tick,
    observedTick,
    source: input.source,
    eventType: input.eventType,
    reporterId: input.reporterId ?? null,
    subjectId: input.subjectId ?? null,
    actionId: input.actionId ?? null,
    targetKind: input.targetKind ?? null,
    hops,
    rawConfidence: normalizeZero(input.rawConfidence),
    effectiveConfidence,
    shouldInvalidateFailures: invalidationReason !== null,
    invalidationReason,
    detail: (input.detail ?? '').trim().slice(0, EVIDENCE_INGESTION_LIMITS.maxDetailLength),
  })

  state.provenance.push(record)
  if (state.provenance.length > config.maxProvenanceEntries) {
    state.provenance.splice(0, state.provenance.length - config.maxProvenanceEntries)
  }
  state.ingestedCount += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  return Object.freeze({
    accepted: true,
    deduplicated: false,
    rejectionReason: null,
    record,
  })
}

export function snapshotEvidenceIngestion(
  state: EvidenceIngestionState,
  currentTick = state.lastUpdateTick,
): EvidenceIngestionSnapshot {
  const safeTick = assertInt(currentTick, 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceSnapshot.tick')
  return Object.freeze({
    kind: 'evidenceIngestionSnapshot',
    tick: safeTick,
    ingestedCount: state.ingestedCount,
    deduplicatedCount: state.deduplicatedCount,
    rejectedCount: state.rejectedCount,
    invalidatedStrategyCount: state.invalidatedStrategyCount,
    dedupSize: state.dedupKeys.length,
    maxDedupKeys: state.config.maxDedupKeys,
    provenanceCount: state.provenance.length,
    maxProvenanceEntries: state.config.maxProvenanceEntries,
    recentProvenance: Object.freeze(state.provenance.map((item) => Object.freeze({ ...item }))),
  })
}

export function clearEvidenceIngestion(state: EvidenceIngestionState): void {
  state.dedupKeys.splice(0, state.dedupKeys.length)
  state.dedupSet.clear()
  state.provenance.splice(0, state.provenance.length)
  state.ingestedCount = 0
  state.deduplicatedCount = 0
  state.rejectedCount = 0
  state.invalidatedStrategyCount = 0
  state.lastUpdateTick = 0
}

export function serializeEvidenceIngestion(state: EvidenceIngestionState): SerializedEvidenceIngestion {
  return Object.freeze({
    kind: 'evidenceIngestion',
    version: 1,
    config: Object.freeze({ ...state.config }),
    dedupKeys: Object.freeze([...state.dedupKeys]),
    provenance: Object.freeze(state.provenance.map((item) => Object.freeze({ ...item }))),
    ingestedCount: state.ingestedCount,
    deduplicatedCount: state.deduplicatedCount,
    rejectedCount: state.rejectedCount,
    invalidatedStrategyCount: state.invalidatedStrategyCount,
    lastUpdateTick: state.lastUpdateTick,
  })
}

export function restoreEvidenceIngestion(data: unknown): EvidenceIngestionState {
  if (!isPlainObject(data) || data['kind'] !== 'evidenceIngestion' || data['version'] !== 1) {
    throw new Error('Unsupported serialized evidence ingestion state format')
  }
  if (data['config'] !== undefined && !isPlainObject(data['config'])) {
    throw new RangeError('Invalid serialized evidenceIngestion config')
  }
  const config = defaultEvidenceIngestionConfig(data['config'] as Partial<EvidenceIngestionConfig>)
  const rawDedup = data['dedupKeys']
  if (!Array.isArray(rawDedup) || rawDedup.length > config.maxDedupKeys) {
    throw new RangeError('Serialized evidenceIngestion dedupKeys exceed limit')
  }
  for (const key of rawDedup) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
      throw new RangeError('Invalid serialized evidenceIngestion dedupKey entry')
    }
  }
  const dedupKeys = [...rawDedup] as string[]
  const dedupSet = new Set(dedupKeys)
  if (dedupSet.size !== dedupKeys.length) throw new RangeError('Duplicate serialized evidence key')
  const rawProv = data['provenance']
  if (!Array.isArray(rawProv) || rawProv.length > config.maxProvenanceEntries) {
    throw new RangeError('Serialized evidenceIngestion provenance exceeds limit')
  }
  const provenance: IngestedEvidenceRecord[] = rawProv.map((item) => {
    if (!isPlainObject(item)) throw new RangeError('Invalid serialized evidence provenance record')
    const source = String(item['source'])
    const eventType = String(item['eventType'])
    if (!VALID_SOURCES.has(source) || !VALID_EVENTS.has(eventType)) {
      throw new RangeError('Invalid serialized evidence source or eventType')
    }
    const invalidationReason = item['invalidationReason']
    if (
      invalidationReason !== null &&
      (typeof invalidationReason !== 'string' || !VALID_INVALIDATION_REASONS.has(invalidationReason))
    ) {
      throw new RangeError('Invalid serialized evidence invalidationReason')
    }
    if (typeof item['dedupKey'] !== 'string' || item['dedupKey'].length === 0 || item['dedupKey'].length > 256) {
      throw new RangeError('Invalid serialized evidence dedupKey')
    }
    return Object.freeze({
      dedupKey: item['dedupKey'],
      tick: assertInt(readStrictNumber(item['tick'], 'evidence.tick'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidence.tick'),
      observedTick: assertInt(readStrictNumber(item['observedTick'], 'evidence.observedTick'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidence.observedTick'),
      source: source as EvidenceSourceKind,
      eventType: eventType as EvidenceEventType,
      reporterId: item['reporterId'] === null ? null : String(item['reporterId']),
      subjectId: item['subjectId'] === null ? null : String(item['subjectId']),
      actionId: item['actionId'] === null ? null : String(item['actionId']),
      targetKind: item['targetKind'] === null ? null : String(item['targetKind']),
      hops: assertInt(readStrictNumber(item['hops'], 'evidence.hops'), 0, config.maxHops, 'evidence.hops'),
      rawConfidence: clamp(readStrictNumber(item['rawConfidence'], 'evidence.rawConfidence'), 0, 1),
      effectiveConfidence: clamp(readStrictNumber(item['effectiveConfidence'], 'evidence.effectiveConfidence'), 0, 1),
      shouldInvalidateFailures: Boolean(item['shouldInvalidateFailures']),
      invalidationReason: invalidationReason === null
        ? null
        : invalidationReason as IngestedEvidenceRecord['invalidationReason'],
      detail: String(item['detail'] ?? '').slice(0, EVIDENCE_INGESTION_LIMITS.maxDetailLength),
    })
  })
  return {
    config,
    dedupKeys,
    dedupSet,
    provenance,
    ingestedCount: assertInt(readStrictNumber(data['ingestedCount'], 'evidenceIngestion.ingestedCount'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceIngestion.ingestedCount'),
    deduplicatedCount: assertInt(readStrictNumber(data['deduplicatedCount'], 'evidenceIngestion.deduplicatedCount'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceIngestion.deduplicatedCount'),
    rejectedCount: assertInt(readStrictNumber(data['rejectedCount'], 'evidenceIngestion.rejectedCount'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceIngestion.rejectedCount'),
    invalidatedStrategyCount: assertInt(readStrictNumber(data['invalidatedStrategyCount'], 'evidenceIngestion.invalidatedStrategyCount'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceIngestion.invalidatedStrategyCount'),
    lastUpdateTick: assertInt(readStrictNumber(data['lastUpdateTick'], 'evidenceIngestion.lastUpdateTick'), 0, EVIDENCE_INGESTION_LIMITS.maxTick, 'evidenceIngestion.lastUpdateTick'),
  }
}
