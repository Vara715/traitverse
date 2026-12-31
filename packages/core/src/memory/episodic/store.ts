import { AgentIdSchema, ContentIdSchema, LIMITS, ObjectIdSchema, RunIdSchema } from '@traitverse/schema/index'
import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import { DEFAULT_CAPABILITY_VALUE, assertFinite, assertUnit, clamp, clampUnit, normalizeZero } from '../../personality/state'
import type { Point } from '../../physics/movement'
import {
  EPISODE_DECAY_MODES,
  EPISODE_EVICTION_POLICIES,
  EPISODE_KINDS,
  EPISODE_OUTCOMES,
  EPISODE_SOURCES,
  EPISODIC_MEMORY_LIMITS,
} from './types'
import type {
  CreateEpisodicMemoryOptions,
  Episode,
  EpisodeDecayMode,
  EpisodeEvidenceRef,
  EpisodeEvictionPolicy,
  EpisodeKind,
  EpisodeOutcome,
  EpisodeQuery,
  EpisodeSource,
  EpisodicMemoryConfig,
  EpisodicMemoryEvent,
  EpisodicMemorySnapshot,
  EpisodicMemoryState,
  EpisodicMemorySummary,
  RecordEpisodeInput,
  RecordEpisodeResult,
  SerializedEpisodicMemory,
} from './types'

const KIND_SET = new Set<string>(EPISODE_KINDS)
const OUTCOME_SET = new Set<string>(EPISODE_OUTCOMES)
const SOURCE_SET = new Set<string>(EPISODE_SOURCES)
const DECAY_MODE_SET = new Set<string>(EPISODE_DECAY_MODES)
const EVICTION_POLICY_SET = new Set<string>(EPISODE_EVICTION_POLICIES)
const TAG_PATTERN = /^[a-z][a-z0-9_-]*$/
const CONTEXT_KEY_PATTERN = /^[a-zA-Z0-9._:=|/-]+$/

function assertTick(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > LIMITS.tick) {
    throw new RangeError(`${label} must be an integer within [0, ${LIMITS.tick}], received ${String(value)}`)
  }
  return value
}

