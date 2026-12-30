import {
  LIMITS,
  PROTOCOL_VERSION,
  RunIdSchema,
  TICKS_PER_SECOND,
  parseWorkerRequest,
  parseWorkerResponse,
} from '@traitverse/schema/index'
import type {
  CommandEnvelope,
  Configuration,
  Event,
  Replay,
  RunId,
  SimulationCommand,
  Snapshot,
  WorkerRequest,
  WorkerResponse,
} from '@traitverse/schema/index'
import {
  DEFAULT_MAX_CATCH_UP_TICKS,
  defaultSchedulerClock,
  parseLagMessage,
} from '../worker/scheduler'
import type { SchedulerClock, SpeedMultiplier } from '../worker/scheduler'
import { MAX_PENDING_REQUESTS, presentationStride } from '../worker/delivery'
import type { WorkerErrorCode } from '../worker/runtime'
import type {
  CommandRejection,
  LagState,
  SimulationClient,
  SimulationClientDiagnostics,
  SimulationClientOptions,
  SimulationClientState,
  SimulationStatus,
  StartOptions,
  WorkerFailure,
  WorkerFailureCode,
  WorkerFailureSource,
  WorkerTransport,
} from './types'

const DEFAULT_MAX_EVENTS = 4096
const DEFAULT_MAX_REJECTIONS = 128
const DEFAULT_MAX_ERRORS = 128
const DEFAULT_LAG_THRESHOLD_TICKS = 2
const DEFAULT_LAG_CLEAR_COOLDOWN_MS = 500
const MAX_SEEN_RUN_IDS = 1024
const FALLBACK_RUN_ID = 'run:none' as RunId

let fallbackRunCounter = 0

export function createRunId(prefix = 'sim'): RunId {
  fallbackRunCounter += 1
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'sim'
  const entropy = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`
  const raw = `run:${cleanPrefix}-${fallbackRunCounter}-${entropy}`
  return RunIdSchema.parse(raw.slice(0, 68))
}

export class SimulationClientError extends Error {
  readonly code: WorkerFailureCode
  readonly path: readonly (string | number)[]
  readonly requestId: number | null
  readonly runId: RunId | null
  readonly tick: number | null

  constructor(
    code: WorkerFailureCode,
    message: string,
    options?: {
      path?: readonly (string | number)[] | undefined
      requestId?: number | null | undefined
      runId?: RunId | null | undefined
      tick?: number | null | undefined
    },
  ) {
    super(message)
    this.name = 'SimulationClientError'
    this.code = code
    this.path = options?.path ?? []
    this.requestId = options?.requestId ?? null
    this.runId = options?.runId ?? null
    this.tick = options?.tick ?? null
  }
}

export type GoalCrossedEvent = Extract<Event, { type: 'goalCrossed' }>
export type EndedEvent = Extract<Event, { type: 'ended' }>

export function selectGoalCrossings(state: SimulationClientState): readonly GoalCrossedEvent[] {
  return state.goalCrossings ?? state.events.filter((event): event is GoalCrossedEvent => event.type === 'goalCrossed')
}

export function selectFirstGoalCrossings(state: SimulationClientState): readonly GoalCrossedEvent[] {
  const seen = new Set<string>()
  const result: GoalCrossedEvent[] = []
  for (const event of selectGoalCrossings(state)) {
    if (seen.has(event.agentId)) continue
    seen.add(event.agentId)
    result.push(event)
  }
  return result
}

export function selectRunResult(state: SimulationClientState): EndedEvent | null {
  for (let i = state.events.length - 1; i >= 0; i--) {
    const event = state.events[i]
    if (event?.type === 'ended') return event
  }
  return null
}

function freezeValue<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (const item of value) freezeValue(item)
  } else {
    for (const child of Object.values(value)) freezeValue(child)
  }
  return Object.freeze(value)
}

function validatePositiveInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive safe integer`)
  }
  return value
}

function validateNonNegativeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`)
  }
  return value
}

function initialLag(maxCatchUpTicks: number): LagState {
  return Object.freeze({
    isLagging: false,
    backlogTicks: 0,
    droppedTicks: 0,
    totalDroppedTicks: 0,
    behindMs: 0,
    maxCatchUpTicks,
    expectedTick: 0,
    observedTick: 0,
    lastReportAtMs: null,
    lastMessage: null,
  })
}

function lagEquals(a: LagState, b: LagState): boolean {
  return a.isLagging === b.isLagging
    && a.backlogTicks === b.backlogTicks
    && a.droppedTicks === b.droppedTicks
    && a.totalDroppedTicks === b.totalDroppedTicks
    && a.behindMs === b.behindMs
    && a.maxCatchUpTicks === b.maxCatchUpTicks
    && a.expectedTick === b.expectedTick
    && a.observedTick === b.observedTick
    && a.lastReportAtMs === b.lastReportAtMs
    && a.lastMessage === b.lastMessage
}

function appendBounded<T>(items: readonly T[], next: T, maxItems: number): readonly T[] {
  if (items.length < maxItems) return Object.freeze([...items, next])
  return Object.freeze([...items.slice(items.length - maxItems + 1), next])
}

interface PendingRequest {
  readonly requestId: number
  readonly kind: WorkerRequest['type']
  readonly runId: RunId
  readonly speed?: SpeedMultiplier | undefined
  readonly onStepFrame?: ((snapshot: Snapshot) => void) | undefined
  readonly resolve: (response: WorkerResponse) => void
  readonly reject: (error: SimulationClientError) => void
}

interface PendingTransition {
  readonly requestId: number
  readonly kind: 'start' | 'reset' | 'restore'
  readonly targetRunId: RunId
  readonly previousRunId: RunId | null
  readonly previousStatus: SimulationStatus
  applied: boolean
}

function isCommandErrorPath(path: readonly (string | number)[]): boolean {
  return path[0] === 'command'
}

function isLagErrorPath(path: readonly (string | number)[]): boolean {
  return path[0] === 'scheduler' && path[1] === 'lag'
}

function extractCommandSequence(path: readonly (string | number)[]): number | null {
  const segment = path[1]
  return path[0] === 'command' && typeof segment === 'number' && Number.isSafeInteger(segment)
    ? segment
    : null
}

function failureSourceFor(code: WorkerErrorCode, path: readonly (string | number)[]): WorkerFailureSource {
  if (isLagErrorPath(path)) return 'lag'
  if (path[0] === 'runtime') return 'runtime'
  if (path[0] === 'message' || path[0] === 'response' || code === 'invalid') return 'protocol'
  return 'worker'
}

function readRawRunId(input: unknown): RunId | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const descriptor = Object.getOwnPropertyDescriptor(input, 'runId')
  if (!descriptor || !('value' in descriptor)) return null
  const parsed = RunIdSchema.safeParse(descriptor.value)
  return parsed.success ? parsed.data : null
}

export function createSimulationClient(options: SimulationClientOptions): SimulationClient {
  const transport: WorkerTransport = options.transport
  const clock: SchedulerClock = options.clock ?? defaultSchedulerClock
  const maxEvents = validatePositiveInt(options.maxEvents ?? DEFAULT_MAX_EVENTS, 'maxEvents')
  const maxRejections = validatePositiveInt(options.maxRejections ?? DEFAULT_MAX_REJECTIONS, 'maxRejections')
  const maxErrors = validatePositiveInt(options.maxErrors ?? DEFAULT_MAX_ERRORS, 'maxErrors')
  const lagThresholdTicks = validatePositiveInt(
    options.lagThresholdTicks ?? DEFAULT_LAG_THRESHOLD_TICKS,
    'lagThresholdTicks',
  )
  const lagClearCooldownMs = validateNonNegativeInt(
    options.lagClearCooldownMs ?? DEFAULT_LAG_CLEAR_COOLDOWN_MS,
    'lagClearCooldownMs',
  )
  const lagPollIntervalMs = validateNonNegativeInt(options.lagPollIntervalMs ?? 0, 'lagPollIntervalMs')
  const defaultMaxCatchUpTicks = validatePositiveInt(
    options.defaultMaxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS,
    'defaultMaxCatchUpTicks',
  )
  const generateRunId = options.createRunId ?? (() => createRunId())

  let nextRequestId = 1
  let lastTransitionId = 0
  let lastPlaybackAck = 0
  let lastSpeedAck = 0
  let disposed = false
  let transportFailure: string | null = null
  let lagPollTimer: unknown = null
  let lagAnchorMs: number | null = null
  let lagAnchorTick = 0
  let pendingTransition: PendingTransition | null = null

  const seenRunIds = new Set<RunId>()
  const pending = new Map<number, PendingRequest>()
  // A transition can cancel promises before the worker processes their
  // requests. Keep those IDs charged to the transport until their replies.
  const superseded = new Set<number>()
  const stateListeners = new Set<() => void>()
  const eventListeners = new Set<(events: readonly Event[], snapshot: Snapshot) => void>()
  const rejectionListeners = new Set<(rejection: CommandRejection) => void>()
  const errorListeners = new Set<(error: WorkerFailure) => void>()
  const lagListeners = new Set<(lag: LagState) => void>()

  let emptyEventBatchesSkipped = 0
  let lagReportsReceived = 0
  let droppedDebtReports = 0
  let slowWorkReports = 0

  function rememberRunId(runId: RunId): void {
    if (seenRunIds.has(runId)) {
      seenRunIds.delete(runId)
      seenRunIds.add(runId)
      return
    }
    seenRunIds.add(runId)
    while (seenRunIds.size > MAX_SEEN_RUN_IDS) {
      let evicted = false
      for (const candidate of seenRunIds) {
        if (candidate !== state.runId) {
          seenRunIds.delete(candidate)
          evicted = true
          break
        }
      }
      if (!evicted) break
    }
  }

  let state: SimulationClientState = Object.freeze({
    status: 'idle',
    runId: null,
    tick: 0,
    paused: true,
    speed: 1,
    snapshot: null,
    events: Object.freeze([]),
    lastEventSequence: 0,
    eventHistoryTruncated: false,
    droppedEventCount: 0,
    rejections: Object.freeze([]),
    errors: Object.freeze([]),
    lag: initialLag(defaultMaxCatchUpTicks),
    pendingRequests: 0,
    staleFramesDropped: 0,
    outOfOrderEventsDropped: 0,
    disposed: false,
  })

  function notifyState(): void {
    for (const listener of stateListeners) listener()
  }

  function setState(patch: Partial<SimulationClientState>): void {
    state = Object.freeze({
      ...state,
      ...patch,
      pendingRequests: pending.size,
    })
    notifyState()
  }

  function notifyError(failure: WorkerFailure): void {
    for (const listener of errorListeners) listener(failure)
  }

  function notifyRejection(rejection: CommandRejection): void {
    for (const listener of rejectionListeners) listener(rejection)
  }

  function notifyLag(lag: LagState): void {
    for (const listener of lagListeners) listener(lag)
  }

  function recordFailure(failure: WorkerFailure, nextStatus?: SimulationStatus): void {
    const errors = appendBounded(state.errors, Object.freeze(failure), maxErrors)
    setState(nextStatus !== undefined ? { errors, status: nextStatus } : { errors })
    notifyError(failure)
  }

  function recordRejection(rejection: CommandRejection): void {
    const frozen = Object.freeze(rejection)
    setState({
      rejections: appendBounded(state.rejections, frozen, maxRejections),
    })
    notifyRejection(frozen)
  }

  function stopLagPolling(): void {
    if (lagPollTimer !== null) {
      clock.clearTimeout(lagPollTimer)
      lagPollTimer = null
    }
  }

  function scheduleLagPoll(): void {
    if (disposed || lagPollIntervalMs <= 0 || state.paused || state.status !== 'running') {
      stopLagPolling()
      return
    }
    if (lagPollTimer !== null) return
    lagPollTimer = clock.setTimeout(() => {
      lagPollTimer = null
      if (disposed || state.paused || state.status !== 'running') return
      measureLag(clock.now())
      scheduleLagPoll()
    }, lagPollIntervalMs)
  }

  function clearLagAnchor(resetTotals: boolean, tick = state.tick): LagState {
    lagAnchorMs = null
    lagAnchorTick = tick
    stopLagPolling()
    if (resetTotals) return initialLag(defaultMaxCatchUpTicks)
    return Object.freeze({
      ...state.lag,
      isLagging: false,
      backlogTicks: 0,
      droppedTicks: 0,
      behindMs: 0,
      expectedTick: tick,
      observedTick: tick,
    })
  }

  function projectedTick(nowMs: number): number {
    if (lagAnchorMs === null) return state.tick
    const elapsedMs = Math.max(0, nowMs - lagAnchorMs)
    return lagAnchorTick + elapsedMs * TICKS_PER_SECOND * state.speed / 1000
  }

  function allocateRequestId(): number {
    if (nextRequestId > LIMITS.tick) {
      throw new SimulationClientError('limit', 'Request ID limit exhausted')
    }
    return nextRequestId++
  }

  function allocateFreshRunId(requested?: RunId): RunId {
    if (requested !== undefined) {
      const parsed = RunIdSchema.safeParse(requested)
      if (!parsed.success) {
        throw new SimulationClientError('invalid', parsed.error.issues[0]?.message ?? 'Invalid run ID', {
          path: ['runId'],
        })
      }
      if (parsed.data === state.runId || seenRunIds.has(parsed.data)) {
        throw new SimulationClientError('conflict', 'Run ID has already been used', {
          path: ['runId'],
          runId: parsed.data,
        })
      }
      return parsed.data
    }
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = generateRunId()
      if (candidate !== state.runId && !seenRunIds.has(candidate)) {
        return candidate
      }
    }
    throw new SimulationClientError('conflict', 'Unable to generate a fresh run ID', {
      path: ['runId'],
    })
  }

  function cancelPending(reason: string, code: WorkerFailureCode, filter?: (entry: PendingRequest) => boolean): void {
    const toCancel: PendingRequest[] = []
    for (const entry of pending.values()) {
      if (!filter || filter(entry)) toCancel.push(entry)
    }
    for (const entry of toCancel) {
      if (code === 'staleRun') superseded.add(entry.requestId)
      pending.delete(entry.requestId)
      if (pendingTransition?.requestId === entry.requestId) pendingTransition = null
      entry.reject(new SimulationClientError(code, reason, {
        requestId: entry.requestId,
        runId: entry.runId,
        tick: state.tick,
      }))
    }
  }

  function assertNotDisposed(): void {
    if (disposed) {
      throw new SimulationClientError('terminated', 'Simulation client has been disposed')
    }
    if (transportFailure !== null) throw new SimulationClientError('workerError', transportFailure)
  }

  function sendRequest(
    request: WorkerRequest,
    transition?: Omit<PendingTransition, 'applied'>,
    onStepFrame?: (snapshot: Snapshot) => void,
  ): Promise<WorkerResponse> {
    assertNotDisposed()
    if (pending.size + superseded.size >= MAX_PENDING_REQUESTS) {
      throw new SimulationClientError('limit', 'Too many outstanding worker requests')
    }
    let validated: WorkerRequest
    try {
      validated = parseWorkerRequest(request)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failure: WorkerFailure = {
        source: 'protocol',
        runId: state.runId,
        tick: state.tick,
        requestId: request.requestId,
        code: 'invalid',
        path: ['request'],
        message,
        receivedAtMs: clock.now(),
      }
      recordFailure(failure)
      return Promise.reject(new SimulationClientError('invalid', message, {
        path: ['request'],
        requestId: request.requestId,
        runId: state.runId,
        tick: state.tick,
      }))
    }

    if (transition) {
      lastTransitionId = request.requestId
      // Speed is a worker preference that survives run replacement. Its
      // FIFO acknowledgement still determines the replacement's clock.
      cancelPending('Superseded by run transition', 'staleRun', entry => entry.kind !== 'speed')
      pendingTransition = {
        ...transition,
        applied: false,
      }
    }

    return new Promise<WorkerResponse>((resolve, reject) => {
      const entry: PendingRequest = {
        requestId: validated.requestId,
        kind: validated.type,
        runId: validated.runId,
        speed: validated.type === 'speed' ? validated.multiplier : undefined,
        onStepFrame,
        resolve,
        reject,
      }
      pending.set(validated.requestId, entry)
      // Post before notifying subscribers. A synchronous subscriber can
      // otherwise post its own step ahead of the dispatch it observed.
      state = Object.freeze({
        ...state,
        status: transition?.kind === 'start' ? 'starting' : state.status,
        pendingRequests: pending.size,
      })
      try {
        transport.postMessage(validated)
      } catch (error) {
        handleTransportError({ message: error instanceof Error ? error.message : String(error) })
        return
      }
      if (pending.has(validated.requestId)) notifyState()
    })
  }

  function applyEventBatch(existing: readonly Event[], incoming: readonly Event[]): {
    events: readonly Event[]
    goalCrossings: readonly GoalCrossedEvent[]
    accepted: readonly Event[]
    lastSequence: number
    truncated: boolean
    droppedCount: number
    outOfOrderDropped: number
  } {
    let goalCrossings = state.goalCrossings ?? Object.freeze([])
    let lastSequence = state.lastEventSequence
    let truncated = state.eventHistoryTruncated
    let droppedCount = state.droppedEventCount
    let outOfOrderDropped = 0
    if (incoming.length === 0) {
      emptyEventBatchesSkipped++
      return {
        events: existing,
        goalCrossings,
        accepted: Object.freeze([]),
        lastSequence,
        truncated,
        droppedCount,
        outOfOrderDropped: 0,
      }
    }

    const accepted: Event[] = []
    let nextEvents: Event[] | null = null

    for (const rawEvent of incoming) {
      if (rawEvent.sequence <= lastSequence) {
        outOfOrderDropped++
        continue
      }
      const event = freezeValue(rawEvent)
      lastSequence = event.sequence
      accepted.push(event)
      if (event.type === 'goalCrossed') {
        goalCrossings = appendBounded(goalCrossings, event, LIMITS.agents * LIMITS.objectives)
      }

      if (nextEvents === null) nextEvents = existing.slice()
      if (nextEvents.length >= maxEvents) {
        let evictIndex = nextEvents.findIndex((item) => item.type === 'decision')
        if (evictIndex < 0) {
          evictIndex = nextEvents.findIndex((item) => item.type !== 'goalCrossed' && item.type !== 'ended')
        }
        if (evictIndex >= 0) {
          nextEvents.splice(evictIndex, 1)
          truncated = true
          droppedCount++
        } else if (event.type !== 'goalCrossed' && event.type !== 'ended') {
          truncated = true
          droppedCount++
          continue
        } else {
          // The compact results index keeps crossings even for a one-slot feed.
          nextEvents.shift()
          truncated = true
          droppedCount++
        }
      }
      nextEvents.push(event)
    }

    if (nextEvents === null) {
      return {
        events: existing,
        goalCrossings,
        accepted: Object.freeze([]),
        lastSequence,
        truncated,
        droppedCount,
        outOfOrderDropped,
      }
    }

    return {
      events: Object.freeze(nextEvents),
      goalCrossings,
      accepted: Object.freeze(accepted),
      lastSequence,
      truncated,
      droppedCount,
      outOfOrderDropped,
    }
  }

  function computeWallLag(nowMs: number, observedTick: number, baseLag: LagState, polling = false): LagState {
    if (state.paused || state.status !== 'running' || lagAnchorMs === null) {
      return baseLag
    }
    const ticksPerMs = (TICKS_PER_SECOND * state.speed) / 1000
    const expectedTick = Math.floor(projectedTick(nowMs) + 1e-9)
    // Between browser samples up to stride - 1 quiet ticks may already
    // have run. Only polling has this uncertainty, a frame is exact.
    const allowance = options.thinFrames && polling
      ? presentationStride(state.speed) - 1 : 0
    const wallBacklog = Math.max(0, expectedTick - observedTick - allowance)
    const wallBehindMs = Math.round(wallBacklog / ticksPerMs)

    const cooldownExpired = baseLag.lastReportAtMs === null
      || nowMs < baseLag.lastReportAtMs
      || nowMs - baseLag.lastReportAtMs >= lagClearCooldownMs
    const workerLagActive = baseLag.droppedTicks > 0 && !cooldownExpired
    const isLagging = wallBacklog >= lagThresholdTicks || workerLagActive
    const nextDropped = cooldownExpired && wallBacklog < lagThresholdTicks ? 0 : baseLag.droppedTicks
    const nextBehindMs = workerLagActive ? Math.max(baseLag.behindMs, wallBehindMs) : wallBehindMs

    const candidate: LagState = Object.freeze({
      ...baseLag,
      isLagging,
      backlogTicks: wallBacklog,
      droppedTicks: nextDropped,
      behindMs: nextBehindMs,
      expectedTick,
      observedTick,
    })
    return lagEquals(baseLag, candidate) ? baseLag : candidate
  }

  function applyTransitionReset(transition: PendingTransition, tick: number, snapshot: Snapshot | null): void {
    const { targetRunId, requestId } = transition
    rememberRunId(targetRunId)
    const ended = snapshot?.status === 'ended'
    const lag = clearLagAnchor(true)
    setState({
      runId: targetRunId,
      transitionRequestId: requestId,
      tick,
      paused: true,
      status: ended ? 'ended' : 'paused',
      snapshot,
      events: Object.freeze([]),
      goalCrossings: Object.freeze([]),
      lastEventSequence: 0,
      eventHistoryTruncated: false,
      droppedEventCount: 0,
      rejections: Object.freeze([]),
      lag: Object.freeze({
        ...lag,
        expectedTick: tick,
        observedTick: tick,
      }),
    })
  }

  function handleFrame(response: Extract<WorkerResponse, { type: 'frame' }>): void {
    const nowMs = clock.now()
    const isTransitionFrame = pendingTransition !== null
      && response.requestId === pendingTransition.requestId
      && response.runId === pendingTransition.targetRunId

    if (isTransitionFrame && pendingTransition && !pendingTransition.applied) {
      pendingTransition.applied = true
      const frozenSnapshot = freezeValue(response.snapshot)
      applyTransitionReset(pendingTransition, response.tick, frozenSnapshot)
      if (disposed || state.runId !== response.runId || state.transitionRequestId !== response.requestId) return
      if (response.events.length > 0) {
        const batch = applyEventBatch(state.events, response.events)
        setState({
          events: batch.events,
          goalCrossings: batch.goalCrossings,
          lastEventSequence: batch.lastSequence,
          eventHistoryTruncated: batch.truncated,
          droppedEventCount: batch.droppedCount,
          outOfOrderEventsDropped: state.outOfOrderEventsDropped + batch.outOfOrderDropped,
        })
        if (batch.accepted.length > 0) {
          for (const listener of eventListeners) listener(batch.accepted, frozenSnapshot)
        }
      }
      return
    }

    if ((pendingTransition && (!pendingTransition.applied || response.runId !== pendingTransition.targetRunId))
        || (response.requestId !== null && response.requestId < lastTransitionId)) {
      setState({ staleFramesDropped: state.staleFramesDropped + 1 })
      return
    }

    if (state.runId === null || response.runId !== state.runId || response.tick < state.tick) {
      setState({ staleFramesDropped: state.staleFramesDropped + 1 })
      return
    }

    const frozenSnapshot = freezeValue(response.snapshot)
    if (response.requestId !== null) pending.get(response.requestId)?.onStepFrame?.(frozenSnapshot)
    const batch = applyEventBatch(state.events, response.events)
    const ended = frozenSnapshot.status === 'ended'
    const nextPaused = ended ? true : state.paused
    const nextStatus: SimulationStatus = ended
      ? 'ended'
      : (nextPaused ? 'paused' : 'running')
    const nextLag = ended
      ? clearLagAnchor(false, response.tick)
      : computeWallLag(nowMs, response.tick, state.lag)
    const lagChanged = nextLag !== state.lag
    const storedLag = nextLag.observedTick === response.tick
      ? nextLag
      : Object.freeze({
        ...nextLag,
        observedTick: response.tick,
        expectedTick: nextPaused ? response.tick : nextLag.expectedTick,
      })

    setState({
      tick: response.tick,
      paused: nextPaused,
      status: nextStatus,
      snapshot: frozenSnapshot,
      events: batch.events,
      goalCrossings: batch.goalCrossings,
      lastEventSequence: batch.lastSequence,
      eventHistoryTruncated: batch.truncated,
      droppedEventCount: batch.droppedCount,
      outOfOrderEventsDropped: state.outOfOrderEventsDropped + batch.outOfOrderDropped,
      lag: storedLag,
    })

    if (lagChanged) notifyLag(state.lag)
    if (batch.accepted.length > 0 && !disposed && state.runId === response.runId) {
      for (const listener of eventListeners) listener(batch.accepted, frozenSnapshot)
    }
  }

  function handleAck(response: Extract<WorkerResponse, { type: 'ack' }>): void {
    const entry = pending.get(response.requestId)
    if (!entry || entry.kind === 'dispatch' || entry.kind === 'serialize') return
    const expectedRunId = pendingTransition?.requestId === response.requestId
      ? pendingTransition.targetRunId : entry.runId
    if (response.runId !== expectedRunId) return
    pending.delete(response.requestId)

    if (pendingTransition?.requestId === response.requestId) {
      const transition = pendingTransition
      // The transition acknowledgement is a FIFO barrier, including when
      // a synchronous reset prevented the old run from sending its last ack.
      superseded.clear()
      pendingTransition = null
      if (!transition.applied) {
        applyTransitionReset(transition, response.tick, null)
      } else {
        setState({})
      }
      entry.resolve(response)
      return
    }

    if (state.runId !== null && response.runId !== state.runId) {
      setState({})
      entry.reject(new SimulationClientError('staleRun', 'Run was replaced'))
      return
    }

    const playback = entry.kind === 'pause' || entry.kind === 'resume'
    if ((playback && response.requestId < lastPlaybackAck)
        || (entry.kind === 'speed' && response.requestId < lastSpeedAck)) {
      setState({})
      entry.resolve(response)
      return
    }
    if (playback) lastPlaybackAck = response.requestId
    if (entry.kind === 'speed') lastSpeedAck = response.requestId
    if (entry.kind === 'step' && state.snapshot?.tick === response.tick) entry.onStepFrame?.(state.snapshot)

    if (entry.kind === 'pause') {
      const nextLag = clearLagAnchor(false)
      const nextStatus: SimulationStatus = state.snapshot?.status === 'ended' ? 'ended' : 'paused'
      setState({ paused: true, status: nextStatus, lag: nextLag })
    } else if (entry.kind === 'resume') {
      if (state.snapshot?.status === 'ended') {
        const nextLag = clearLagAnchor(false)
        setState({ paused: true, status: 'ended', lag: nextLag })
      } else {
        if (lagAnchorMs === null) {
          lagAnchorTick = Math.max(response.tick, state.tick)
          lagAnchorMs = clock.now()
        }
        setState({ paused: false, status: 'running' })
        scheduleLagPoll()
      }
    } else if (entry.kind === 'speed') {
      if (lagAnchorMs !== null) {
        // Like the scheduler, accrue whole and fractional progress at the
        // previous speed before switching the rate for future intervals.
        const now = clock.now()
        lagAnchorTick = Math.max(response.tick, projectedTick(now))
        lagAnchorMs = now
      }
      setState(entry.speed !== undefined ? { speed: entry.speed } : {})
    } else {
      setState({})
    }

    entry.resolve(response)
  }

  function handleErrorResponse(response: Extract<WorkerResponse, { type: 'error' }>): void {
    const nowMs = clock.now()
    const entry = pending.get(response.requestId)
    if (entry && response.runId !== entry.runId
      && (pendingTransition?.requestId !== entry.requestId || response.runId !== pendingTransition.targetRunId)) return
    if (entry) {
      pending.delete(response.requestId)
      if (pendingTransition?.requestId === response.requestId) {
        const transition = pendingTransition
        pendingTransition = null
        if (transition.previousRunId === null && state.runId === null) {
          setState({ status: 'error' })
        } else {
          setState({ status: transition.previousStatus })
        }
      }
    }

    const expectedRunId = pendingTransition !== null ? pendingTransition.targetRunId : state.runId
    const isStaleUnsolicited = !entry
      && expectedRunId !== null
      && response.runId !== expectedRunId
      && response.runId !== FALLBACK_RUN_ID
    if (isStaleUnsolicited) return

    if (isLagErrorPath(response.path)) {
      lagReportsReceived++
      const parsed = parseLagMessage(response.message)
      const reportedDropped = parsed?.droppedTicks ?? 0
      if (reportedDropped > 0) droppedDebtReports++
      else slowWorkReports++

      if (reportedDropped > 0 && lagAnchorMs !== null) {
        // A pause/resume may have already rebased this clock during delivery.
        // Never subtract time from before the new anchor.
        lagAnchorTick -= Math.min(reportedDropped, Math.max(0, projectedTick(nowMs) - response.tick))
      }
      const cooldownExpired = state.lag.lastReportAtMs === null
        || nowMs < state.lag.lastReportAtMs
        || nowMs - state.lag.lastReportAtMs >= lagClearCooldownMs
      const preservePriorDrop = reportedDropped === 0 && !cooldownExpired && state.lag.droppedTicks > 0
      const activeRun = !state.paused && state.status === 'running'
      // The worker's backlog sample precedes catch-up, but its tick is
      // post-turn. Only the rebased clock tells us what is still due.
      const observedTick = Math.max(state.tick, response.tick)
      const expectedTick = Math.max(observedTick, Math.floor(projectedTick(nowMs) + 1e-9))
      const reportedLag: LagState = {
        isLagging: activeRun,
        backlogTicks: expectedTick - observedTick,
        droppedTicks: preservePriorDrop
          ? state.lag.droppedTicks
          : (parsed?.droppedTicks ?? state.lag.droppedTicks),
        totalDroppedTicks: state.lag.totalDroppedTicks + reportedDropped,
        behindMs: preservePriorDrop
          ? Math.max(state.lag.behindMs, parsed?.behindMs ?? 0)
          : (parsed?.behindMs ?? state.lag.behindMs),
        maxCatchUpTicks: parsed?.maxCatchUpTicks ?? state.lag.maxCatchUpTicks,
        expectedTick,
        observedTick,
        lastReportAtMs: preservePriorDrop ? state.lag.lastReportAtMs : nowMs,
        lastMessage: preservePriorDrop ? state.lag.lastMessage : response.message,
      }
      // The last scheduling report can follow the terminal frame. Count
      // its discarded intervals without reviving a stopped pacing clock.
      const nextLag: LagState = Object.freeze(activeRun ? reportedLag : {
        ...reportedLag,
        backlogTicks: 0,
        droppedTicks: 0,
        behindMs: 0,
        expectedTick: state.tick,
        observedTick: state.tick,
      })
      const failure: WorkerFailure = {
        source: 'lag',
        runId: response.runId,
        tick: response.tick,
        requestId: response.requestId,
        code: response.code,
        path: Object.freeze([...response.path]),
        message: response.message,
        receivedAtMs: nowMs,
      }
      setState({
        lag: nextLag,
        errors: appendBounded(state.errors, Object.freeze(failure), maxErrors),
      })
      notifyLag(nextLag)
      notifyError(failure)
    } else if (isCommandErrorPath(response.path)) {
      recordRejection({
        runId: response.runId,
        tick: response.tick,
        requestId: response.requestId,
        commandSequence: extractCommandSequence(response.path),
        code: response.code,
        path: Object.freeze([...response.path]),
        message: response.message,
        receivedAtMs: nowMs,
      })
    } else {
      const source = failureSourceFor(response.code, response.path)
      const isFatalRuntime = source === 'runtime'
      const failure: WorkerFailure = {
        source,
        runId: response.runId,
        tick: response.tick,
        requestId: response.requestId,
        code: response.code,
        path: Object.freeze([...response.path]),
        message: response.message,
        receivedAtMs: nowMs,
      }
      if (isFatalRuntime) {
        const nextLag = clearLagAnchor(false)
        setState({
          paused: true,
          status: 'error',
          lag: nextLag,
          errors: appendBounded(state.errors, Object.freeze(failure), maxErrors),
        })
        notifyError(failure)
      } else {
        recordFailure(failure)
      }
    }

    if (entry) {
      entry.reject(new SimulationClientError(response.code, response.message, {
        path: response.path,
        requestId: response.requestId,
        runId: response.runId,
        tick: response.tick,
      }))
    }
  }

  function handleTransportMessage(data: unknown): void {
    if (disposed || transportFailure !== null) return
    let response: WorkerResponse
    try {
      response = parseWorkerResponse(data)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      recordFailure({
        source: 'protocol',
        runId: state.runId,
        tick: state.tick,
        requestId: null,
        code: 'invalid',
        path: ['response'],
        message,
        receivedAtMs: clock.now(),
      })
      return
    }

    if (response.type !== 'frame' && superseded.delete(response.requestId)) return
    switch (response.type) {
      case 'frame':
        handleFrame(response)
        break
      case 'ack':
        handleAck(response)
        break
      case 'queued':
      case 'replay': {
        const entry = pending.get(response.requestId)
        if (!entry || entry.runId !== response.runId) return
        if (entry.kind !== (response.type === 'queued' ? 'dispatch' : 'serialize')) return
        pending.delete(response.requestId)
        setState({})
        entry.resolve(response)
        break
      }
      case 'error':
        handleErrorResponse(response)
        break
    }
  }

  function handleTransportError(error: { message: string }): void {
    if (disposed || transportFailure !== null) return
    const message = error.message.trim() || 'Worker runtime error'
    transportFailure = message
    const nextLag = clearLagAnchor(false)
    const failure: WorkerFailure = {
      source: 'worker',
      runId: state.runId,
      tick: state.tick,
      requestId: null,
      code: 'workerError',
      path: ['worker'],
      message,
      receivedAtMs: clock.now(),
    }
    superseded.clear()
    cancelPending(message, 'workerError')
    releaseTransport()
    setState({
      paused: true,
      status: 'error',
      lag: nextLag,
      errors: appendBounded(state.errors, Object.freeze(failure), maxErrors),
    })
    notifyError(failure)
  }

  function handleTransportMessageError(): void {
    if (disposed || transportFailure !== null) return
    const message = 'Could not deserialize message from simulation worker'
    superseded.clear()
    cancelPending(message, 'messageError')
    recordFailure({
      source: 'transport',
      runId: state.runId,
      tick: state.tick,
      requestId: null,
      code: 'messageError',
      path: ['message'],
      message,
      receivedAtMs: clock.now(),
    })
  }

  const unsubMessage = transport.onMessage(handleTransportMessage)
  const unsubError = transport.onError(handleTransportError)
  const unsubMessageError = transport.onMessageError?.(handleTransportMessageError) ?? (() => {})

  function releaseTransport(): void {
    unsubMessage()
    unsubError()
    unsubMessageError()
    transport.terminate()
  }

  function requireActiveRunId(): RunId {
    assertNotDisposed()
    if (pendingTransition && !pendingTransition.applied) {
      throw new SimulationClientError('conflict', 'Run transition in progress')
    }
    if (!state.runId) {
      throw new SimulationClientError('conflict', 'No active run; start or restore first', {
        path: ['runId'],
      })
    }
    return state.runId
  }

  function measureLag(nowMs?: number): LagState {
    if (disposed) return state.lag
    const current = nowMs ?? clock.now()
    const nextLag = computeWallLag(current, state.tick, state.lag, true)
    if (nextLag !== state.lag) {
      setState({ lag: nextLag })
      notifyLag(nextLag)
    }
    return state.lag
  }

  async function setSpeed(multiplier: SpeedMultiplier): Promise<void> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'speed',
      multiplier,
    })
  }

  async function resume(): Promise<void> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'resume',
    })
  }

  async function start(config: Configuration, startOptions?: StartOptions): Promise<RunId> {
    assertNotDisposed()
    const runId = allocateFreshRunId(startOptions?.runId)
    const requestId = allocateRequestId()
    await sendRequest(
      {
        protocolVersion: PROTOCOL_VERSION,
        requestId,
        runId,
        type: 'start',
        config,
      },
      {
        requestId,
        kind: 'start',
        targetRunId: runId,
        previousRunId: state.runId,
        previousStatus: state.status,
      },
    )
    const checkCurrent = () => {
      assertNotDisposed()
      if (lastTransitionId !== requestId || state.runId !== runId) {
        throw new SimulationClientError('staleRun', 'Start was superseded by another run')
      }
    }
    if (startOptions?.speed !== undefined) {
      checkCurrent()
      await setSpeed(startOptions.speed)
    }
    if (startOptions?.autoResume === true) {
      checkCurrent()
      await resume()
    }
    return runId
  }

  async function reset(requestedRunId?: RunId): Promise<RunId> {
    const currentRunId = requireActiveRunId()
    const newRunId = allocateFreshRunId(requestedRunId)
    const requestId = allocateRequestId()
    await sendRequest(
      {
        protocolVersion: PROTOCOL_VERSION,
        requestId,
        runId: currentRunId,
        type: 'reset',
        newRunId,
      },
      {
        requestId,
        kind: 'reset',
        targetRunId: newRunId,
        previousRunId: currentRunId,
        previousStatus: state.status,
      },
    )
    return newRunId
  }

  async function restore(replay: Replay): Promise<RunId> {
    assertNotDisposed()
    const rawRunId = readRawRunId(replay)
    const targetRunId = rawRunId ?? state.runId ?? FALLBACK_RUN_ID
    const requestId = allocateRequestId()
    await sendRequest(
      {
        protocolVersion: PROTOCOL_VERSION,
        requestId,
        runId: targetRunId,
        type: 'restore',
        replay,
      },
      {
        requestId,
        kind: 'restore',
        targetRunId,
        previousRunId: state.runId,
        previousStatus: state.status,
      },
    )
    return targetRunId
  }

  async function dispatch(command: SimulationCommand): Promise<CommandEnvelope> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    const reply = await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'dispatch',
      command,
    })
    if (reply.type !== 'queued') {
      throw new SimulationClientError('invalid', `Expected queued reply, received ${reply.type}`, {
        requestId,
        runId,
        tick: reply.tick,
      })
    }
    return reply.envelope
  }

  async function pause(): Promise<void> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'pause',
    })
  }

  async function step(): Promise<Snapshot | null> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    let snapshot: Snapshot | null = null
    await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'step',
    }, undefined, frame => { snapshot = frame })
    return snapshot
  }

  async function serialize(): Promise<Replay> {
    const runId = requireActiveRunId()
    const requestId = allocateRequestId()
    const reply = await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'serialize',
    })
    if (reply.type !== 'replay') {
      throw new SimulationClientError('invalid', `Expected replay reply, received ${reply.type}`, {
        requestId,
        runId,
        tick: reply.tick,
      })
    }
    return reply.replay
  }

  function getDiagnostics(): SimulationClientDiagnostics {
    return Object.freeze({
      seenRunIdsSize: seenRunIds.size,
      maxSeenRunIds: MAX_SEEN_RUN_IDS,
      retainedEvents: state.events.length,
      retainedRejections: state.rejections.length,
      retainedErrors: state.errors.length,
      pendingRequests: pending.size,
      emptyEventBatchesSkipped,
      lagReportsReceived,
      droppedDebtReports,
      slowWorkReports,
      staleFramesDropped: state.staleFramesDropped,
      outOfOrderEventsDropped: state.outOfOrderEventsDropped,
    })
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    stopLagPolling()
    try {
      if (transportFailure === null) releaseTransport()
    } finally {
      superseded.clear()
      cancelPending('Simulation client was disposed', 'terminated')
      pendingTransition = null
      lagAnchorMs = null
      seenRunIds.clear()
      setState({
        disposed: true,
        snapshot: null,
        events: Object.freeze([]),
        goalCrossings: Object.freeze([]),
        rejections: Object.freeze([]),
        errors: Object.freeze([]),
        lag: initialLag(defaultMaxCatchUpTicks),
        paused: true,
        status: 'disposed',
      })
      stateListeners.clear()
      eventListeners.clear()
      rejectionListeners.clear()
      errorListeners.clear()
      lagListeners.clear()
    }
  }

  return {
    getState: () => state,
    getDiagnostics,
    subscribe(listener) {
      if (disposed) return () => {}
      stateListeners.add(listener)
      return () => { stateListeners.delete(listener) }
    },
    onEvents(listener) {
      if (disposed) return () => {}
      eventListeners.add(listener)
      return () => { eventListeners.delete(listener) }
    },
    onRejection(listener) {
      if (disposed) return () => {}
      rejectionListeners.add(listener)
      return () => { rejectionListeners.delete(listener) }
    },
    onError(listener) {
      if (disposed) return () => {}
      errorListeners.add(listener)
      return () => { errorListeners.delete(listener) }
    },
    onLag(listener) {
      if (disposed) return () => {}
      lagListeners.add(listener)
      return () => { lagListeners.delete(listener) }
    },
    start,
    reset,
    restore,
    dispatch,
    pause,
    resume,
    step,
    setSpeed,
    serialize,
    measureLag,
    dispose,
  }
}
