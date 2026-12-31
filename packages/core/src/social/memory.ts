import type { AgentId, ObjectId } from '@traitverse/schema/index'
import { byLexicalId } from '../perception/authoritative'
import { clamp } from '../physics/movement'
import { relationshipKey } from './relationships'
import type { TeamRoleId } from './strategies'

export type SocialInteractionKind =
  | 'requestSent'
  | 'requestAccepted'
  | 'requestDeclined'
  | 'requestFulfilled'
  | 'requestExpired'
  | 'offerSent'
  | 'offerAccepted'
  | 'offerDeclined'
  | 'offerFulfilled'
  | 'offerExpired'
  | 'infoShared'
  | 'infoReceived'
  | 'infoVerified'
  | 'infoContradicted'
  | 'negotiationProposed'
  | 'negotiationCountered'
  | 'negotiationAccepted'
  | 'negotiationDeclined'
  | 'negotiationExpired'
  | 'allianceFormed'
  | 'allianceRoleAssigned'
  | 'allianceDissolved'
  | 'allianceDeparted'
  | 'commitmentFulfilled'
  | 'commitmentBroken'
  | 'commitmentExpired'
  | 'roleFulfilled'
  | 'roleFailed'

export type InteractionOutcome = 'positive' | 'negative' | 'neutral'
export type InteractionEvictionPolicy = 'fifo' | 'salienceRecency'

export interface InteractionMemoryEntry {
  readonly id: string
  readonly tick: number
  readonly observerId: AgentId
  readonly counterpartId: AgentId
  readonly kind: SocialInteractionKind
  readonly outcome: InteractionOutcome
  readonly salience: number
  readonly subjectId: ObjectId | AgentId | null
  readonly referenceId: string | null
  readonly role: TeamRoleId | null
  readonly observedReliability: number | null
  readonly evidenceTick: number | null
  readonly summary: string
}

export interface InteractionMemoryConfig {
  readonly maxTotalEntries: number
  readonly maxEntriesPerObserver: number
  readonly maxEntriesPerPair: number
  readonly evictionPolicy: InteractionEvictionPolicy
  readonly maxAgeTicks: number
}

export interface InteractionMemoryState {
  readonly config: InteractionMemoryConfig
  readonly entriesByPair: Map<string, InteractionMemoryEntry[]>
  nextExpiryTick: number
  totalEntries: number
  nextSeq: number
  lastTick: number
  evictedCount: number
  totalRecordedCount: number
}

export interface RecordInteractionInput {
  readonly tick: number
  readonly observerId: AgentId
  readonly counterpartId: AgentId
  readonly kind: SocialInteractionKind
  readonly outcome: InteractionOutcome
  readonly salience?: number | undefined
  readonly subjectId?: ObjectId | AgentId | null | undefined
  readonly referenceId?: string | null | undefined
  readonly role?: TeamRoleId | null | undefined
  readonly observedReliability?: number | null | undefined
  readonly evidenceTick?: number | null | undefined
  readonly summary?: string | undefined
}

export interface InteractionQueryOptions {
  readonly kinds?: readonly SocialInteractionKind[] | undefined
  readonly outcome?: InteractionOutcome | undefined
  readonly minTick?: number | undefined
  readonly limit?: number | undefined
}

export interface InteractionPairSummary {
  readonly observerId: AgentId
  readonly counterpartId: AgentId
  readonly total: number
  readonly positive: number
  readonly negative: number
  readonly neutral: number
  readonly verifiedClues: number
  readonly contradictedClues: number
  readonly keptCommitments: number
  readonly brokenCommitments: number
  readonly acceptedArrangements: number
  readonly declinedArrangements: number
  readonly dissolvedArrangements: number
  readonly lastInteractionTick: number | null
  readonly recencyWeightedScore: number
}

export interface SerializedInteractionMemoryState {
  readonly config: InteractionMemoryConfig
  readonly entries: InteractionMemoryEntry[]
  readonly nextSeq: number
  readonly lastTick: number
  readonly evictedCount: number
  readonly totalRecordedCount: number
}

const MAX_SUMMARY_LENGTH = 160
const MAX_REF_LENGTH = 120
const RECENCY_HALF_LIFE_TICKS = 360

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

function cloneEntry(entry: InteractionMemoryEntry): InteractionMemoryEntry {
  return { ...entry }
}

