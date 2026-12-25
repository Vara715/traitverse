import { Run } from '@traitverse/core/simulation/run'
import type { Rejection } from '@traitverse/core/simulation/run'
import { committedReplay, rebuild } from '@traitverse/core/simulation/replay'
import type { SimulationTelemetry } from '@traitverse/core/simulation/subsystems'
import {
  LIMITS,
  PROTOCOL_VERSION,
  RunIdSchema,
  parseWorkerRequest,
  parseWorkerResponse,
} from '@traitverse/schema/index'
import type {
  CommandEnvelope,
  Configuration,
  Event,
  RunId,
  Simulation,
  Snapshot,
  WorkerRequest,
  WorkerResponse,
} from '@traitverse/schema/index'
import { ZodError } from 'zod'
import {
  DEFAULT_LAG_REPORT_INTERVAL_MS,
  DEFAULT_MAX_CATCH_UP_TICKS,
  TickScheduler,
  formatLagMessage,
} from './scheduler'
import type { LagReport, SchedulerClock, SpeedMultiplier } from './scheduler'

export type WorkerErrorCode = 'invalid' | 'staleRun' | 'conflict' | 'limit'
type ErrorPath = (string | number)[]

export interface WorkerRuntimeOptions {
  readonly emit: (response: WorkerResponse) => void
  readonly onTelemetry?: ((telemetry: SimulationTelemetry) => void) | undefined
  readonly onLag?: ((report: LagReport) => void) | undefined
  readonly clock?: SchedulerClock | undefined
  readonly speed?: SpeedMultiplier | undefined
  readonly maxCatchUpTicks?: number | undefined
  readonly lagReportIntervalMs?: number | undefined
}

const FALLBACK_RUN_ID = 'run:none' as RunId
const MAX_REMEMBERED_RUN_IDS = 1024

function truncateMessage(message: string): string {
  const trimmed = message.trim()
  if (!trimmed) return 'Unexpected error'
  return trimmed.length <= 512 ? trimmed : trimmed.slice(0, 512)
}

function sanitizePath(path: readonly (string | number)[]): ErrorPath {
  const result: ErrorPath = []
  for (const segment of path) {
    if (result.length >= LIMITS.jsonDepth) break
    if (typeof segment === 'number') {
      if (Number.isSafeInteger(segment) && segment >= 0 && segment <= LIMITS.tick) {
        result.push(segment)
      } else {
        result.push(String(segment).slice(0, 80))
      }
    } else {
      result.push(segment.slice(0, 80))
    }
  }
  return result
}

function readOwnDataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  if (!descriptor || !('value' in descriptor)) return undefined
  return descriptor.value
}