function assertPositiveInt(value: number, label: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${label} must be an integer within [1, ${max}], received ${String(value)}`)
  }
  return value
}

function validateEnum<T extends string>(value: string, allowed: ReadonlySet<string>, label: string): T {
  if (!allowed.has(value)) {
    throw new RangeError(`Invalid ${label}: ${value}`)
  }
  return value as T
}

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function clonePoint(point: Point | null): Point | null {
  if (point === null) return null
  return Object.freeze({ x: normalizeZero(point.x), y: normalizeZero(point.y) })
}

function validatePoint(point: Point | null | undefined, label: string): Point | null {
  if (point === null || point === undefined) return null
  const x = assertFinite(point.x, `${label}.x`)
  const y = assertFinite(point.y, `${label}.y`)
  if (x < 0 || x > LIMITS.worldExtent || y < 0 || y > LIMITS.worldExtent) {
    throw new RangeError(`${label} must stay within [0, ${LIMITS.worldExtent}]`)
  }
  return Object.freeze({ x, y })
}

function validateSubjectId(subjectId: ObjectId | AgentId | null | undefined): ObjectId | AgentId | null {
  if (subjectId === null || subjectId === undefined) return null
  if (ObjectIdSchema.safeParse(subjectId).success) return subjectId
  if (AgentIdSchema.safeParse(subjectId).success) return subjectId
  throw new RangeError(`Invalid episode subjectId: ${subjectId}`)
}

function sanitizeDetail(detail: string | undefined): string {
  const trimmed = (detail ?? '').trim()
  if (trimmed.length > EPISODIC_MEMORY_LIMITS.maxDetailLength) {
    return trimmed.slice(0, EPISODIC_MEMORY_LIMITS.maxDetailLength)
  }
  return trimmed
}

export function canonicalizeContextKey(contextKey?: string): string {
  if (contextKey === undefined) return 'default'
  const trimmed = contextKey.trim()
  if (trimmed.length === 0) return 'default'
  if (trimmed.length > EPISODIC_MEMORY_LIMITS.maxContextKeyLength) {
    throw new RangeError(
      `Episode contextKey exceeds ${EPISODIC_MEMORY_LIMITS.maxContextKeyLength} characters`,
    )
  }
  if (!CONTEXT_KEY_PATTERN.test(trimmed)) {
    throw new RangeError(`Invalid episode contextKey characters: ${trimmed}`)
  }
  return trimmed
}

export function canonicalizeEpisodeTags(tags?: readonly string[]): readonly string[] {
  if (!tags || tags.length === 0) return Object.freeze([])
  const unique = new Set<string>()
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase()
    if (tag.length === 0 || tag.length > EPISODIC_MEMORY_LIMITS.maxTagLength || !TAG_PATTERN.test(tag)) {
      throw new RangeError(`Invalid episode tag: ${raw}`)
    }
    unique.add(tag)
    if (unique.size > EPISODIC_MEMORY_LIMITS.maxTagsPerEpisode) {
      throw new RangeError(
        `Episode exceeds maximum of ${EPISODIC_MEMORY_LIMITS.maxTagsPerEpisode} unique tags`,
      )
    }
  }
  return Object.freeze([...unique].sort(byLexical))
}

function freezeEvidenceRef(ref?: Partial<EpisodeEvidenceRef>): EpisodeEvidenceRef {
  const decisionTick = ref?.decisionTick === undefined || ref.decisionTick === null
    ? null
    : assertTick(ref.decisionTick, 'evidenceRef.decisionTick')
  const eventSequence = ref?.eventSequence === undefined || ref.eventSequence === null
    ? null
    : assertPositiveInt(ref.eventSequence, 'evidenceRef.eventSequence', LIMITS.tick)
  const rawDetail = ref?.detail === undefined || ref.detail === null ? null : sanitizeDetail(ref.detail)
  const detail = rawDetail && rawDetail.length > 0 ? rawDetail : null
  return Object.freeze({ decisionTick, eventSequence, detail })
}

function cloneEpisode(episode: Episode, overrides?: Partial<Episode>): Episode {
  const next: Episode = {
    id: overrides?.id ?? episode.id,
    runId: overrides?.runId ?? episode.runId,
    agentId: overrides?.agentId ?? episode.agentId,
    tick: overrides?.tick ?? episode.tick,
    sequence: overrides?.sequence ?? episode.sequence,
    kind: overrides?.kind ?? episode.kind,
    contextKey: overrides?.contextKey ?? episode.contextKey,
    actionId: overrides?.actionId !== undefined ? overrides.actionId : episode.actionId,
    subjectId: overrides?.subjectId !== undefined ? overrides.subjectId : episode.subjectId,
    counterpartAgentId:
      overrides?.counterpartAgentId !== undefined ? overrides.counterpartAgentId : episode.counterpartAgentId,
    position: clonePoint(overrides?.position !== undefined ? overrides.position : episode.position),
    outcome: overrides?.outcome ?? episode.outcome,
    reward: normalizeZero(overrides?.reward ?? episode.reward),
    salience: normalizeZero(overrides?.salience ?? episode.salience),
    initialConfidence: normalizeZero(overrides?.initialConfidence ?? episode.initialConfidence),
    confidence: normalizeZero(overrides?.confidence ?? episode.confidence),
    lastDecayTick: overrides?.lastDecayTick ?? episode.lastDecayTick,
    tags: Object.freeze([...(overrides?.tags ?? episode.tags)]),
    source: overrides?.source ?? episode.source,
    evidenceRef: Object.freeze({ ...(overrides?.evidenceRef ?? episode.evidenceRef) }),
    detail: overrides?.detail ?? episode.detail,
  }
  return Object.freeze(next)
}

export function defaultEpisodicMemoryConfig(
  overrides?: Partial<EpisodicMemoryConfig>,
): EpisodicMemoryConfig {
  const minCapacity = assertPositiveInt(
    overrides?.minCapacity ?? EPISODIC_MEMORY_LIMITS.minCapacity,
    'episodicConfig.minCapacity',
    EPISODIC_MEMORY_LIMITS.hardMaxEpisodes,
  )
  const maxCapacity = assertPositiveInt(
    overrides?.maxCapacity ?? EPISODIC_MEMORY_LIMITS.maxCapacity,
    'episodicConfig.maxCapacity',
    EPISODIC_MEMORY_LIMITS.hardMaxEpisodes,
  )
  if (minCapacity > maxCapacity) {
    throw new RangeError('episodicConfig.minCapacity must be <= maxCapacity')
  }
  const baseCapacity = assertPositiveInt(
    overrides?.baseCapacity ?? EPISODIC_MEMORY_LIMITS.defaultBaseCapacity,
    'episodicConfig.baseCapacity',
    EPISODIC_MEMORY_LIMITS.hardMaxEpisodes,
  )
  const decayMode = validateEnum<EpisodeDecayMode>(
    overrides?.decayMode ?? 'exponential',
    DECAY_MODE_SET,
    'episodicConfig.decayMode',
  )
  const halfLifeTicks = assertFinite(overrides?.halfLifeTicks ?? 600, 'episodicConfig.halfLifeTicks')
  if (halfLifeTicks <= 0) {
    throw new RangeError('episodicConfig.halfLifeTicks must be > 0')
  }
  const linearDecayPerTick = assertFinite(
    overrides?.linearDecayPerTick ?? 1 / 600,
    'episodicConfig.linearDecayPerTick',
  )
  if (linearDecayPerTick < 0 || linearDecayPerTick > 1) {
    throw new RangeError('episodicConfig.linearDecayPerTick must be within [0, 1]')
  }
  const forgetThreshold = assertUnit(overrides?.forgetThreshold ?? 0.02, 'episodicConfig.forgetThreshold')
  const evictionPolicy = validateEnum<EpisodeEvictionPolicy>(
    overrides?.evictionPolicy ?? 'salienceRecency',
    EVICTION_POLICY_SET,
    'episodicConfig.evictionPolicy',
  )
  const rewardMin = assertFinite(
    overrides?.rewardMin ?? EPISODIC_MEMORY_LIMITS.defaultRewardMin,
    'episodicConfig.rewardMin',
  )
  const rewardMax = assertFinite(
    overrides?.rewardMax ?? EPISODIC_MEMORY_LIMITS.defaultRewardMax,
    'episodicConfig.rewardMax',
  )
  if (rewardMin >= rewardMax || rewardMin < -10 || rewardMax > 10) {
    throw new RangeError('episodicConfig reward bounds must satisfy -10 <= rewardMin < rewardMax <= 10')
  }
  const maxEventBuffer = assertPositiveInt(
    overrides?.maxEventBuffer ?? EPISODIC_MEMORY_LIMITS.maxEventBuffer,
    'episodicConfig.maxEventBuffer',
    4096,
  )
  return Object.freeze({
    minCapacity,
    maxCapacity,
    baseCapacity,
    scaleByCapability: overrides?.scaleByCapability ?? true,
    decayMode,
    halfLifeTicks,
    linearDecayPerTick,
    forgetThreshold,
    evictionPolicy,
    rewardMin,
    rewardMax,
    maxEventBuffer,
  })
}

export function resolveEpisodeCapacity(
  config: EpisodicMemoryConfig,
  memoryCapacity = DEFAULT_CAPABILITY_VALUE,
): number {
  const cap = assertUnit(memoryCapacity, 'memoryCapacity')
  if (!config.scaleByCapability) {
    return Math.min(EPISODIC_MEMORY_LIMITS.hardMaxEpisodes, config.baseCapacity)
  }
  const scaled = Math.round(config.minCapacity + (config.maxCapacity - config.minCapacity) * cap)
  return Math.max(config.minCapacity, Math.min(config.maxCapacity, scaled))
}

function pushEvent(
  state: EpisodicMemoryState,
  event:
    | Omit<Extract<EpisodicMemoryEvent, { type: 'episodeRecorded' }>, 'runId' | 'agentId' | 'sequence'>
    | Omit<Extract<EpisodicMemoryEvent, { type: 'episodeEvicted' }>, 'runId' | 'agentId' | 'sequence'>
    | Omit<Extract<EpisodicMemoryEvent, { type: 'memoryCleared' }>, 'runId' | 'agentId' | 'sequence'>,
): void {
  const full = Object.freeze({
    ...event,
    runId: state.runId,
    agentId: state.agentId,
    sequence: state.nextEventSeq++,
  }) as EpisodicMemoryEvent
  state.events.push(full)
  if (state.events.length > state.config.maxEventBuffer) {
    state.events.splice(0, state.events.length - state.config.maxEventBuffer)
  }
}

function applyDecay(
  confidence: number,
  deltaTicks: number,
  config: EpisodicMemoryConfig,
): number {
  if (deltaTicks <= 0 || confidence <= 0) return clampUnit(confidence, 'episode.confidence')
  if (config.decayMode === 'linear') {
    return clampUnit(confidence - config.linearDecayPerTick * deltaTicks, 'episode.confidence')
  }
  return clampUnit(confidence * Math.pow(0.5, deltaTicks / config.halfLifeTicks), 'episode.confidence')
}

export function createEpisodicMemory(
  agentId: AgentId,
  runId: RunId,
  options?: CreateEpisodicMemoryOptions,
): EpisodicMemoryState {
  const parsedAgentId = AgentIdSchema.parse(agentId)
  const parsedRunId = RunIdSchema.parse(runId)
  const config = defaultEpisodicMemoryConfig(options?.config)
  const memoryCapacity = assertUnit(options?.memoryCapacity ?? DEFAULT_CAPABILITY_VALUE, 'memoryCapacity')
  const capacity = resolveEpisodeCapacity(config, memoryCapacity)
  return {
    runId: parsedRunId,
    agentId: parsedAgentId,
    config,
    memoryCapacity,
    capacity,
    entries: [],
    nextEpisodeSeq: 1,
    nextEventSeq: 1,
    totalRecorded: 0,
    totalEvicted: 0,
    totalDecayed: 0,
    lastUpdateTick: 0,
    events: [],
  }
}

/**
 * Decay confidence for all stored episodes deterministically to `tick`.
 * Exponential decay is idempotent across intermediate calls.
 */
export function decayEpisodicMemory(state: EpisodicMemoryState, tick: number): readonly Episode[] {
  const safeTick = assertTick(tick, 'decayTick')
  const decayed: Episode[] = []
  const retained: Episode[] = []

  for (const episode of state.entries) {
    const dt = safeTick - episode.lastDecayTick
    if (dt <= 0) {
      retained.push(episode)
      continue
    }
    const nextConfidence = applyDecay(episode.confidence, dt, state.config)
    const updated = cloneEpisode(episode, { confidence: nextConfidence, lastDecayTick: safeTick })
    if (nextConfidence < state.config.forgetThreshold) {
      decayed.push(updated)
      state.totalDecayed += 1
      pushEvent(state, {
        type: 'episodeEvicted',
        tick: safeTick,
        episodeId: updated.id,
        reason: 'decay',
      })
    } else {
      retained.push(updated)
    }
  }

  state.entries.splice(0, state.entries.length, ...retained)
  if (safeTick > state.lastUpdateTick) state.lastUpdateTick = safeTick
  return Object.freeze(decayed)
}

function selectEvictionIndex(entries: readonly Episode[], policy: EpisodeEvictionPolicy): number {
  let worstIndex = 0
  let worst = entries[0]!
  let worstScore = worst.salience * worst.confidence

  for (let i = 1; i < entries.length; i += 1) {
    const candidate = entries[i]!
    const candidateScore = candidate.salience * candidate.confidence
    const isWorse = policy === 'fifo'
      ? candidate.tick < worst.tick ||
        (candidate.tick === worst.tick && candidate.sequence < worst.sequence) ||
        (candidate.tick === worst.tick && candidate.sequence === worst.sequence && byLexical(candidate.id, worst.id) < 0)
      : candidateScore < worstScore ||
        (candidateScore === worstScore && candidate.tick < worst.tick) ||
        (candidateScore === worstScore && candidate.tick === worst.tick && candidate.sequence < worst.sequence) ||
        (candidateScore === worstScore &&
          candidate.tick === worst.tick &&
          candidate.sequence === worst.sequence &&
          byLexical(candidate.id, worst.id) < 0)
    if (isWorse) {
      worstIndex = i
      worst = candidate
      worstScore = candidateScore
    }
  }
  return worstIndex
}

export function recordEpisode(
  state: EpisodicMemoryState,
  input: RecordEpisodeInput,
): RecordEpisodeResult {
  const tick = assertTick(input.tick, 'episode.tick')
  const kind = validateEnum<EpisodeKind>(input.kind, KIND_SET, 'episode.kind')
  const outcome = validateEnum<EpisodeOutcome>(input.outcome, OUTCOME_SET, 'episode.outcome')
  const source = validateEnum<EpisodeSource>(input.source ?? 'self', SOURCE_SET, 'episode.source')
  const contextKey = canonicalizeContextKey(input.contextKey)

  let actionId: string | null = null
  if (input.actionId !== undefined && input.actionId !== null) {
    actionId = ContentIdSchema.parse(input.actionId)
  }
  const subjectId = validateSubjectId(input.subjectId)
  let counterpartAgentId: AgentId | null = null
  if (input.counterpartAgentId !== undefined && input.counterpartAgentId !== null) {
    counterpartAgentId = AgentIdSchema.parse(input.counterpartAgentId)
  }
  const position = validatePoint(input.position, 'episode.position')

  const rawReward = assertFinite(input.reward, 'episode.reward')
  const reward = clamp(rawReward, state.config.rewardMin, state.config.rewardMax, 'episode.reward')
  const rewardClamped = reward !== rawReward

  const rawSalience = assertFinite(input.salience ?? 0.5, 'episode.salience')
  const salience = clampUnit(rawSalience, 'episode.salience')
  const salienceClamped = salience !== rawSalience

  const rawConfidence = assertFinite(input.confidence ?? 1, 'episode.confidence')
  const confidence = clampUnit(rawConfidence, 'episode.confidence')
  const confidenceClamped = confidence !== rawConfidence

  const tags = canonicalizeEpisodeTags(input.tags)
  const evidenceRef = freezeEvidenceRef(input.evidenceRef)
  const detail = sanitizeDetail(input.detail)

  const decayed = tick > state.lastUpdateTick ? decayEpisodicMemory(state, tick) : Object.freeze([])

  const sequence = state.nextEpisodeSeq++
  const shortAgent = state.agentId.slice('agent:'.length)
  const id = `ep:${shortAgent}:${tick}:${sequence}`

  const episode: Episode = Object.freeze({
    id,
    runId: state.runId,
    agentId: state.agentId,
    tick,
    sequence,
    kind,
    contextKey,
    actionId,
    subjectId,
    counterpartAgentId,
    position,
    outcome,
    reward,
    salience,
    initialConfidence: confidence,
    confidence,
    lastDecayTick: tick,
    tags,
    source,
    evidenceRef,
    detail,
  })

  state.entries.push(episode)
  state.totalRecorded += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  pushEvent(state, {
    type: 'episodeRecorded',
    tick,
    episodeId: episode.id,
    kind: episode.kind,
    outcome: episode.outcome,
    actionId: episode.actionId,
    contextKey: episode.contextKey,
    reward: episode.reward,
    salience: episode.salience,
    tags: episode.tags,
    eventSequence: episode.evidenceRef.eventSequence,
  })

  const evicted: Episode[] = []
  while (state.entries.length > state.capacity) {
    const idx = selectEvictionIndex(state.entries, state.config.evictionPolicy)
    const [removed] = state.entries.splice(idx, 1)
    if (removed) {
      evicted.push(removed)
      state.totalEvicted += 1
      pushEvent(state, {
        type: 'episodeEvicted',
        tick,
        episodeId: removed.id,
        reason: 'capacity',
      })
    }
  }

  return Object.freeze({
    episode,
    evicted: Object.freeze(evicted),
    decayed,
    rewardClamped,
    salienceClamped,
    confidenceClamped,
  })
}

export function getEpisodeById(state: EpisodicMemoryState, episodeId: string): Episode | null {
  const found = state.entries.find((entry) => entry.id === episodeId)
  return found ? cloneEpisode(found) : null
}

export function queryEpisodes(
  state: EpisodicMemoryState,
  query?: EpisodeQuery,
): readonly Episode[] {
  const kindFilter = query?.kinds ? new Set(query.kinds) : null
  const outcomeFilter = query?.outcomes ? new Set(query.outcomes) : null
  const anyTagFilter = query?.anyTags && query.anyTags.length > 0
    ? new Set(query.anyTags.map((t) => t.trim().toLowerCase()))
    : null
  const allTagFilter = query?.allTags && query.allTags.length > 0
    ? query.allTags.map((t) => t.trim().toLowerCase())
    : null
  const minTick = query?.minTick === undefined ? null : assertTick(query.minTick, 'query.minTick')
  const maxTick = query?.maxTick === undefined ? null : assertTick(query.maxTick, 'query.maxTick')
  const minSalience = query?.minSalience === undefined ? null : assertUnit(query.minSalience, 'query.minSalience')
  const minConfidence = query?.minConfidence === undefined ? null : assertUnit(query.minConfidence, 'query.minConfidence')
  const limit = query?.limit === undefined
    ? EPISODIC_MEMORY_LIMITS.maxQueryResults
    : assertPositiveInt(query.limit, 'query.limit', EPISODIC_MEMORY_LIMITS.hardMaxEpisodes)

  const filtered = state.entries.filter((episode) => {
    if (kindFilter && !kindFilter.has(episode.kind)) return false
    if (outcomeFilter && !outcomeFilter.has(episode.outcome)) return false
    if (query?.actionId !== undefined && episode.actionId !== query.actionId) return false
    if (query?.contextKey !== undefined && episode.contextKey !== query.contextKey) return false
    if (query?.subjectId !== undefined && episode.subjectId !== query.subjectId) return false
    if (query?.counterpartAgentId !== undefined && episode.counterpartAgentId !== query.counterpartAgentId) {
      return false
    }
    if (minTick !== null && episode.tick < minTick) return false
    if (maxTick !== null && episode.tick > maxTick) return false
    if (minSalience !== null && episode.salience < minSalience) return false
    if (minConfidence !== null && episode.confidence < minConfidence) return false
    if (anyTagFilter && !episode.tags.some((tag) => anyTagFilter.has(tag))) return false
    if (allTagFilter && !allTagFilter.every((tag) => episode.tags.includes(tag))) return false
    return true
  })

  const order = query?.order ?? 'recent'
  filtered.sort((a, b) => {
    if (order === 'chronological') {
      return a.tick - b.tick || a.sequence - b.sequence || byLexical(a.id, b.id)
    }
    if (order === 'salience') {
      const scoreA = a.salience * a.confidence
      const scoreB = b.salience * b.confidence
      return scoreB - scoreA || b.tick - a.tick || b.sequence - a.sequence || byLexical(a.id, b.id)
    }
    return b.tick - a.tick || b.sequence - a.sequence || byLexical(b.id, a.id)
  })

  return Object.freeze(filtered.slice(0, limit).map((episode) => cloneEpisode(episode)))
}

/**
 * Retrieve episodes related to a target problem (action, context tokens, tags, or outcomes),
 * ranked deterministically by structural overlap weighted by confidence and recency.
 */
export function queryRelatedEpisodes(
  state: EpisodicMemoryState,
  target: {
    readonly actionId?: string | undefined
    readonly contextKey?: string | undefined
    readonly anyTags?: readonly string[] | undefined
    readonly outcomes?: readonly EpisodeOutcome[] | undefined
    readonly minConfidence?: number | undefined
    readonly limit?: number | undefined
  },
): readonly Episode[] {
  const limit = target.limit === undefined
    ? 16
    : assertPositiveInt(target.limit, 'queryRelated.limit', EPISODIC_MEMORY_LIMITS.hardMaxEpisodes)
  const minConfidence = target.minConfidence === undefined
    ? 0
    : assertUnit(target.minConfidence, 'queryRelated.minConfidence')
  const outcomeFilter = target.outcomes ? new Set(target.outcomes) : null
  const tagFilter = target.anyTags && target.anyTags.length > 0
    ? new Set(target.anyTags.map((t) => t.trim().toLowerCase()).filter(Boolean))
    : null
  const targetTokens = target.contextKey
    ? new Set(target.contextKey.toLowerCase().split('|').filter(Boolean))
    : null

  const scored: { episode: Episode; score: number }[] = []
  for (const episode of state.entries) {
    if (episode.confidence < minConfidence) continue
    if (outcomeFilter && !outcomeFilter.has(episode.outcome)) continue
    let overlap = 0
    if (target.actionId !== undefined && episode.actionId === target.actionId) {
      overlap += 2
    }
    if (targetTokens && targetTokens.size > 0) {
      const epTokens = episode.contextKey.toLowerCase().split('|').filter(Boolean)
      let hits = 0
      for (const tok of epTokens) {
        if (targetTokens.has(tok)) hits += 1
      }
      if (hits > 0) overlap += hits / Math.max(targetTokens.size, epTokens.length)
    }
    if (tagFilter && tagFilter.size > 0) {
      let hits = 0
      for (const tag of episode.tags) {
        if (tagFilter.has(tag)) hits += 1
      }
      if (hits > 0) overlap += hits / tagFilter.size
    }
    if (overlap <= 0) continue
    scored.push({
      episode,
      score: overlap * (0.5 + 0.5 * episode.salience) * episode.confidence,
    })
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.episode.tick - a.episode.tick ||
      b.episode.sequence - a.episode.sequence ||
      byLexical(a.episode.id, b.episode.id),
  )
  return Object.freeze(scored.slice(0, limit).map((item) => cloneEpisode(item.episode)))
}

export function summarizeEpisodicMemory(state: EpisodicMemoryState): EpisodicMemorySummary {
  const countsByKind = {} as Record<EpisodeKind, number>
  for (const kind of EPISODE_KINDS) countsByKind[kind] = 0
  const countsByOutcome = {} as Record<EpisodeOutcome, number>
  for (const outcome of EPISODE_OUTCOMES) countsByOutcome[outcome] = 0
  const countsByTag: Record<string, number> = {}

  let confSum = 0
  let salSum = 0
  let rewSum = 0
  for (const episode of state.entries) {
    countsByKind[episode.kind] += 1
    countsByOutcome[episode.outcome] += 1
    confSum += episode.confidence
    salSum += episode.salience
    rewSum += episode.reward
    for (const tag of episode.tags) {
      countsByTag[tag] = (countsByTag[tag] ?? 0) + 1
    }
  }

  const sortedTags: Record<string, number> = {}
  for (const key of Object.keys(countsByTag).sort(byLexical)) {
    sortedTags[key] = countsByTag[key]!
  }

  const count = state.entries.length
  return Object.freeze({
    count,
    capacity: state.capacity,
    utilization: state.capacity > 0 ? normalizeZero(count / state.capacity) : 0,
    totalRecorded: state.totalRecorded,
    totalEvicted: state.totalEvicted,
    totalDecayed: state.totalDecayed,
    averageConfidence: count > 0 ? normalizeZero(confSum / count) : 0,
    averageSalience: count > 0 ? normalizeZero(salSum / count) : 0,
    averageReward: count > 0 ? normalizeZero(rewSum / count) : 0,
    countsByKind: Object.freeze(countsByKind),
    countsByOutcome: Object.freeze(countsByOutcome),
    countsByTag: Object.freeze(sortedTags),
  })
}

export function snapshotEpisodicMemory(
  state: EpisodicMemoryState,
  maxEpisodes = state.capacity,
): EpisodicMemorySnapshot {
  const boundedLimit = assertPositiveInt(maxEpisodes, 'snapshot.maxEpisodes', EPISODIC_MEMORY_LIMITS.hardMaxEpisodes)
  const sorted = [...state.entries].sort(
    (a, b) => b.tick - a.tick || b.sequence - a.sequence || byLexical(b.id, a.id),
  )
  return Object.freeze({
    kind: 'episodicMemorySnapshot',
    runId: state.runId,
    agentId: state.agentId,
    tick: state.lastUpdateTick,
    capacity: state.capacity,
    count: state.entries.length,
    totalRecorded: state.totalRecorded,
    totalEvicted: state.totalEvicted,
    totalDecayed: state.totalDecayed,
    lastUpdateTick: state.lastUpdateTick,
    episodes: Object.freeze(sorted.slice(0, boundedLimit).map((episode) => cloneEpisode(episode))),
    summary: summarizeEpisodicMemory(state),
  })
}

export function drainEpisodicEvents(state: EpisodicMemoryState): readonly EpisodicMemoryEvent[] {
  const drained = state.events.map((event) =>
    event.type === 'episodeRecorded'
      ? Object.freeze({ ...event, tags: Object.freeze([...event.tags]) })
      : Object.freeze({ ...event }),
  )
  state.events = []
  return Object.freeze(drained)
}

/**
 * Clear all episodes and reset run counters. Optionally records a `memoryCleared` event
 * when `emitEventTick` is supplied; omit it for a completely silent restart reset.
 */
export function clearEpisodicMemory(state: EpisodicMemoryState, emitEventTick?: number): number {
  const clearedCount = state.entries.length
  state.entries.splice(0, state.entries.length)
  state.nextEpisodeSeq = 1
  state.totalRecorded = 0
  state.totalEvicted = 0
  state.totalDecayed = 0
  state.lastUpdateTick = emitEventTick === undefined ? 0 : assertTick(emitEventTick, 'clearTick')
  if (emitEventTick !== undefined) {
    pushEvent(state, {
      type: 'memoryCleared',
      tick: state.lastUpdateTick,
      clearedCount,
    })
  } else {
    state.events = []
    state.nextEventSeq = 1
  }
  return clearedCount
}

export function serializeEpisodicMemory(state: EpisodicMemoryState): SerializedEpisodicMemory {
  const ordered = [...state.entries].sort(
    (a, b) => a.tick - b.tick || a.sequence - b.sequence || byLexical(a.id, b.id),
  )
  return Object.freeze({
    kind: 'episodicMemory',
    version: 1,
    runId: state.runId,
    agentId: state.agentId,
    config: Object.freeze({ ...state.config }),
    memoryCapacity: state.memoryCapacity,
    capacity: state.capacity,
    nextEpisodeSeq: state.nextEpisodeSeq,
    nextEventSeq: state.nextEventSeq,
    totalRecorded: state.totalRecorded,
    totalEvicted: state.totalEvicted,
    totalDecayed: state.totalDecayed,
    lastUpdateTick: state.lastUpdateTick,
    entries: Object.freeze(ordered.map((episode) => cloneEpisode(episode))),
  })
}

export function restoreEpisodicMemory(data: SerializedEpisodicMemory): EpisodicMemoryState {
  if (data.kind !== 'episodicMemory' || data.version !== 1) {
    throw new Error('Unsupported serialized episodic memory format')
  }
  const runId = RunIdSchema.parse(data.runId)
  const agentId = AgentIdSchema.parse(data.agentId)
  const config = defaultEpisodicMemoryConfig(data.config)
  const memoryCapacity = assertUnit(data.memoryCapacity, 'memoryCapacity')
  const expectedCapacity = resolveEpisodeCapacity(config, memoryCapacity)
  if (data.capacity !== expectedCapacity) {
    throw new RangeError(
      `Serialized episodic capacity ${data.capacity} does not match configured capacity ${expectedCapacity}`,
    )
  }
  if (!Array.isArray(data.entries) || data.entries.length > data.capacity) {
    throw new RangeError('Serialized episodic memory exceeds capacity')
  }
  const nextEpisodeSeq = assertPositiveInt(data.nextEpisodeSeq, 'nextEpisodeSeq', LIMITS.tick)
  const nextEventSeq = assertPositiveInt(data.nextEventSeq, 'nextEventSeq', LIMITS.tick)
  const totalRecorded = assertTick(data.totalRecorded, 'totalRecorded')
  const totalEvicted = assertTick(data.totalEvicted, 'totalEvicted')
  const totalDecayed = assertTick(data.totalDecayed, 'totalDecayed')
  const lastUpdateTick = assertTick(data.lastUpdateTick, 'lastUpdateTick')

  const seenIds = new Set<string>()
  const seenSeqs = new Set<number>()
  const entries: Episode[] = []
  for (const raw of data.entries) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      Object.hasOwn(raw, '__proto__') ||
      typeof raw.id !== 'string' ||
      raw.id.length === 0 ||
      raw.id.length > 128
    ) {
      throw new RangeError('Invalid serialized episode record or identifier')
    }
    if (raw.runId !== runId || raw.agentId !== agentId) {
      throw new Error(`Episode ${raw.id} belongs to a different run or agent`)
    }
    if (seenIds.has(raw.id) || seenSeqs.has(raw.sequence)) {
      throw new Error(`Duplicate episode identifier or sequence: ${raw.id}`)
    }
    seenIds.add(raw.id)
    seenSeqs.add(raw.sequence)
    if (raw.sequence >= nextEpisodeSeq) {
      throw new RangeError(`Episode sequence ${raw.sequence} must be < nextEpisodeSeq ${nextEpisodeSeq}`)
    }
    const tick = assertTick(raw.tick, `episode.${raw.id}.tick`)
    const lastDecayTick = assertTick(raw.lastDecayTick, `episode.${raw.id}.lastDecayTick`)
    if (lastDecayTick < tick) {
      throw new RangeError(`Episode ${raw.id} lastDecayTick precedes tick`)
    }
    const reward = assertFinite(raw.reward, `episode.${raw.id}.reward`)
    if (reward < config.rewardMin || reward > config.rewardMax) {
      throw new RangeError(`Episode ${raw.id} reward is outside configured bounds`)
    }
    const kind = validateEnum<EpisodeKind>(raw.kind, KIND_SET, `episode.${raw.id}.kind`)
    const outcome = validateEnum<EpisodeOutcome>(raw.outcome, OUTCOME_SET, `episode.${raw.id}.outcome`)
    const source = validateEnum<EpisodeSource>(raw.source, SOURCE_SET, `episode.${raw.id}.source`)
    const contextKey = canonicalizeContextKey(raw.contextKey)
    const actionId = raw.actionId === null ? null : ContentIdSchema.parse(raw.actionId)
    const subjectId = validateSubjectId(raw.subjectId)
    const counterpartAgentId = raw.counterpartAgentId === null ? null : AgentIdSchema.parse(raw.counterpartAgentId)
    const position = validatePoint(raw.position, `episode.${raw.id}.position`)
    const salience = assertUnit(raw.salience, `episode.${raw.id}.salience`)
    const initialConfidence = assertUnit(raw.initialConfidence, `episode.${raw.id}.initialConfidence`)
    const confidence = assertUnit(raw.confidence, `episode.${raw.id}.confidence`)
    const tags = canonicalizeEpisodeTags(raw.tags)
    const evidenceRef = freezeEvidenceRef(raw.evidenceRef)
    const detail = sanitizeDetail(raw.detail)

    entries.push(
      Object.freeze({
        id: raw.id,
        runId,
        agentId,
        tick,
        sequence: raw.sequence,
        kind,
        contextKey,
        actionId,
        subjectId,
        counterpartAgentId,
        position,
        outcome,
        reward,
        salience,
        initialConfidence,
        confidence,
        lastDecayTick,
        tags,
        source,
        evidenceRef,
        detail,
      }),
    )
  }

  return {
    runId,
    agentId,
    config,
    memoryCapacity,
    capacity: expectedCapacity,
    entries,
    nextEpisodeSeq,
    nextEventSeq,
    totalRecorded,
    totalEvicted,
    totalDecayed,
    lastUpdateTick,
    events: [],
  }
}