export function defaultInteractionMemoryConfig(
  overrides?: Partial<InteractionMemoryConfig>,
): InteractionMemoryConfig {
  const config: InteractionMemoryConfig = {
    maxTotalEntries: 256,
    maxEntriesPerObserver: 64,
    maxEntriesPerPair: 24,
    evictionPolicy: 'salienceRecency',
    maxAgeTicks: 1800,
    ...overrides,
  }
  validateInteractionMemoryConfig(config)
  return config
}

export function validateInteractionMemoryConfig(config: InteractionMemoryConfig): void {
  assertPositiveInt(config.maxTotalEntries, 'interactionMemory.maxTotalEntries')
  assertPositiveInt(config.maxEntriesPerObserver, 'interactionMemory.maxEntriesPerObserver')
  assertPositiveInt(config.maxEntriesPerPair, 'interactionMemory.maxEntriesPerPair')
  if (config.evictionPolicy !== 'fifo' && config.evictionPolicy !== 'salienceRecency') {
    throw new RangeError('interactionMemory.evictionPolicy must be fifo or salienceRecency')
  }
  assertPositiveInt(config.maxAgeTicks, 'interactionMemory.maxAgeTicks')
}

export function createInteractionMemoryState(
  overrides?: Partial<InteractionMemoryConfig>,
): InteractionMemoryState {
  return {
    config: defaultInteractionMemoryConfig(overrides),
    entriesByPair: new Map(),
    nextExpiryTick: Infinity,
    totalEntries: 0,
    nextSeq: 1,
    lastTick: 0,
    evictedCount: 0,
    totalRecordedCount: 0,
  }
}

function evictionPriority(
  entry: InteractionMemoryEntry,
  currentTick: number,
  policy: InteractionEvictionPolicy,
): number {
  if (policy === 'fifo') return entry.tick
  const age = Math.max(0, currentTick - entry.tick)
  const recency = Math.pow(0.5, age / RECENCY_HALF_LIFE_TICKS)
  return entry.salience * (0.4 + 0.6 * recency)
}

function selectEvictionIndex(
  list: readonly InteractionMemoryEntry[],
  currentTick: number,
  policy: InteractionEvictionPolicy,
): number {
  if (list.length === 0) return -1
  if (policy === 'fifo') return 0
  let bestIdx = 0
  let bestEntry = list[0]!
  let bestScore = evictionPriority(bestEntry, currentTick, policy)
  for (let i = 1; i < list.length; i += 1) {
    const candidate = list[i]!
    const score = evictionPriority(candidate, currentTick, policy)
    if (
      score < bestScore - 1e-12 ||
      (Math.abs(score - bestScore) <= 1e-12 &&
        (candidate.tick < bestEntry.tick ||
          (candidate.tick === bestEntry.tick && byLexicalId(candidate.id, bestEntry.id) < 0)))
    ) {
      bestIdx = i
      bestEntry = candidate
      bestScore = score
    }
  }
  return bestIdx
}

function evictOneFromPairList(
  state: InteractionMemoryState,
  pairKey: string,
  list: InteractionMemoryEntry[],
  currentTick: number,
): boolean {
  const idx = selectEvictionIndex(list, currentTick, state.config.evictionPolicy)
  if (idx < 0) return false
  list.splice(idx, 1)
  state.totalEntries -= 1
  state.evictedCount += 1
  if (list.length === 0) state.entriesByPair.delete(pairKey)
  return true
}

function enforceObserverCap(
  state: InteractionMemoryState,
  observerId: AgentId,
  currentTick: number,
): void {
  const prefix = `${observerId}->`
  let count = 0
  for (const [key, list] of state.entriesByPair.entries()) {
    if (key.startsWith(prefix)) count += list.length
  }
  while (count > state.config.maxEntriesPerObserver) {
    let victimKey: string | null = null
    let victimIdx = -1
    let victimEntry: InteractionMemoryEntry | null = null
    let victimScore = Infinity
    for (const [key, list] of state.entriesByPair.entries()) {
      if (!key.startsWith(prefix) || list.length === 0) continue
      const idx = selectEvictionIndex(list, currentTick, state.config.evictionPolicy)
      if (idx < 0) continue
      const entry = list[idx]!
      const score = evictionPriority(entry, currentTick, state.config.evictionPolicy)
      if (
        victimEntry === null ||
        score < victimScore - 1e-12 ||
        (Math.abs(score - victimScore) <= 1e-12 &&
          (entry.tick < victimEntry.tick ||
            (entry.tick === victimEntry.tick && byLexicalId(entry.id, victimEntry.id) < 0)))
      ) {
        victimKey = key
        victimIdx = idx
        victimEntry = entry
        victimScore = score
      }
    }
    if (victimKey === null || victimIdx < 0) break
    const victimList = state.entriesByPair.get(victimKey)
    if (!victimList) break
    victimList.splice(victimIdx, 1)
    state.totalEntries -= 1
    state.evictedCount += 1
    count -= 1
    if (victimList.length === 0) state.entriesByPair.delete(victimKey)
  }
}