function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasAccessorProperty(target: object): boolean {
  for (const key of Object.keys(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    if (descriptor && (descriptor.get !== undefined || descriptor.set !== undefined)) {
      return true
    }
  }
  return false
}

function extractFallbackHeader(input: unknown, fallbackRunId: RunId): { requestId: number; runId: RunId } {
  if (!isPlainObject(input)) return { requestId: 0, runId: fallbackRunId }
  const rawRequestId = readOwnDataProperty(input, 'requestId')
  const requestId = typeof rawRequestId === 'number'
    && Number.isSafeInteger(rawRequestId)
    && rawRequestId >= 0
    && rawRequestId <= LIMITS.tick
    ? rawRequestId
    : 0
  const rawRunId = readOwnDataProperty(input, 'runId')
  const parsedRunId = RunIdSchema.safeParse(rawRunId)
  return {
    requestId,
    runId: parsedRunId.success ? parsedRunId.data : fallbackRunId,
  }
}

function errorMessageOf(error: unknown): string {
  if (error instanceof ZodError) {
    const first = error.issues[0]
    if (first) return truncateMessage(first.message)
  }
  if (error instanceof Error) return truncateMessage(error.message)
  return truncateMessage(String(error))
}

function rejectionErrorCode(rejection: Rejection): WorkerErrorCode {
  if (rejection.commandSequence === null) return 'invalid'
  if (/another run/i.test(rejection.reason)) return 'staleRun'
  if (/limit|full/i.test(rejection.reason)) return 'limit'
  if (/extends beyond|unknown action/i.test(rejection.reason)) return 'invalid'
  return 'conflict'
}

export class WorkerRuntime {
  private readonly emit: (response: WorkerResponse) => void
  private readonly onTelemetry: ((telemetry: SimulationTelemetry) => void) | undefined
  private readonly onLag: ((report: LagReport) => void) | undefined
  private readonly scheduler: TickScheduler
  private readonly usedRunIds = new Set<RunId>()
  private readonly requestIdByCommandSeq = new Map<number, number>()

  private run: Run | null = null
  private sim: Simulation | null = null
  private config: Configuration | null = null
  private runId: RunId | null = null
  private tick = 0
  private ended = false
  private paused = true
  private commandSequence = 0
  private pendingCommands = 0
  private pendingRejections: Rejection[] = []
  private lastTickFailed = false
  private lastBubbleSignature = ''
  private disposed = false

  constructor(options: WorkerRuntimeOptions) {
    this.emit = options.emit
    this.onTelemetry = options.onTelemetry
    this.onLag = options.onLag
    this.scheduler = new TickScheduler({
      onTick: () => this.executeOneTick(null),
      getTick: () => this.tick,
      canRun: () => !this.disposed && !this.paused && !this.ended && this.sim !== null,
      canStep: () => !this.disposed && !this.ended && this.sim !== null,
      onLag: (report) => this.handleLag(report),
      onError: (error) => {
        this.paused = true
        this.emitError(0, this.runId ?? FALLBACK_RUN_ID, this.tick, 'conflict', ['runtime'], errorMessageOf(error))
      },
      clock: options.clock,
      speed: options.speed,
      maxCatchUpTicks: options.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS,
      lagReportIntervalMs: options.lagReportIntervalMs ?? DEFAULT_LAG_REPORT_INTERVAL_MS,
    })
  }

  getRunId(): RunId | null {
    return this.runId
  }

  getTick(): number {
    return this.tick
  }

  isPaused(): boolean {
    return this.paused
  }

  isEnded(): boolean {
    return this.ended
  }

  getSpeed(): SpeedMultiplier {
    return this.scheduler.getSpeed()
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getLastLagReport(): LagReport | null {
    return this.scheduler.getLastLagReport()
  }

  getTelemetry(): SimulationTelemetry | null {
    if (this.disposed || !this.run) return null
    return this.run.telemetry()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.paused = true
    this.scheduler.dispose()
    this.run = null
    this.sim = null
    this.config = null
    this.requestIdByCommandSeq.clear()
    this.pendingRejections = []
    this.usedRunIds.clear()
  }

  handleMessage(input: unknown): void {
    if (this.disposed) return
    if (isPlainObject(input) && hasAccessorProperty(input)) {
      const fallback = extractFallbackHeader(input, this.runId ?? FALLBACK_RUN_ID)
      this.emitError(fallback.requestId, fallback.runId, this.tick, 'invalid', ['message'], 'Incoming message must contain plain data properties')
      return
    }
    let request: WorkerRequest
    try {
      request = parseWorkerRequest(input)
    } catch (error) {
      const fallback = extractFallbackHeader(input, this.runId ?? FALLBACK_RUN_ID)
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'invalid'
      const path = error instanceof ZodError ? (error.issues[0]?.path ?? []) : ['message']
      this.emitError(fallback.requestId, fallback.runId, this.tick, code, path, errorMessageOf(error))
      return
    }
    switch (request.type) {
      case 'start':
        this.handleStart(request)
        break
      case 'reset':
        this.handleReset(request)
        break
      case 'restore':
        this.handleRestore(request)
        break
      case 'dispatch':
        this.handleDispatch(request)
        break
      case 'pause':
        this.handlePause(request)
        break
      case 'resume':
        this.handleResume(request)
        break
      case 'step':
        this.handleStep(request)
        break
      case 'speed':
        this.handleSpeed(request)
        break
      case 'serialize':
        this.handleSerialize(request)
        break
    }
  }

  reportProtocolError(message: string, path: readonly (string | number)[] = ['message']): void {
    if (this.disposed) return
    this.emitError(0, this.runId ?? FALLBACK_RUN_ID, this.tick, 'invalid', path, message)
  }

  advanceTicks(count: number): number {
    if (this.disposed) throw new Error('Worker runtime has been disposed')
    if (!this.paused) throw new Error('Pause before advancing ticks directly')
    return this.scheduler.advanceTicks(count)
  }

  flushScheduler(nowMs?: number): LagReport | null {
    if (this.disposed) return null
    return this.scheduler.flush(nowMs)
  }

  private handleStart(request: Extract<WorkerRequest, { type: 'start' }>): void {
    if (this.runId === request.runId || this.usedRunIds.has(request.runId)) {
      this.emitError(
        request.requestId,
        request.runId,
        this.tick,
        'conflict',
        ['runId'],
        'Run ID has already been used',
      )
      return
    }
    let nextRun: Run
    try {
      nextRun = new Run(request.config, request.runId)
    } catch (error) {
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'invalid'
      this.emitError(request.requestId, request.runId, this.tick, code, ['config'], errorMessageOf(error))
      return
    }
    this.installRun(nextRun, request.config, request.runId, 0)
    const snapshot = this.sim!.snapshot()
    this.tick = snapshot.tick
    this.ended = snapshot.status === 'ended'
    this.emitFrames(request.runId, snapshot, [], request.requestId)
    this.emitTelemetry(true)
    this.emitAck(request.requestId, request.runId)
  }

  private handleReset(request: Extract<WorkerRequest, { type: 'reset' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.config) return
    if (this.usedRunIds.has(request.newRunId)) {
      this.emitError(
        request.requestId,
        request.runId,
        this.tick,
        'conflict',
        ['newRunId'],
        'Reset run ID has already been used',
      )
      return
    }
    let nextRun: Run
    try {
      nextRun = new Run(this.config, request.newRunId)
    } catch (error) {
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'conflict'
      this.emitError(request.requestId, request.runId, this.tick, code, ['newRunId'], errorMessageOf(error))
      return
    }
    this.installRun(nextRun, this.config, request.newRunId, 0)
    const snapshot = this.sim!.snapshot()
    this.tick = snapshot.tick
    this.ended = snapshot.status === 'ended'
    this.emitFrames(request.newRunId, snapshot, [], request.requestId)
    this.emitTelemetry(true)
    this.emitAck(request.requestId, request.newRunId)
  }

  private handleRestore(request: Extract<WorkerRequest, { type: 'restore' }>): void {
    let nextRun: Run
    try {
      nextRun = rebuild(request.replay)
    } catch (error) {
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'invalid'
      const path = error instanceof ZodError ? (error.issues[0]?.path ?? []) : ['replay']
      this.emitError(request.requestId, request.runId, this.tick, code, path, errorMessageOf(error))
      return
    }
    const nextCommandSequence = request.replay.commands.reduce(
      (max, envelope) => Math.max(max, envelope.sequence),
      0,
    )
    this.installRun(nextRun, request.replay.initialConfig, request.replay.runId, nextCommandSequence)
    const snapshot = this.sim!.snapshot()
    this.tick = snapshot.tick
    this.ended = snapshot.status === 'ended'
    this.emitFrames(request.replay.runId, snapshot, [], request.requestId)
    this.emitTelemetry(true)
    this.emitAck(request.requestId, request.replay.runId)
  }

  private handleDispatch(request: Extract<WorkerRequest, { type: 'dispatch' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.sim || !this.runId) return
    if (this.ended) {
      this.emitError(request.requestId, this.runId, this.tick, 'conflict', ['command'], 'Run has ended')
      return
    }
    if (this.tick >= LIMITS.tick || this.commandSequence >= LIMITS.tick) {
      this.emitError(request.requestId, this.runId, this.tick, 'limit', ['command'], 'Tick or command sequence limit reached')
      return
    }
    if (this.pendingCommands >= LIMITS.commands) {
      this.emitError(request.requestId, this.runId, this.tick, 'limit', ['command'], 'Command queue is full')
      return
    }
    const nextSequence = this.commandSequence + 1
    const envelope: CommandEnvelope = {
      runId: this.runId,
      tick: this.tick + 1,
      sequence: nextSequence,
      command: request.command,
    }
    try {
      this.sim.dispatch(envelope)
    } catch (error) {
      this.emitError(request.requestId, this.runId, this.tick, 'invalid', ['command'], errorMessageOf(error))
      return
    }
    const strayEvents = this.sim.events()
    const immediateRejections = this.pendingRejections.splice(0)
    if (strayEvents.length > 0) {
      const snapshot = this.sim.snapshot()
      this.tick = snapshot.tick
      this.ended = snapshot.status === 'ended'
      this.emitFrames(this.runId, snapshot, strayEvents, null)
    }
    if (immediateRejections.length > 0) {
      const rejection = immediateRejections[0]!
      this.emitError(
        request.requestId,
        this.runId,
        this.tick,
        rejectionErrorCode(rejection),
        rejection.commandSequence === null ? ['command'] : ['command', rejection.commandSequence],
        rejection.reason,
      )
      return
    }
    this.commandSequence = nextSequence
    this.pendingCommands++
    this.requestIdByCommandSeq.set(nextSequence, request.requestId)
    this.emitResponse({
      protocolVersion: PROTOCOL_VERSION,
      requestId: request.requestId,
      runId: this.runId,
      tick: this.tick,
      type: 'queued',
      envelope,
    })
  }

  private handlePause(request: Extract<WorkerRequest, { type: 'pause' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    this.paused = true
    this.scheduler.pause()
    this.emitAck(request.requestId, request.runId)
  }

  private handleResume(request: Extract<WorkerRequest, { type: 'resume' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (this.ended) {
      this.paused = true
      this.scheduler.pause()
      this.emitAck(request.requestId, request.runId)
      return
    }
    this.paused = false
    this.scheduler.start()
    this.emitAck(request.requestId, request.runId)
  }

  private handleStep(request: Extract<WorkerRequest, { type: 'step' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.paused) {
      this.emitError(request.requestId, request.runId, this.tick, 'conflict', ['type'], 'Pause before stepping')
      return
    }
    if (this.ended) {
      this.emitAck(request.requestId, request.runId)
      return
    }
    this.lastTickFailed = false
    try {
      this.scheduler.stepOnce()
    } catch (error) {
      this.emitError(request.requestId, request.runId, this.tick, 'conflict', ['type'], errorMessageOf(error))
      return
    }
    if (!this.lastTickFailed) {
      this.emitAck(request.requestId, request.runId)
    }
  }

  private handleSpeed(request: Extract<WorkerRequest, { type: 'speed' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    this.scheduler.setSpeed(request.multiplier)
    this.emitAck(request.requestId, request.runId)
  }

  private handleSerialize(request: Extract<WorkerRequest, { type: 'serialize' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.sim || !this.runId) return
    try {
      const replay = this.sim.serialize()
      this.emitResponse({
        protocolVersion: PROTOCOL_VERSION,
        requestId: request.requestId,
        runId: this.runId,
        tick: replay.throughTick,
        type: 'replay',
        replay,
      })
    } catch (error) {
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'invalid'
      const path = error instanceof ZodError ? (error.issues[0]?.path ?? []) : ['replay']
      this.emitError(request.requestId, this.runId, this.tick, code, path, errorMessageOf(error))
    }
  }

  private executeOneTick(requestId: number | null): boolean {
    if (this.disposed || !this.sim || !this.runId || this.ended) return false
    const activeRunId = this.runId
    const activeRequestIds = new Map(this.requestIdByCommandSeq)
    this.requestIdByCommandSeq.clear()
    this.pendingCommands = 0

    try {
      this.sim.step()
      const events = this.sim.events()
      const rejections = this.pendingRejections.splice(0)
      const snapshot = this.sim.snapshot()
      this.tick = snapshot.tick
      this.ended = snapshot.status === 'ended'
      if (this.ended) this.paused = true

      this.emitFrames(activeRunId, snapshot, events, requestId)
      this.emitTelemetry(this.ended || this.tick % 6 === 0)
      for (const rejection of rejections) {
        const mappedRequestId = rejection.commandSequence === null
          ? 0
          : (activeRequestIds.get(rejection.commandSequence) ?? 0)
        this.emitError(
          mappedRequestId,
          activeRunId,
          rejection.tick,
          rejectionErrorCode(rejection),
          rejection.commandSequence === null ? ['command'] : ['command', rejection.commandSequence],
          rejection.reason,
        )
      }
      return !this.ended
    } catch (error) {
      this.lastTickFailed = true
      this.paused = true
      this.scheduler.pause()
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'conflict'
      this.emitError(requestId ?? 0, activeRunId, this.tick, code, ['runtime'], errorMessageOf(error))
      return false
    }
  }

  private handleLag(report: LagReport): void {
    if (this.disposed) return
    if (this.onLag) this.onLag(report)
    if (this.runId) {
      this.emitError(0, this.runId, this.tick, 'limit', ['scheduler', 'lag'], formatLagMessage(report))
    }
  }

  private emitTelemetry(force: boolean): void {
    if (this.disposed || !this.onTelemetry || !this.run) return
    if (!force) {
      const bubbleSig = this.run.social.dialogue.history.at(-1)?.id ?? ''
      if (bubbleSig === this.lastBubbleSignature) return
      this.lastBubbleSignature = bubbleSig
    } else {
      this.lastBubbleSignature = this.run.social.dialogue.history.at(-1)?.id ?? ''
    }
    this.onTelemetry(this.run.telemetry())
  }

  private installRun(
    nextRun: Run,
    nextConfig: Configuration,
    nextRunId: RunId,
    nextCommandSequence: number,
  ): void {
    this.paused = true
    this.scheduler.pause()
    this.scheduler.resetClock()
    this.run = nextRun
    this.config = nextConfig
    this.runId = nextRunId
    this.rememberRunId(nextRunId)
    this.commandSequence = nextCommandSequence
    this.pendingCommands = 0
    this.requestIdByCommandSeq.clear()
    this.pendingRejections = []
    this.lastTickFailed = false
    this.lastBubbleSignature = ''
    this.sim = {
      dispatch: (envelope) => nextRun.dispatch(envelope),
      step: () => nextRun.step(),
      snapshot: () => nextRun.snapshot(),
      serialize: () => committedReplay(nextRun),
      restore: (record) => {
        const rebuilt = rebuild(record)
        this.run = rebuilt
      },
      events: () => {
        const events: Event[] = []
        for (const e of nextRun.drain()) {
          if (e.type === 'commandRejected') {
            if (this.runId === nextRunId && e.runId === nextRunId) {
              this.pendingRejections.push(e)
            }
          } else {
            events.push(e)
          }
        }
        return events
      },
    }
  }

  private rememberRunId(runId: RunId): void {
    if (this.usedRunIds.has(runId)) return
    this.usedRunIds.add(runId)
    if (this.usedRunIds.size > MAX_REMEMBERED_RUN_IDS) {
      const oldest = this.usedRunIds.values().next()
      if (!oldest.done) this.usedRunIds.delete(oldest.value)
    }
  }

  private requireActiveRun(requestId: number, runId: RunId): boolean {
    if (!this.run || !this.sim || !this.runId) {
      this.emitError(requestId, runId, this.tick, 'conflict', ['runId'], 'No active run; start or restore first')
      return false
    }
    if (this.runId !== runId) {
      this.emitError(requestId, runId, this.tick, 'staleRun', ['runId'], 'Run ID does not match the active run')
      return false
    }
    return true
  }

  private emitFrames(
    runId: RunId,
    snapshot: Snapshot,
    events: readonly Event[],
    requestId: number | null,
  ): void {
    if (events.length === 0) {
      this.emitResponse({
        protocolVersion: PROTOCOL_VERSION,
        requestId,
        runId,
        tick: snapshot.tick,
        type: 'frame',
        snapshot,
        events: [],
      })
      return
    }
    for (let i = 0; i < events.length; i += LIMITS.frameEvents) {
      this.emitResponse({
        protocolVersion: PROTOCOL_VERSION,
        requestId,
        runId,
        tick: snapshot.tick,
        type: 'frame',
        snapshot,
        events: events.slice(i, i + LIMITS.frameEvents),
      })
    }
  }

  private emitAck(requestId: number, runId: RunId): void {
    this.emitResponse({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      tick: this.tick,
      type: 'ack',
    })
  }

  private emitError(
    requestId: number,
    runId: RunId,
    tick: number,
    code: WorkerErrorCode,
    path: readonly (string | number)[],
    message: string,
  ): void {
    this.emitResponse({
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      runId,
      tick,
      type: 'error',
      code,
      path: sanitizePath(path),
      message: truncateMessage(message),
    })
  }

  private emitResponse(response: WorkerResponse): void {
    if (this.disposed) return
    let validated: WorkerResponse
    try {
      validated = parseWorkerResponse(response)
    } catch (error) {
      const message = errorMessageOf(error)
      const fallback: WorkerResponse = {
        protocolVersion: PROTOCOL_VERSION,
        requestId: response.requestId ?? 0,
        runId: response.runId,
        tick: response.tick,
        type: 'error',
        code: /bytes|limit/i.test(message) ? 'limit' : 'invalid',
        path: ['response'],
        message,
      }
      this.emit(parseWorkerResponse(fallback))
      return
    }
    this.emit(validated)
  }
}

export function createWorkerRuntime(options: WorkerRuntimeOptions): WorkerRuntime {
  return new WorkerRuntime(options)
}
