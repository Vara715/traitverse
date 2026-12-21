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
  parseLagMessage,
} from '../worker/scheduler'
import type { SchedulerClock, SpeedMultiplier } from '../worker/scheduler'
import type { WorkerErrorCode } from '../worker/runtime'
import type {
  CommandRejection,
  LagState,
  SimulationClient,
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
  return state.events.filter((event): event is GoalCrossedEvent => event.type === 'goalCrossed')
}

export function selectFirstGoalCrossings(state: SimulationClientState): readonly GoalCrossedEvent[] {
  const seen = new Set<string>()
  const result: GoalCrossedEvent[] = []
  for (const event of state.events) {
    if (event.type !== 'goalCrossed') continue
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

const defaultClock: SchedulerClock = {
  now: () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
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
  const clock: SchedulerClock = options.clock ?? defaultClock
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
  let disposed = false
  let lagPollTimer: unknown = null
  let lagAnchorMs: number | null = null
  let lagAnchorTick = 0
  let pendingTransition: PendingTransition | null = null

  const seenRunIds = new Set<RunId>()
  const pending = new Map<number, PendingRequest>()
  const stateListeners = new Set<() => void>()
  const eventListeners = new Set<(events: readonly Event[], snapshot: Snapshot) => void>()
  const rejectionListeners = new Set<(rejection: CommandRejection) => void>()
  const errorListeners = new Set<(error: WorkerFailure) => void>()
  const lagListeners = new Set<(lag: LagState) => void>()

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

  function clearLagAnchor(resetTotals: boolean): LagState {
    lagAnchorMs = null
    lagAnchorTick = state.tick
    stopLagPolling()
    if (resetTotals) return initialLag(defaultMaxCatchUpTicks)
    return Object.freeze({
      ...state.lag,
      isLagging: false,
      backlogTicks: 0,
      droppedTicks: 0,
      behindMs: 0,
      expectedTick: state.tick,
      observedTick: state.tick,
    })
  }

  function setLagAnchor(nowMs: number, tick: number): void {
    lagAnchorMs = nowMs
    lagAnchorTick = tick
    scheduleLagPoll()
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
  }

  function sendRequest(
    request: WorkerRequest,
    transition?: Omit<PendingTransition, 'applied'>,
  ): Promise<WorkerResponse> {
    assertNotDisposed()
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
      cancelPending('Superseded by run transition', 'staleRun')
      pendingTransition = {
        ...transition,
        applied: false,
      }
      if (transition.kind === 'start') {
        setState({ status: 'starting' })
      }
    }

    return new Promise<WorkerResponse>((resolve, reject) => {
      const entry: PendingRequest = {
        requestId: validated.requestId,
        kind: validated.type,
        runId: validated.runId,
        speed: validated.type === 'speed' ? validated.multiplier : undefined,
        resolve,
        reject,
      }
      pending.set(validated.requestId, entry)
      setState({})
      try {
        transport.postMessage(validated)
      } catch (error) {
        pending.delete(validated.requestId)
        if (pendingTransition?.requestId === validated.requestId) {
          const prevStatus = pendingTransition.previousStatus
          pendingTransition = null
          setState({ status: prevStatus })
        } else {
          setState({})
        }
        const message = error instanceof Error ? error.message : String(error)
        const failure: WorkerFailure = {
          source: 'transport',
          runId: validated.runId,
          tick: state.tick,
          requestId: validated.requestId,
          code: 'workerError',
          path: ['transport'],
          message,
          receivedAtMs: clock.now(),
        }
        recordFailure(failure, 'error')
        reject(new SimulationClientError('workerError', message, {
          path: ['transport'],
          requestId: validated.requestId,
          runId: validated.runId,
          tick: state.tick,
        }))
      }
    })
  }

  function applyEventBatch(existing: readonly Event[], incoming: readonly Event[]): {
    events: readonly Event[]
    accepted: readonly Event[]
    lastSequence: number
    truncated: boolean
    droppedCount: number
    outOfOrderDropped: number
  } {
    let lastSequence = state.lastEventSequence
    let truncated = state.eventHistoryTruncated
    let droppedCount = state.droppedEventCount
    let outOfOrderDropped = 0
    const nextEvents = existing.slice()
    const accepted: Event[] = []

    for (const rawEvent of incoming) {
      if (rawEvent.sequence <= lastSequence) {
        outOfOrderDropped++
        continue
      }
      const event = freezeValue(rawEvent)
      lastSequence = event.sequence
      accepted.push(event)

      if (nextEvents.length >= maxEvents) {
        let evictIndex = nextEvents.findIndex((item) => item.type === 'decision')
        if (evictIndex < 0) {
          evictIndex = nextEvents.findIndex((item) => item.type !== 'goalCrossed' && item.type !== 'ended')
        }
        if (evictIndex >= 0) {
          nextEvents.splice(evictIndex, 1)
          truncated = true
          droppedCount++
        }
      }
      nextEvents.push(event)
    }

    return {
      events: Object.freeze(nextEvents),
      accepted: Object.freeze(accepted),
      lastSequence,
      truncated,
      droppedCount,
      outOfOrderDropped,
    }
  }

  function computeWallLag(nowMs: number, observedTick: number, baseLag: LagState): LagState {
    if (state.paused || state.status !== 'running' || lagAnchorMs === null) {
      return baseLag
    }
    const elapsedMs = Math.max(0, nowMs - lagAnchorMs)
    const ticksPerMs = (TICKS_PER_SECOND * state.speed) / 1000
    const expectedTick = lagAnchorTick + Math.floor(elapsedMs * ticksPerMs + 1e-9)
    const wallBacklog = Math.max(0, expectedTick - observedTick)
    const wallBehindMs = Math.round(wallBacklog / ticksPerMs)

    const cooldownExpired = baseLag.lastReportAtMs === null
      || nowMs - baseLag.lastReportAtMs >= lagClearCooldownMs
    const workerLagActive = baseLag.droppedTicks > 0 && !cooldownExpired
    const isLagging = wallBacklog >= lagThresholdTicks || workerLagActive
    const nextDropped = cooldownExpired && wallBacklog < lagThresholdTicks ? 0 : baseLag.droppedTicks
    const nextBehindMs = workerLagActive ? Math.max(baseLag.behindMs, wallBehindMs) : wallBehindMs
    const nextBacklog = workerLagActive ? Math.max(baseLag.backlogTicks, wallBacklog) : wallBacklog

    const candidate: LagState = Object.freeze({
      ...baseLag,
      isLagging,
      backlogTicks: nextBacklog,
      droppedTicks: nextDropped,
      behindMs: nextBehindMs,
      expectedTick,
      observedTick,
    })
    return lagEquals(baseLag, candidate) ? baseLag : candidate
  }

  function applyTransitionReset(targetRunId: RunId, tick: number, snapshot: Snapshot | null): void {
    seenRunIds.add(targetRunId)
    const ended = snapshot?.status === 'ended'
    const lag = clearLagAnchor(true)
    setState({
      runId: targetRunId,
      tick,
      paused: true,
      status: ended ? 'ended' : 'paused',
      snapshot,
      events: Object.freeze([]),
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

    if (isTransitionFrame && pendingTransition) {
      pendingTransition.applied = true
      const frozenSnapshot = freezeValue(response.snapshot)
      applyTransitionReset(response.runId, response.tick, frozenSnapshot)
      if (response.events.length > 0) {
        const batch = applyEventBatch(state.events, response.events)
        setState({
          events: batch.events,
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

    if (pendingTransition !== null && response.runId !== pendingTransition.targetRunId) {
      setState({ staleFramesDropped: state.staleFramesDropped + 1 })
      return
    }

    if (state.runId === null || response.runId !== state.runId || response.tick < state.tick) {
      setState({ staleFramesDropped: state.staleFramesDropped + 1 })
      return
    }

    const frozenSnapshot = freezeValue(response.snapshot)
    const batch = applyEventBatch(state.events, response.events)
    const ended = frozenSnapshot.status === 'ended'
    const nextPaused = ended ? true : state.paused
    const nextStatus: SimulationStatus = ended
      ? 'ended'
      : (nextPaused ? 'paused' : 'running')
    const nextLag = ended
      ? clearLagAnchor(false)
      : computeWallLag(nowMs, response.tick, state.lag)
    const lagChanged = nextLag !== state.lag
    const storedLag = nextLag.observedTick === response.tick
      ? nextLag
      : Object.freeze({ ...nextLag, observedTick: response.tick })

    setState({
      tick: response.tick,
      paused: nextPaused,
      status: nextStatus,
      snapshot: frozenSnapshot,
      events: batch.events,
      lastEventSequence: batch.lastSequence,
      eventHistoryTruncated: batch.truncated,
      droppedEventCount: batch.droppedCount,
      outOfOrderEventsDropped: state.outOfOrderEventsDropped + batch.outOfOrderDropped,
      lag: storedLag,
    })

    if (lagChanged) notifyLag(state.lag)
    if (batch.accepted.length > 0) {
      for (const listener of eventListeners) listener(batch.accepted, frozenSnapshot)
    }
  }

  function handleAck(response: Extract<WorkerResponse, { type: 'ack' }>): void {
    const entry = pending.get(response.requestId)
    if (!entry) return
    pending.delete(response.requestId)

    if (pendingTransition?.requestId === response.requestId) {
      const transition = pendingTransition
      pendingTransition = null
      if (!transition.applied) {
        applyTransitionReset(response.runId, response.tick, null)
      } else {
        setState({})
      }
      entry.resolve(response)
      return
    }

    if (entry.kind === 'pause') {
      const nextLag = clearLagAnchor(false)
      const nextStatus: SimulationStatus = state.snapshot?.status === 'ended' ? 'ended' : 'paused'
      setState({ paused: true, status: nextStatus, lag: nextLag })
    } else if (entry.kind === 'resume') {
      if (state.snapshot?.status === 'ended') {
        const nextLag = clearLagAnchor(false)
        setState({ paused: true, status: 'ended', lag: nextLag })
      } else {
        setState({ paused: false, status: 'running' })
        setLagAnchor(clock.now(), response.tick)
      }
    } else if (entry.kind === 'speed') {
      setState(entry.speed !== undefined ? { speed: entry.speed } : {})
      if (!state.paused && state.status === 'running') {
        setLagAnchor(clock.now(), state.tick)
      }
    } else {
      setState({})
    }

    entry.resolve(response)
  }

  function handleErrorResponse(response: Extract<WorkerResponse, { type: 'error' }>): void {
    const nowMs = clock.now()
    const entry = pending.get(response.requestId)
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

    const isStaleUnsolicited = !entry
      && state.runId !== null
      && response.runId !== state.runId
      && response.runId !== FALLBACK_RUN_ID
    if (isStaleUnsolicited) return

    if (isLagErrorPath(response.path)) {
      const parsed = parseLagMessage(response.message)
      if (parsed && parsed.droppedTicks > 0 && lagAnchorMs !== null) {
        lagAnchorTick -= parsed.droppedTicks
      }
      const nextLag: LagState = Object.freeze({
        isLagging: true,
        backlogTicks: parsed?.backlogTicks ?? Math.max(state.lag.backlogTicks, 1),
        droppedTicks: parsed?.droppedTicks ?? state.lag.droppedTicks,
        totalDroppedTicks: state.lag.totalDroppedTicks + (parsed?.droppedTicks ?? 0),
        behindMs: parsed?.behindMs ?? state.lag.behindMs,
        maxCatchUpTicks: parsed?.maxCatchUpTicks ?? state.lag.maxCatchUpTicks,
        expectedTick: Math.max(state.lag.expectedTick, response.tick + (parsed?.backlogTicks ?? 0)),
        observedTick: response.tick,
        lastReportAtMs: nowMs,
        lastMessage: response.message,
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
    if (disposed) return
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
        if (!entry) return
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
    if (disposed) return
    const message = error.message.trim() || 'Worker runtime error'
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
    setState({
      paused: true,
      status: 'error',
      lag: nextLag,
      errors: appendBounded(state.errors, Object.freeze(failure), maxErrors),
    })
    notifyError(failure)
    cancelPending(message, 'workerError')
  }

  function handleTransportMessageError(): void {
    if (disposed) return
    const message = 'Could not deserialize message from simulation worker'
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

  function requireActiveRunId(): RunId {
    assertNotDisposed()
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
    const nextLag = computeWallLag(current, state.tick, state.lag)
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
    if (startOptions?.speed !== undefined) {
      await setSpeed(startOptions.speed)
    }
    if (startOptions?.autoResume === true) {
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
    await sendRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      type: 'step',
    })
    return state.snapshot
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

  function dispose(): void {
    if (disposed) return
    disposed = true
    stopLagPolling()
    unsubMessage()
    unsubError()
    unsubMessageError()
    transport.terminate()
    cancelPending('Simulation client was disposed', 'terminated')
    pendingTransition = null
    lagAnchorMs = null
    setState({
      disposed: true,
      paused: true,
      status: 'disposed',
    })
    stateListeners.clear()
    eventListeners.clear()
    rejectionListeners.clear()
    errorListeners.clear()
    lagListeners.clear()
  }

  return {
    getState: () => state,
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