function enforceTotalCap(state: InteractionMemoryState, currentTick: number): void {
  while (state.totalEntries > state.config.maxTotalEntries) {
    let victimKey: string | null = null
    let victimIdx = -1
    let victimEntry: InteractionMemoryEntry | null = null
    let victimScore = Infinity
    for (const [key, list] of state.entriesByPair.entries()) {
      if (list.length === 0) continue
      const idx = selectEvictionIndex(list, currentTick, state.config.evictionPolicy)
      if (idx < 0) continue
      const entry = list[idx]!
      const score = evictionPriority(entry, currentTick, state.config.evictionPolicy)
      if (
        victimEntry === null ||
        score < victimScore - 1e-12 ||
        (Math.abs(score - victimScore) <= 1e-12 &&
          (entry.tick < victimEntry.tick ||
            (entry.tick === victimEntry.tick && byLexicalId(entry.id, victimEntry.id) < 0)))
      ) {
        victimKey = key
        victimIdx = idx
        victimEntry = entry
        victimScore = score
      }
    }
    if (victimKey === null || victimIdx < 0) break
    const victimList = state.entriesByPair.get(victimKey)
    if (!victimList) break
    victimList.splice(victimIdx, 1)
    state.totalEntries -= 1
    state.evictedCount += 1
    if (victimList.length === 0) state.entriesByPair.delete(victimKey)
  }
}

/**
 * Record one directional interaction in `observerId`'s bounded memory of
 * `counterpartId`. Never leaks into or mutates `counterpartId`'s memory.
 */
export function recordInteraction(
  state: InteractionMemoryState,
  input: RecordInteractionInput,
): InteractionMemoryEntry {
  assertNonNegativeInt(input.tick, 'interactionMemory.tick')
  if (input.observerId === input.counterpartId) {
    throw new RangeError('Interaction memory requires distinct observerId and counterpartId')
  }
  const evidenceTick = input.evidenceTick ?? null
  if (evidenceTick !== null) {
    assertNonNegativeInt(evidenceTick, 'interactionMemory.evidenceTick')
    if (evidenceTick > input.tick) {
      throw new RangeError('Interaction memory evidenceTick cannot be in the future')
    }
  }
  const salience = input.salience === undefined ? defaultSalience(input.kind) : clamp(input.salience, 0, 1)
  if (!Number.isFinite(salience)) {
    throw new RangeError('interactionMemory.salience must be finite')
  }
  const observedReliability =
    input.observedReliability === undefined || input.observedReliability === null
      ? null
      : clamp(input.observedReliability, 0, 1)
  if (observedReliability !== null && !Number.isFinite(observedReliability)) {
    throw new RangeError('interactionMemory.observedReliability must be finite')
  }
  if (input.tick >= state.nextExpiryTick) pruneInteractionMemory(state, input.tick)

  const id = `ix:${input.tick}:${state.nextSeq++}`
  const entry: InteractionMemoryEntry = {
    id,
    tick: input.tick,
    observerId: input.observerId,
    counterpartId: input.counterpartId,
    kind: input.kind,
    outcome: input.outcome,
    salience,
    subjectId: input.subjectId ?? null,
    referenceId: input.referenceId ? input.referenceId.slice(0, MAX_REF_LENGTH) : null,
    role: input.role ?? null,
    observedReliability,
    evidenceTick,
    summary: (input.summary ?? `${input.kind}:${input.outcome}`).replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_LENGTH),
  }

  const key = relationshipKey(input.observerId, input.counterpartId)
  let list = state.entriesByPair.get(key)
  if (!list) {
    list = []
    state.entriesByPair.set(key, list)
  }
  list.push(entry)
  state.nextExpiryTick = Math.min(state.nextExpiryTick, entry.tick + state.config.maxAgeTicks + 1)
  state.totalEntries += 1
  state.totalRecordedCount += 1
  if (input.tick > state.lastTick) state.lastTick = input.tick

  while (list.length > state.config.maxEntriesPerPair) {
    if (!evictOneFromPairList(state, key, list, state.lastTick)) break
  }
  enforceObserverCap(state, input.observerId, state.lastTick)
  enforceTotalCap(state, state.lastTick)

  return cloneEntry(entry)
}

