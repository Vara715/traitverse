import type { AgentId, ObjectId } from '@traitverse/schema/index'
import { clamp } from '../../physics/movement'
import type { Point } from '../../physics/movement'
import { byLexicalId, clonePoint, cloneWorldObject } from '../../perception/authoritative'
import type { ObservationReportInput, SensorConfig } from '../../perception/types'
import { integrateReport } from '../beliefs/store'
import type { BeliefState } from '../beliefs/types'
import type {
  ClueDeliveryLike,
  ClueIntegrationOutcome,
  CluePayload,
  ClueProvenance,
  ClueRejectionReason,
  CoordinationNoteKind,
  SerializedSharedMemoryScope,
  SerializedSharedMemoryState,
  SharedBeliefEntry,
  SharedBeliefInputsView,
  SharedCoordinationNote,
  SharedMemoryConfig,
  SharedMemoryScope,
  SharedMemoryState,
} from './types'

const MAX_NOTE_SUMMARY_LEN = 120

export function defaultSharedMemoryConfig(overrides?: Partial<SharedMemoryConfig>): SharedMemoryConfig {
  const config: SharedMemoryConfig = {
    maxScopes: 32,
    maxEntriesPerScope: 64,
    maxNotesPerScope: 32,
    maxProvenancePerAgent: 64,
    defaultEntryTtlTicks: 180,
    defaultNoteTtlTicks: 60,
    maxClueHops: 2,
    maxClueAgeTicks: 240,
    trustWeightFloor: 0.1,
    trustWeightCeiling: 1,
    minDeliveredConfidence: 0.02,
    ...overrides,
  }
  validateSharedMemoryConfig(config)
  return config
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

function assertUnit(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be finite and within [0, 1]`)
  }
}

export function validateSharedMemoryConfig(config: SharedMemoryConfig): void {
  assertPositiveInt(config.maxScopes, 'maxScopes')
  assertPositiveInt(config.maxEntriesPerScope, 'maxEntriesPerScope')
  assertPositiveInt(config.maxNotesPerScope, 'maxNotesPerScope')
  assertPositiveInt(config.maxProvenancePerAgent, 'maxProvenancePerAgent')
  assertPositiveInt(config.defaultEntryTtlTicks, 'defaultEntryTtlTicks')
  assertPositiveInt(config.defaultNoteTtlTicks, 'defaultNoteTtlTicks')
  assertNonNegativeInt(config.maxClueHops, 'maxClueHops')
  assertPositiveInt(config.maxClueAgeTicks, 'maxClueAgeTicks')
  assertUnit(config.trustWeightFloor, 'trustWeightFloor')
  assertUnit(config.trustWeightCeiling, 'trustWeightCeiling')
  if (config.trustWeightFloor > config.trustWeightCeiling) {
    throw new RangeError('trustWeightFloor must not exceed trustWeightCeiling')
  }
  assertUnit(config.minDeliveredConfidence, 'minDeliveredConfidence')
}

export function createSharedMemoryState(overrides?: Partial<SharedMemoryConfig>): SharedMemoryState {
  return {
    config: defaultSharedMemoryConfig(overrides),
    scopes: new Map(),
    provenanceByAgent: new Map(),
    nextEntrySeq: 1,
    nextNoteSeq: 1,
    lastUpdateTick: 0,
  }
}

function cloneCluePayload(clue: CluePayload): CluePayload {
  return {
    subject: clue.subject,
    position: clonePoint(clue.position),
    observedTick: clue.observedTick,
    confidence: clue.confidence,
    source: clue.source,
    originAgentId: clue.originAgentId,
    hops: clue.hops,
    ...(clue.object !== undefined ? { object: cloneWorldObject(clue.object) } : {}),
  }
}

function cloneProvenance(p: ClueProvenance): ClueProvenance {
  return { ...p }
}

function cloneSharedBeliefEntry(entry: SharedBeliefEntry): SharedBeliefEntry {
  return {
    ...entry,
    position: clonePoint(entry.position),
    ...(entry.object !== undefined ? { object: cloneWorldObject(entry.object) } : {}),
    provenance: cloneProvenance(entry.provenance),
  }
}

function cloneNote(note: SharedCoordinationNote): SharedCoordinationNote {
  return {
    ...note,
    position: note.position ? clonePoint(note.position) : null,
  }
}

function isValidPoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0
}

/**
 * Extract a strictly belief-sourced clue payload from an agent's own belief
 * memory. Never accesses authoritative world state or hidden objectives.
 */
export function buildCluePayloadFromBelief(
  beliefState: BeliefState,
  subject: ObjectId | AgentId,
  currentTick: number,
  options?: {
    readonly minConfidence?: number | undefined
    readonly priorProvenance?: ClueProvenance | undefined
    readonly maxClueHops?: number | undefined
  },
): CluePayload | null {
  const minConf = options?.minConfidence ?? beliefState.config.forgetThreshold
  const maxHops = options?.maxClueHops ?? 2

  if (subject.startsWith('object:')) {
    const entry = beliefState.objects.get(subject as ObjectId)
    if (!entry || entry.status === 'removed' || entry.confidence < minConf) return null
    if (entry.observation.tick > currentTick) return null
    const source = entry.observation.source
    const isReport = source.type === 'report'
    const originAgentId = isReport
      ? (options?.priorProvenance?.originAgentId ?? source.from)
      : beliefState.agentId
    const hops = isReport ? (options?.priorProvenance?.hops ?? 0) + 1 : 0
    if (hops > maxHops) return null
    return {
      subject: entry.subject,
      position: clonePoint(entry.observation.position),
      observedTick: entry.observation.tick,
      confidence: clamp(entry.confidence, 0, 1),
      source: isReport ? 'report' : 'sight',
      originAgentId,
      hops,
      object: cloneWorldObject(entry.object),
    }
  }

  const entry = beliefState.agents.get(subject as AgentId)
  if (!entry || entry.status === 'removed' || entry.confidence < minConf) return null
  if (entry.observation.tick > currentTick) return null
  const source = entry.observation.source
  const isReport = source.type === 'report'
  const originAgentId = isReport
    ? (options?.priorProvenance?.originAgentId ?? source.from)
    : beliefState.agentId
  const hops = isReport ? (options?.priorProvenance?.hops ?? 0) + 1 : 0
  if (hops > maxHops) return null
  return {
    subject: entry.subject,
    position: clonePoint(entry.observation.position),
    observedTick: entry.observation.tick,
    confidence: clamp(entry.confidence, 0, 1),
    source: isReport ? 'report' : 'sight',
    originAgentId,
    hops,
  }
}

export function validateClueDelivery(
  delivery: ClueDeliveryLike,
  recipientId: AgentId,
  currentTick: number,
  config: SharedMemoryConfig,
  trustFactor: number,
): { ok: true; scaledConfidence: number; effectiveTrust: number } | { ok: false; reason: ClueRejectionReason; effectiveTrust: number } {
  const effectiveTrust = clamp(
    Number.isFinite(trustFactor) ? trustFactor : config.trustWeightFloor,
    config.trustWeightFloor,
    config.trustWeightCeiling,
  )
  const { clue } = delivery
  if (delivery.from === recipientId) return { ok: false, reason: 'selfSender', effectiveTrust }
  if (clue.originAgentId === recipientId) return { ok: false, reason: 'selfOrigin', effectiveTrust }
  if (
    !Number.isInteger(delivery.sentTick) ||
    !Number.isInteger(delivery.deliveredTick) ||
    !Number.isInteger(clue.observedTick) ||
    delivery.sentTick < 0 ||
    delivery.deliveredTick < delivery.sentTick ||
    delivery.deliveredTick > currentTick ||
    clue.observedTick < 0 ||
    clue.observedTick > delivery.sentTick
  ) {
    return { ok: false, reason: 'invalidTick', effectiveTrust }
  }
  if (currentTick - clue.observedTick > config.maxClueAgeTicks) {
    return { ok: false, reason: 'staleClue', effectiveTrust }
  }
  if (!Number.isInteger(clue.hops) || clue.hops < 0 || clue.hops > config.maxClueHops) {
    return { ok: false, reason: 'maxHopsExceeded', effectiveTrust }
  }
  if (!isValidPoint(clue.position)) {
    return { ok: false, reason: 'invalidPosition', effectiveTrust }
  }
  if (!Number.isFinite(clue.confidence) || clue.confidence <= 0 || clue.confidence > 1) {
    return { ok: false, reason: 'invalidConfidence', effectiveTrust }
  }
  if (effectiveTrust <= 0) {
    return { ok: false, reason: 'untrusted', effectiveTrust }
  }
  const hopDecay = Math.pow(0.85, clue.hops)
  const scaledConfidence = clamp(clue.confidence * effectiveTrust * hopDecay, 0, 1)
  if (scaledConfidence < config.minDeliveredConfidence) {
    return { ok: false, reason: 'untrusted', effectiveTrust }
  }
  return { ok: true, scaledConfidence, effectiveTrust }
}

/**
 * Convert a validated delivered clue into an `ObservationReportInput` ready for
 * the per-agent belief store. Uses the direct sender as `from` so V1
 * `ObservationSchema` provenance remains valid while `ClueProvenance` retains
 * the full origin and hop chain.
 */
export function clueToObservationReport(
  delivery: ClueDeliveryLike,
  scaledConfidence: number,
): ObservationReportInput {
  return {
    from: delivery.from,
    subject: delivery.clue.subject,
    position: clonePoint(delivery.clue.position),
    tick: delivery.clue.observedTick,
    confidence: clamp(scaledConfidence, 0, 1),
    ...(delivery.clue.object !== undefined ? { object: cloneWorldObject(delivery.clue.object) } : {}),
  }
}

export function appendClueProvenance(
  shared: SharedMemoryState | undefined,
  provenance: ClueProvenance,
): void {
  if (!shared) return
  let list = shared.provenanceByAgent.get(provenance.recipientId)
  if (!list) {
    list = []
    shared.provenanceByAgent.set(provenance.recipientId, list)
  }
  list.push(cloneProvenance(provenance))
  if (list.length > shared.config.maxProvenancePerAgent) {
    list.splice(0, list.length - shared.config.maxProvenancePerAgent)
  }
}

/**
 * Integrate a delivered clue message into the recipient's `BeliefState` as a
 * sourced report observation, recording full delivery provenance in optional
 * `SharedMemoryState`.
 */
export function integrateClueIntoBeliefs(
  beliefState: BeliefState,
  delivery: ClueDeliveryLike,
  currentTick: number,
  sensorConfig: SensorConfig,
  options?: {
    readonly trustFactor?: number | undefined
    readonly sharedMemory?: SharedMemoryState | undefined
    readonly scopeId?: string | undefined
  },
): ClueIntegrationOutcome {
  const shared = options?.sharedMemory
  const config = shared?.config ?? defaultSharedMemoryConfig()
  const trustFactor = options?.trustFactor ?? 0.5
  const validation = validateClueDelivery(delivery, beliefState.agentId, currentTick, config, trustFactor)

  if (!validation.ok) {
    const provenance: ClueProvenance = {
      messageId: delivery.id,
      directFrom: delivery.from,
      recipientId: beliefState.agentId,
      originAgentId: delivery.clue.originAgentId,
      subject: delivery.clue.subject,
      hops: delivery.clue.hops,
      sentTick: delivery.sentTick,
      deliveredTick: delivery.deliveredTick,
      observedTick: delivery.clue.observedTick,
      distanceAtSend: delivery.distanceAtSend,
      rawConfidence: Number.isFinite(delivery.clue.confidence) ? clamp(delivery.clue.confidence, 0, 1) : 0,
      effectiveTrust: validation.effectiveTrust,
      scaledConfidence: 0,
      applied: false,
      contradicted: false,
      rejectionReason: validation.reason,
    }
    appendClueProvenance(shared, provenance)
    return {
      integrated: false,
      provenance,
      updatedSubjects: [],
      contradictionCount: 0,
      geometryRevisionChanged: false,
      rejectionReason: validation.reason,
    }
  }

  const report = clueToObservationReport(delivery, validation.scaledConfidence)
  const beliefResult = integrateReport(beliefState, report, currentTick, sensorConfig)
  const applied = beliefResult.updatedSubjects.length > 0 || beliefResult.contradictionCount > 0
  const rejectionReason: ClueRejectionReason | null = applied ? null : 'beliefRejected'

  const provenance: ClueProvenance = {
    messageId: delivery.id,
    directFrom: delivery.from,
    recipientId: beliefState.agentId,
    originAgentId: delivery.clue.originAgentId,
    subject: delivery.clue.subject,
    hops: delivery.clue.hops,
    sentTick: delivery.sentTick,
    deliveredTick: delivery.deliveredTick,
    observedTick: delivery.clue.observedTick,
    distanceAtSend: delivery.distanceAtSend,
    rawConfidence: clamp(delivery.clue.confidence, 0, 1),
    effectiveTrust: validation.effectiveTrust,
    scaledConfidence: validation.scaledConfidence,
    applied,
    contradicted: beliefResult.contradictionCount > 0,
    rejectionReason,
  }
  appendClueProvenance(shared, provenance)

  if (shared && options?.scopeId && applied) {
    recordSharedBelief(shared, options.scopeId, delivery.from, currentTick, cloneCluePayload(delivery.clue), provenance)
  }

  return {
    integrated: applied,
    provenance,
    updatedSubjects: beliefResult.updatedSubjects,
    contradictionCount: beliefResult.contradictionCount,
    geometryRevisionChanged: beliefResult.geometryRevisionChanged,
    rejectionReason,
  }
}

function pruneScopes(state: SharedMemoryState): void {
  if (state.scopes.size <= state.config.maxScopes) return
  const sorted = [...state.scopes.values()].sort((a, b) =>
    a.lastUpdateTick - b.lastUpdateTick || byLexicalId(a.scopeId, b.scopeId))
  const removeCount = state.scopes.size - state.config.maxScopes
  for (let i = 0; i < removeCount; i++) {
    const scope = sorted[i]
    if (scope) state.scopes.delete(scope.scopeId)
  }
}

export function ensureSharedScope(
  state: SharedMemoryState,
  scopeId: string,
  memberIds: readonly AgentId[],
  tick: number,
): SharedMemoryScope {
  let scope = state.scopes.get(scopeId)
  if (!scope) {
    scope = {
      scopeId,
      memberIds: new Set(memberIds),
      beliefs: new Map(),
      notes: new Map(),
      lastUpdateTick: tick,
    }
    state.scopes.set(scopeId, scope)
    pruneScopes(state)
  } else {
    for (const id of memberIds) scope.memberIds.add(id)
    scope.lastUpdateTick = Math.max(scope.lastUpdateTick, tick)
  }
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  return scope
}

export function removeMemberFromScope(
  state: SharedMemoryState,
  scopeId: string,
  agentId: AgentId,
  tick: number,
): boolean {
  const scope = state.scopes.get(scopeId)
  if (!scope || !scope.memberIds.has(agentId)) return false
  scope.memberIds.delete(agentId)
  for (const [noteId, note] of scope.notes.entries()) {
    if (note.authorId === agentId) scope.notes.delete(noteId)
  }
  scope.lastUpdateTick = Math.max(scope.lastUpdateTick, tick)
  if (scope.memberIds.size === 0) state.scopes.delete(scopeId)
  return true
}

export function deleteSharedScope(state: SharedMemoryState, scopeId: string): boolean {
  return state.scopes.delete(scopeId)
}

export function recordSharedBelief(
  state: SharedMemoryState,
  scopeId: string,
  sharedBy: AgentId,
  currentTick: number,
  clue: CluePayload,
  provenance: ClueProvenance,
  ttlTicks?: number,
): SharedBeliefEntry | null {
  const scope = state.scopes.get(scopeId)
  if (!scope || !scope.memberIds.has(sharedBy)) return null
  const safeTtl = Math.max(1, Math.floor(ttlTicks ?? state.config.defaultEntryTtlTicks))
  const existing = scope.beliefs.get(clue.subject)
  if (
    existing &&
    existing.observedTick > clue.observedTick &&
    existing.expiresAtTick > currentTick &&
    existing.confidence >= provenance.scaledConfidence
  ) {
    return null
  }
  const entry: SharedBeliefEntry = {
    id: `sb:${scopeId}:${state.nextEntrySeq++}`,
    scopeId,
    subject: clue.subject,
    position: clonePoint(clue.position),
    observedTick: clue.observedTick,
    sharedTick: currentTick,
    expiresAtTick: currentTick + safeTtl,
    confidence: clamp(provenance.scaledConfidence, 0, 1),
    ...(clue.object !== undefined ? { object: cloneWorldObject(clue.object) } : {}),
    sharedBy,
    provenance: cloneProvenance(provenance),
  }
  scope.beliefs.set(clue.subject, entry)
  scope.lastUpdateTick = Math.max(scope.lastUpdateTick, currentTick)
  if (scope.beliefs.size > state.config.maxEntriesPerScope) {
    const oldest = [...scope.beliefs.values()].sort((a, b) =>
      a.sharedTick - b.sharedTick ||
      a.confidence - b.confidence ||
      byLexicalId(a.subject, b.subject))
    const removeCount = scope.beliefs.size - state.config.maxEntriesPerScope
    for (let i = 0; i < removeCount; i++) {
      const item = oldest[i]
      if (item) scope.beliefs.delete(item.subject)
    }
  }
  if (currentTick > state.lastUpdateTick) state.lastUpdateTick = currentTick
  return cloneSharedBeliefEntry(entry)
}

export function postCoordinationNote(
  state: SharedMemoryState,
  scopeId: string,
  authorId: AgentId,
  kind: CoordinationNoteKind,
  tick: number,
  options?: {
    readonly subject?: ObjectId | AgentId | null | undefined
    readonly position?: Point | null | undefined
    readonly commitmentId?: string | null | undefined
    readonly summary?: string | undefined
    readonly ttlTicks?: number | undefined
  },
): SharedCoordinationNote | null {
  const scope = state.scopes.get(scopeId)
  if (!scope || !scope.memberIds.has(authorId)) return null
  const safeTtl = Math.max(1, Math.floor(options?.ttlTicks ?? state.config.defaultNoteTtlTicks))
  const note: SharedCoordinationNote = {
    id: `note:${scopeId}:${state.nextNoteSeq++}`,
    scopeId,
    authorId,
    kind,
    subject: options?.subject ?? null,
    position: options?.position ? clonePoint(options.position) : null,
    commitmentId: options?.commitmentId ?? null,
    summary: (options?.summary ?? kind).slice(0, MAX_NOTE_SUMMARY_LEN),
    createdTick: tick,
    expiresAtTick: tick + safeTtl,
  }
  scope.notes.set(note.id, note)
  scope.lastUpdateTick = Math.max(scope.lastUpdateTick, tick)
  if (scope.notes.size > state.config.maxNotesPerScope) {
    const oldest = [...scope.notes.values()].sort((a, b) =>
      a.createdTick - b.createdTick || byLexicalId(a.id, b.id))
    const removeCount = scope.notes.size - state.config.maxNotesPerScope
    for (let i = 0; i < removeCount; i++) {
      const item = oldest[i]
      if (item) scope.notes.delete(item.id)
    }
  }
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  return cloneNote(note)
}

export function clearCoordinationNotesForCommitment(
  state: SharedMemoryState,
  commitmentId: string,
): number {
  let removed = 0
  for (const scope of state.scopes.values()) {
    for (const [id, note] of scope.notes.entries()) {
      if (note.commitmentId === commitmentId) {
        scope.notes.delete(id)
        removed += 1
      }
    }
  }
  return removed
}

export function decaySharedMemory(state: SharedMemoryState, tick: number): { expiredBeliefs: number; expiredNotes: number } {
  let expiredBeliefs = 0
  let expiredNotes = 0
  for (const scope of state.scopes.values()) {
    for (const [subject, entry] of scope.beliefs.entries()) {
      if (tick >= entry.expiresAtTick) {
        scope.beliefs.delete(subject)
        expiredBeliefs += 1
      }
    }
    for (const [id, note] of scope.notes.entries()) {
      if (tick >= note.expiresAtTick) {
        scope.notes.delete(id)
        expiredNotes += 1
      }
    }
  }
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  return { expiredBeliefs, expiredNotes }
}

/**
 * Retrieve shared beliefs strictly if `agentId` is an active member of `scopeId`.
 */
export function getSharedBeliefs(
  state: SharedMemoryState,
  scopeId: string,
  agentId: AgentId,
  tick: number,
): SharedBeliefEntry[] {
  const scope = state.scopes.get(scopeId)
  if (!scope || !scope.memberIds.has(agentId)) return []
  return [...scope.beliefs.values()]
    .filter(e => e.expiresAtTick > tick)
    .sort((a, b) =>
      b.observedTick - a.observedTick ||
      b.confidence - a.confidence ||
      byLexicalId(a.subject, b.subject))
    .map(cloneSharedBeliefEntry)
}

/**
 * Retrieve active coordination notes strictly if `agentId` is an active member of `scopeId`.
 */
export function getActiveCoordinationNotes(
  state: SharedMemoryState,
  scopeId: string,
  agentId: AgentId,
  tick: number,
): SharedCoordinationNote[] {
  const scope = state.scopes.get(scopeId)
  if (!scope || !scope.memberIds.has(agentId)) return []
  return [...scope.notes.values()]
    .filter(n => n.expiresAtTick > tick)
    .sort((a, b) => b.createdTick - a.createdTick || byLexicalId(a.id, b.id))
    .map(cloneNote)
}

export function getClueProvenanceForAgent(
  state: SharedMemoryState,
  agentId: AgentId,
): ClueProvenance[] {
  const list = state.provenanceByAgent.get(agentId)
  if (!list) return []
  return list.map(cloneProvenance)
}

/**
 * Aggregate strictly scoped shared memory inputs for an agent's decision cycle.
 * Non-member scopes are never exposed.
 */
export function getBeliefInputsForAgent(
  state: SharedMemoryState,
  agentId: AgentId,
  tick: number,
): SharedBeliefInputsView {
  const sharedBeliefs: SharedBeliefEntry[] = []
  const activeNotes: SharedCoordinationNote[] = []
  const scopeIds = [...state.scopes.keys()].sort(byLexicalId)
  for (const scopeId of scopeIds) {
    const scope = state.scopes.get(scopeId)
    if (!scope || !scope.memberIds.has(agentId)) continue
    for (const entry of scope.beliefs.values()) {
      if (entry.expiresAtTick > tick) sharedBeliefs.push(cloneSharedBeliefEntry(entry))
    }
    for (const note of scope.notes.values()) {
      if (note.expiresAtTick > tick) activeNotes.push(cloneNote(note))
    }
  }
  sharedBeliefs.sort((a, b) =>
    b.observedTick - a.observedTick ||
    b.confidence - a.confidence ||
    byLexicalId(a.subject, b.subject))
  activeNotes.sort((a, b) => b.createdTick - a.createdTick || byLexicalId(a.id, b.id))
  return {
    agentId,
    tick,
    recentClues: getClueProvenanceForAgent(state, agentId),
    sharedBeliefs,
    activeNotes,
  }
}

export function serializeSharedMemoryState(state: SharedMemoryState): SerializedSharedMemoryState {
  const scopes: SerializedSharedMemoryScope[] = [...state.scopes.values()]
    .sort((a, b) => byLexicalId(a.scopeId, b.scopeId))
    .map(scope => ({
      scopeId: scope.scopeId,
      memberIds: [...scope.memberIds].sort(byLexicalId),
      beliefs: [...scope.beliefs.values()]
        .sort((a, b) => byLexicalId(a.subject, b.subject))
        .map(cloneSharedBeliefEntry),
      notes: [...scope.notes.values()]
        .sort((a, b) => byLexicalId(a.id, b.id))
        .map(cloneNote),
      lastUpdateTick: scope.lastUpdateTick,
    }))
  const provenanceByAgent = [...state.provenanceByAgent.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([agentId, entries]) => ({ agentId, entries: entries.map(cloneProvenance) }))
  return {
    config: { ...state.config },
    scopes,
    provenanceByAgent,
    nextEntrySeq: state.nextEntrySeq,
    nextNoteSeq: state.nextNoteSeq,
    lastUpdateTick: state.lastUpdateTick,
  }
}

export function restoreSharedMemoryState(data: SerializedSharedMemoryState): SharedMemoryState {
  const config = defaultSharedMemoryConfig(data.config)
  const scopes = new Map<string, SharedMemoryScope>()
  for (const s of data.scopes) {
    const beliefs = new Map<ObjectId | AgentId, SharedBeliefEntry>()
    for (const b of s.beliefs) beliefs.set(b.subject, cloneSharedBeliefEntry(b))
    const notes = new Map<string, SharedCoordinationNote>()
    for (const n of s.notes) notes.set(n.id, cloneNote(n))
    scopes.set(s.scopeId, {
      scopeId: s.scopeId,
      memberIds: new Set(s.memberIds),
      beliefs,
      notes,
      lastUpdateTick: s.lastUpdateTick,
    })
  }
  const provenanceByAgent = new Map<AgentId, ClueProvenance[]>()
  for (const item of data.provenanceByAgent) {
    provenanceByAgent.set(item.agentId, item.entries.map(cloneProvenance))
  }
  return {
    config,
    scopes,
    provenanceByAgent,
    nextEntrySeq: data.nextEntrySeq,
    nextNoteSeq: data.nextNoteSeq,
    lastUpdateTick: data.lastUpdateTick,
  }
}