function defaultSalience(kind: SocialInteractionKind): number {
  switch (kind) {
    case 'commitmentBroken':
    case 'infoContradicted':
    case 'roleFailed':
      return 0.95
    case 'commitmentFulfilled':
    case 'infoVerified':
    case 'roleFulfilled':
    case 'allianceFormed':
    case 'allianceDissolved':
    case 'allianceDeparted':
      return 0.8
    case 'negotiationAccepted':
    case 'negotiationDeclined':
    case 'negotiationCountered':
    case 'requestFulfilled':
    case 'offerFulfilled':
      return 0.65
    case 'requestAccepted':
    case 'requestDeclined':
    case 'offerAccepted':
    case 'offerDeclined':
    case 'negotiationProposed':
    case 'allianceRoleAssigned':
      return 0.55
    case 'infoReceived':
    case 'infoShared':
    case 'requestExpired':
    case 'offerExpired':
    case 'negotiationExpired':
    case 'commitmentExpired':
      return 0.45
    default:
      return 0.35
  }
}

function matchesQuery(entry: InteractionMemoryEntry, options?: InteractionQueryOptions): boolean {
  if (!options) return true
  if (options.outcome !== undefined && entry.outcome !== options.outcome) return false
  if (options.minTick !== undefined && entry.tick < options.minTick) return false
  if (options.kinds !== undefined && !options.kinds.includes(entry.kind)) return false
  return true
}

export function getInteractionsForPair(
  state: InteractionMemoryState,
  observerId: AgentId,
  counterpartId: AgentId,
  options?: InteractionQueryOptions,
): InteractionMemoryEntry[] {
  const list = state.entriesByPair.get(relationshipKey(observerId, counterpartId))
  if (!list || list.length === 0) return []
  const filtered = list.filter(e => matchesQuery(e, options))
  filtered.sort((a, b) => b.tick - a.tick || byLexicalId(b.id, a.id))
  const limited = options?.limit !== undefined ? filtered.slice(0, Math.max(0, options.limit)) : filtered
  return limited.map(cloneEntry)
}

export function getInteractionsForObserver(
  state: InteractionMemoryState,
  observerId: AgentId,
  options?: InteractionQueryOptions,
): InteractionMemoryEntry[] {
  const prefix = `${observerId}->`
  const results: InteractionMemoryEntry[] = []
  for (const [key, list] of state.entriesByPair.entries()) {
    if (!key.startsWith(prefix)) continue
    for (const entry of list) {
      if (matchesQuery(entry, options)) results.push(entry)
    }
  }
  results.sort((a, b) => b.tick - a.tick || byLexicalId(b.id, a.id))
  const limited = options?.limit !== undefined ? results.slice(0, Math.max(0, options.limit)) : results
  return limited.map(cloneEntry)
}

export function summarizeInteractionMemory(
  state: InteractionMemoryState,
  observerId: AgentId,
  counterpartId: AgentId,
  currentTick = state.lastTick,
): InteractionPairSummary {
  const list = state.entriesByPair.get(relationshipKey(observerId, counterpartId)) ?? []
  let positive = 0
  let negative = 0
  let neutral = 0
  let verifiedClues = 0
  let contradictedClues = 0
  let keptCommitments = 0
  let brokenCommitments = 0
  let acceptedArrangements = 0
  let declinedArrangements = 0
  let dissolvedArrangements = 0
  let lastInteractionTick: number | null = null
  let weightedSum = 0
  let weightTotal = 0

  for (const entry of list) {
    if (entry.outcome === 'positive') positive += 1
    else if (entry.outcome === 'negative') negative += 1
    else neutral += 1
    if (entry.kind === 'infoVerified') verifiedClues += 1
    if (entry.kind === 'infoContradicted') contradictedClues += 1
    if (entry.kind === 'commitmentFulfilled' || entry.kind === 'roleFulfilled' || entry.kind === 'requestFulfilled' || entry.kind === 'offerFulfilled') {
      keptCommitments += 1
    }
    if (entry.kind === 'commitmentBroken' || entry.kind === 'roleFailed') brokenCommitments += 1
    if (entry.kind === 'negotiationAccepted' || entry.kind === 'allianceFormed') acceptedArrangements += 1
    if (entry.kind === 'negotiationDeclined' || entry.kind === 'requestDeclined' || entry.kind === 'offerDeclined') {
      declinedArrangements += 1
    }
    if (entry.kind === 'allianceDissolved' || entry.kind === 'allianceDeparted') dissolvedArrangements += 1
    if (lastInteractionTick === null || entry.tick > lastInteractionTick) lastInteractionTick = entry.tick
    const age = Math.max(0, currentTick - entry.tick)
    const w = Math.pow(0.5, age / RECENCY_HALF_LIFE_TICKS) * Math.max(0.1, entry.salience)
    const sign = entry.outcome === 'positive' ? 1 : entry.outcome === 'negative' ? -1 : 0
    weightedSum += sign * w
    weightTotal += w
  }

  return {
    observerId,
    counterpartId,
    total: list.length,
    positive,
    negative,
    neutral,
    verifiedClues,
    contradictedClues,
    keptCommitments,
    brokenCommitments,
    acceptedArrangements,
    declinedArrangements,
    dissolvedArrangements,
    lastInteractionTick,
    recencyWeightedScore: weightTotal > 0 ? clamp(weightedSum / weightTotal, -1, 1) : 0,
  }
}

export function pruneInteractionMemory(state: InteractionMemoryState, currentTick: number): number {
  assertNonNegativeInt(currentTick, 'interactionMemory.currentTick')
  if (currentTick < state.nextExpiryTick) {
    if (currentTick > state.lastTick) state.lastTick = currentTick
    return 0
  }
  const cutoff = currentTick - state.config.maxAgeTicks
  state.nextExpiryTick = Infinity
  let removed = 0
  for (const [key, list] of state.entriesByPair.entries()) {
    const kept = list.filter(entry => entry.tick >= cutoff)
    for (const entry of kept) {
      state.nextExpiryTick = Math.min(state.nextExpiryTick, entry.tick + state.config.maxAgeTicks + 1)
    }
    const delta = list.length - kept.length
    if (delta > 0) {
      removed += delta
      state.totalEntries -= delta
      state.evictedCount += delta
      if (kept.length === 0) state.entriesByPair.delete(key)
      else state.entriesByPair.set(key, kept)
    }
  }
  if (currentTick > state.lastTick) state.lastTick = currentTick
  return removed
}

export function serializeInteractionMemory(
  state: InteractionMemoryState,
): SerializedInteractionMemoryState {
  const entries: InteractionMemoryEntry[] = []
  const keys = [...state.entriesByPair.keys()].sort(byLexicalId)
  for (const key of keys) {
    const list = state.entriesByPair.get(key)
    if (!list) continue
    for (const entry of list) entries.push(cloneEntry(entry))
  }
  entries.sort((a, b) => a.tick - b.tick || byLexicalId(a.id, b.id))
  return {
    config: { ...state.config },
    entries,
    nextSeq: state.nextSeq,
    lastTick: state.lastTick,
    evictedCount: state.evictedCount,
    totalRecordedCount: state.totalRecordedCount,
  }
}

export function restoreInteractionMemory(
  data: SerializedInteractionMemoryState,
): InteractionMemoryState {
  const config = defaultInteractionMemoryConfig(data.config)
  const state: InteractionMemoryState = {
    config,
    entriesByPair: new Map(),
    nextExpiryTick: Infinity,
    totalEntries: 0,
    nextSeq: Math.max(1, Math.floor(data.nextSeq)),
    lastTick: Math.max(0, Math.floor(data.lastTick)),
    evictedCount: Math.max(0, Math.floor(data.evictedCount)),
    totalRecordedCount: Math.max(0, Math.floor(data.totalRecordedCount)),
  }
  for (const raw of data.entries) {
    if (raw.observerId === raw.counterpartId) {
      throw new RangeError('Serialized interaction memory requires distinct agents')
    }
    const key = relationshipKey(raw.observerId, raw.counterpartId)
    let list = state.entriesByPair.get(key)
    if (!list) {
      list = []
      state.entriesByPair.set(key, list)
    }
    list.push(cloneEntry(raw))
    state.nextExpiryTick = Math.min(state.nextExpiryTick, raw.tick + config.maxAgeTicks + 1)
    state.totalEntries += 1
    while (list.length > config.maxEntriesPerPair) {
      if (!evictOneFromPairList(state, key, list, state.lastTick)) break
    }
  }
  const observers = new Set<AgentId>()
  for (const key of state.entriesByPair.keys()) {
    const arrow = key.indexOf('->')
    if (arrow > 0) observers.add(key.slice(0, arrow) as AgentId)
  }
  for (const observerId of [...observers].sort(byLexicalId)) {
    enforceObserverCap(state, observerId, state.lastTick)
  }
  enforceTotalCap(state, state.lastTick)
  return state
}
