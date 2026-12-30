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
  Event,
  RunId,
  Snapshot,
  WorkerRequest,
  WorkerResponse,
} from '@traitverse/schema/index'
import { ZodError } from 'zod'
import { MAX_PENDING_REQUESTS, presentationStride } from './delivery'
import {
  DEFAULT_LAG_REPORT_INTERVAL_MS,
  DEFAULT_MAX_CATCH_UP_TICKS,
  DEFAULT_MAX_TURN_DURATION_MS,
  TickScheduler,
  defaultSchedulerClock,
  formatLagMessage,
} from './scheduler'
import type { LagReport, SchedulerClock, SchedulerMetrics, SpeedMultiplier } from './scheduler'

export const DEFAULT_TELEMETRY_INTERVAL_MS = 120

export type WorkerErrorCode = 'invalid' | 'staleRun' | 'conflict' | 'limit'
type ErrorPath = (string | number)[]

export interface WorkerRuntimeMetrics {
  readonly scheduler: SchedulerMetrics
  readonly framesEmitted: number
  readonly snapshotsSkipped: number
  readonly maxPendingCommands: number
  readonly telemetryEmitted: number
  readonly telemetrySkippedNoConsumer: number
  readonly telemetryThrottled: number
  readonly commandsQueued: number
  readonly commandsRejected: number
  readonly pendingCommands: number
  readonly rememberedRunIds: number
  readonly mappedRequestIds: number
  readonly pendingRejections: number
}

export interface WorkerRuntimeOptions {
  readonly emit: (response: WorkerResponse) => void
  /** Sample event-free running ticks at a nominal 60 Hz in the browser. */
  readonly thinFrames?: boolean | undefined
  readonly canDeliver?: (() => boolean) | undefined
  readonly onTelemetry?: ((telemetry: SimulationTelemetry, transitionRequestId: number) => void) | undefined
  readonly shouldEmitTelemetry?: (() => boolean) | undefined
  /** Check transport credit before building a due telemetry payload. */
  readonly canSendTelemetry?: (() => boolean) | undefined
  readonly onLag?: ((report: LagReport) => void) | undefined
  readonly clock?: SchedulerClock | undefined
  readonly speed?: SpeedMultiplier | undefined
  readonly maxCatchUpTicks?: number | undefined
  readonly maxTurnDurationMs?: number | undefined
  readonly lagReportIntervalMs?: number | undefined
  readonly telemetryIntervalMs?: number | undefined
}

const FALLBACK_RUN_ID = 'run:none' as RunId
const MAX_REMEMBERED_RUN_IDS = 1024

function validateNonNegativeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`)
  }
  return value
}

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
  private readonly onTelemetry: WorkerRuntimeOptions['onTelemetry']
  private readonly shouldEmitTelemetry: () => boolean
  private readonly canSendTelemetry: () => boolean
  private readonly onLag: ((report: LagReport) => void) | undefined
  private readonly clock: SchedulerClock
  private readonly telemetryIntervalMs: number
  private readonly scheduler: TickScheduler
  private readonly usedRunIds = new Set<RunId>()
  private readonly thinFrames: boolean
  private requestIdByCommandSeq = new Map<number, number>()

  private run: Run | null = null
  private transitionRequestId = 0
  private maxPendingCommands = 0
  private lastFrameTick = 0
  private snapshotsSkipped = 0
  private runId: RunId | null = null
  private tick = 0
  private ended = false
  private paused = true
  private pendingRejections: Rejection[] = []
  private lastTickFailed = false
  private lastBubbleSignature = ''
  private inFlush = false
  private telemetryDirty = false
  private lastTelemetryTick = -1
  private lastTelemetryAtMs: number | null = null
  private framesEmitted = 0
  private telemetryEmitted = 0
  private telemetrySkippedNoConsumer = 0
  private telemetryThrottled = 0
  private commandsQueued = 0
  private commandsRejected = 0
  private disposed = false
  private processing = false
  private readonly nestedRequests: WorkerRequest[] = []
  private requestTimer: { handle: unknown } | null = null

  constructor(options: WorkerRuntimeOptions) {
    this.emit = options.emit
    this.thinFrames = options.thinFrames ?? false
    this.onTelemetry = options.onTelemetry
    this.shouldEmitTelemetry = options.shouldEmitTelemetry ?? (() => true)
    this.canSendTelemetry = options.canSendTelemetry ?? (() => true)
    this.onLag = options.onLag
    this.clock = options.clock ?? defaultSchedulerClock
    this.telemetryIntervalMs = validateNonNegativeInt(
      options.telemetryIntervalMs ?? DEFAULT_TELEMETRY_INTERVAL_MS,
      'telemetryIntervalMs',
    )
    this.scheduler = new TickScheduler({
      onTick: () => this.processTurn(null),
      getTick: () => this.tick,
      canRun: () => !this.disposed && !this.paused && !this.ended && this.run !== null,
      canDeliver: options.canDeliver,
      canStep: () => !this.disposed && !this.ended && this.run !== null,
      onLag: (report) => this.handleLag(report),
      onFlushStart: () => {
        this.inFlush = true
      },
      onFlushEnd: () => {
        this.inFlush = false
        this.flushDeferredTelemetry()
      },
      onError: (error) => {
        this.inFlush = false
        this.telemetryDirty = false
        this.lastTelemetryTick = -1
        this.paused = true
        this.emitError(0, this.runId ?? FALLBACK_RUN_ID, this.tick, 'conflict', ['runtime'], errorMessageOf(error))
      },
      clock: this.clock,
      speed: options.speed,
      maxCatchUpTicks: options.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS,
      maxTurnDurationMs: options.maxTurnDurationMs ?? DEFAULT_MAX_TURN_DURATION_MS,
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

  refreshTelemetry(): void {
    if (this.run && this.hasTelemetryConsumer()) this.sendTelemetryNow()
  }

  getMetrics(): WorkerRuntimeMetrics {
    return {
      scheduler: this.scheduler.getMetrics(),
      framesEmitted: this.framesEmitted,
      snapshotsSkipped: this.snapshotsSkipped,
      maxPendingCommands: this.maxPendingCommands,
      telemetryEmitted: this.telemetryEmitted,
      telemetrySkippedNoConsumer: this.telemetrySkippedNoConsumer,
      telemetryThrottled: this.telemetryThrottled,
      commandsQueued: this.commandsQueued,
      commandsRejected: this.commandsRejected,
      pendingCommands: this.run?.pending.length ?? 0,
      rememberedRunIds: this.usedRunIds.size,
      mappedRequestIds: this.requestIdByCommandSeq.size,
      pendingRejections: this.pendingRejections.length,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.paused = true
    this.inFlush = false
    this.telemetryDirty = false
    this.lastTelemetryTick = -1
    this.lastTelemetryAtMs = null
    this.lastBubbleSignature = ''
    this.scheduler.dispose()
    if (this.requestTimer) this.clock.clearTimeout(this.requestTimer.handle)
    this.requestTimer = null
    this.nestedRequests.length = 0
    this.run = null
    this.maxPendingCommands = 0
    this.runId = null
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
    if (this.processing || this.requestTimer) {
      if (this.nestedRequests.length >= MAX_PENDING_REQUESTS) {
        this.emitError(request.requestId, request.runId, this.tick, 'limit', ['request'], 'Too many nested worker requests')
      } else {
        this.nestedRequests.push(request)
      }
      return
    }
    this.processTurn(request)
  }

  // Direct transports can synchronously submit commands from a frame listener.
  // Finish this tick's frame, rejections and acknowledgement before processing
  // them. Keep processed slots charged until the turn ends to bound recursion.
  private processTurn(request: WorkerRequest | null): boolean {
    this.processing = true
    let consumed = 0
    try {
      const keepGoing = request === null ? this.executeOneTick(null) : false
      if (request) this.processRequest(request)
      for (const nested of this.nestedRequests) {
        // A listener can pause and request many steps in one catch-up tick.
        // Give each explicit step its own turn and keep later commands FIFO.
        if (nested.type === 'step' && this.paused) break
        consumed++
        this.processRequest(nested)
      }
      return keepGoing && consumed === this.nestedRequests.length
    } finally {
      this.processing = false
      if (consumed) this.nestedRequests.splice(0, consumed)
      if (this.nestedRequests.length) {
        const timer: { handle: unknown } = { handle: null }
        this.requestTimer = timer
        timer.handle = this.clock.setTimeout(() => {
          if (this.requestTimer !== timer) return
          this.requestTimer = null
          this.processTurn(this.nestedRequests.shift()!)
        }, 0)
      }
    }
  }

  private processRequest(request: WorkerRequest): void {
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
    if (this.processing || this.requestTimer) throw new Error('Cannot advance ticks during worker delivery')
    if (!this.paused) throw new Error('Pause before advancing ticks directly')
    return this.scheduler.advanceTicks(count)
  }

  wakeScheduler(): void {
    this.scheduler.wake()
  }

  flushScheduler(nowMs?: number): LagReport | null {
    if (this.disposed || this.processing || this.requestTimer) return null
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
    this.installRun(nextRun, request.requestId)
  }

  private handleReset(request: Extract<WorkerRequest, { type: 'reset' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.run) return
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
      nextRun = new Run(this.run.config, request.newRunId)
    } catch (error) {
      const code: WorkerErrorCode = error instanceof RangeError ? 'limit' : 'conflict'
      this.emitError(request.requestId, request.runId, this.tick, code, ['newRunId'], errorMessageOf(error))
      return
    }
    this.installRun(nextRun, request.requestId)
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
    this.installRun(nextRun, request.requestId)
  }

  private handleDispatch(request: Extract<WorkerRequest, { type: 'dispatch' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.run || !this.runId) return
    if (this.ended) {
      this.emitError(request.requestId, this.runId, this.tick, 'conflict', ['command'], 'Run has ended')
      return
    }
    if (this.tick >= LIMITS.tick || this.run.commandSequence >= LIMITS.tick) {
      this.emitError(request.requestId, this.runId, this.tick, 'limit', ['command'], 'Tick or command sequence limit reached')
      return
    }
    if (this.run.pending.length >= this.maxPendingCommands) {
      this.commandsRejected++
      this.emitError(request.requestId, this.runId, this.tick, 'limit', ['command'], 'Command queue is full for this tick')
      return
    }
    const nextSequence = this.run.commandSequence + 1
    const envelope: CommandEnvelope = {
      runId: this.runId,
      tick: this.tick + 1,
      sequence: nextSequence,
      command: request.command,
    }
    try {
      this.run.dispatch(envelope)
    } catch (error) {
      this.emitError(request.requestId, this.runId, this.tick, 'invalid', ['command'], errorMessageOf(error))
      return
    }
    const activeRunId = this.runId
    const active = this.run
    const strayEvents = this.drainEvents(active)
    const immediateRejections = this.pendingRejections.splice(0)
    if (strayEvents.length > 0) {
      const snapshot = this.run.snapshot()
      this.tick = snapshot.tick
      this.ended = snapshot.status === 'ended'
      this.emitFrames(activeRunId, snapshot, strayEvents, null)
      if (this.run !== active) return
    }
    if (immediateRejections.length > 0) {
      const rejection = immediateRejections[0]!
      this.commandsRejected++
      this.emitError(
        request.requestId,
        activeRunId,
        this.tick,
        rejectionErrorCode(rejection),
        rejection.commandSequence === null ? ['command'] : ['command', rejection.commandSequence],
        rejection.reason,
      )
      return
    }
    this.commandsQueued++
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
    const active = this.run
    this.paused = true
    this.scheduler.pause()
    this.scheduler.flushPendingLag()
    if (this.run !== active) return
    this.publishLatestFrame(request.requestId)
    if (this.run !== active) return
    if (this.lastTelemetryTick !== this.tick && this.hasTelemetryConsumer()) {
      this.sendTelemetryNow()
      if (this.run !== active) return
    }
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
    const active = this.run
    this.lastTickFailed = false
    this.executeOneTick(request.requestId)
    if (!this.lastTickFailed && this.run === active) this.emitAck(request.requestId, request.runId)
  }

  private handleSpeed(request: Extract<WorkerRequest, { type: 'speed' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    const active = this.run
    this.publishLatestFrame(request.requestId)
    if (this.run !== active) return
    this.scheduler.setSpeed(request.multiplier)
    this.scheduler.flushPendingLag()
    if (this.run === active) this.emitAck(request.requestId, request.runId)
  }

  private handleSerialize(request: Extract<WorkerRequest, { type: 'serialize' }>): void {
    if (!this.requireActiveRun(request.requestId, request.runId)) return
    if (!this.run || !this.runId) return
    try {
      const replay = committedReplay(this.run)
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
    if (this.disposed || !this.run || !this.runId || this.ended) return false
    const activeRunId = this.runId
    const activeRun = this.run
    const activeRequestIds = this.requestIdByCommandSeq
    if (activeRequestIds.size) this.requestIdByCommandSeq = new Map()

    const isExplicitStep = requestId !== null
    try {
      activeRun.step()
      const events = this.drainEvents(activeRun)
      const rejections = this.pendingRejections
      if (rejections.length) this.pendingRejections = []
      this.tick = activeRun.tick
      this.ended = activeRun.ended
      if (this.ended) this.paused = true

      const stride = presentationStride(this.getSpeed())
      if (this.thinFrames && this.inFlush && !isExplicitStep && !this.ended
          && !events.length && !rejections.length && this.tick - this.lastFrameTick < stride) {
        this.snapshotsSkipped++
      } else {
        this.emitFrames(activeRunId, activeRun.snapshot(), events, requestId)
        if (this.run !== activeRun) return false
      }

      this.emitTelemetry(this.ended || isExplicitStep || this.tick % 6 === 0)
      if (this.run !== activeRun) return false

      for (const rejection of rejections) {
        if (this.run !== activeRun) return false
        this.commandsRejected++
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
      return !this.ended && !this.disposed && this.run === activeRun
    } catch (error) {
      if (this.run !== activeRun) return false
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
    const active = this.run
    this.onLag?.(report)
    if (this.run === active && this.runId) {
      this.emitError(0, this.runId, this.tick, 'limit', ['scheduler', 'lag'], formatLagMessage(report))
    }
  }

  private hasTelemetryConsumer(): boolean {
    return this.onTelemetry !== undefined && this.shouldEmitTelemetry()
  }

  private emitTelemetry(force: boolean): void {
    if (this.disposed || !this.run) return
    if (!this.hasTelemetryConsumer()) {
      this.telemetrySkippedNoConsumer++
      return
    }
    if (!force && (this.run.social.dialogue.history.at(-1)?.id ?? '') === this.lastBubbleSignature) return
    if (this.inFlush) this.telemetryDirty = true
    else this.sendTelemetryNow()
  }

  private flushDeferredTelemetry(): void {
    if (!this.telemetryDirty || this.disposed || !this.run || this.lastTickFailed) return
    if (!this.hasTelemetryConsumer()) {
      this.telemetrySkippedNoConsumer++
      this.telemetryDirty = false
      return
    }
    const now = this.clock.now()
    if (!this.ended && !this.paused && this.lastTelemetryAtMs !== null && now >= this.lastTelemetryAtMs
        && now - this.lastTelemetryAtMs < this.telemetryIntervalMs) {
      this.telemetryThrottled++
      return
    }
    this.sendTelemetryNow()
  }

  private sendTelemetryNow(): void {
    if (!this.onTelemetry || !this.run || !this.canSendTelemetry()) return
    this.lastBubbleSignature = this.run.social.dialogue.history.at(-1)?.id ?? ''
    this.telemetryDirty = false
    this.lastTelemetryTick = this.tick
    const now = this.clock.now()
    if (Number.isFinite(now)) this.lastTelemetryAtMs = now
    this.telemetryEmitted++
    this.onTelemetry(this.run.telemetry(), this.transitionRequestId)
  }

  private drainEvents(run: Run): Event[] {
    const events: Event[] = []
    for (const event of run.drain()) {
      if (event.type === 'commandRejected') this.pendingRejections.push(event)
      else events.push(event)
    }
    return events
  }

  private publishLatestFrame(requestId: number): void {
    if (this.run && this.lastFrameTick !== this.tick) {
      this.emitFrames(this.run.id, this.run.snapshot(), [], requestId)
    }
  }

  private installRun(nextRun: Run, requestId: number): void {
    this.paused = true
    this.inFlush = false
    this.scheduler.pause()
    this.scheduler.resetClock()
    this.run = nextRun
    this.transitionRequestId = requestId
    this.runId = nextRun.id
    this.tick = nextRun.tick
    this.ended = nextRun.ended
    this.rememberRunId(nextRun.id)
    // Run publishes into a bounded outbox before we can drain it. Reserve
    // one decision per actor, all simultaneous crossings and the end event.
    const crossings = nextRun.config.runtime?.ruleset?.objectives.length ?? 1
    this.maxPendingCommands = Math.min(LIMITS.commands,
      LIMITS.frameEvents - nextRun.actors.length * (1 + crossings) - 1)
    this.requestIdByCommandSeq.clear()
    this.pendingRejections = []
    this.lastTickFailed = false
    this.lastBubbleSignature = ''
    this.telemetryDirty = false
    this.lastTelemetryTick = -1
    this.lastTelemetryAtMs = null
    this.emitFrames(nextRun.id, nextRun.snapshot(), [], requestId)
    if (this.run !== nextRun) return
    this.emitTelemetry(true)
    if (this.run === nextRun) this.emitAck(requestId, nextRun.id)
  }

  private rememberRunId(runId: RunId): void {
    if (this.usedRunIds.has(runId)) {
      this.usedRunIds.delete(runId)
      this.usedRunIds.add(runId)
      return
    }
    this.usedRunIds.add(runId)
    if (this.usedRunIds.size > MAX_REMEMBERED_RUN_IDS) {
      const oldest = this.usedRunIds.values().next()
      if (!oldest.done) this.usedRunIds.delete(oldest.value)
    }
  }

  private requireActiveRun(requestId: number, runId: RunId): boolean {
    if (!this.run || !this.runId) {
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
    this.lastFrameTick = snapshot.tick
    if (events.length === 0) {
      this.framesEmitted++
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
    const active = this.run
    for (let i = 0; i < events.length; i += LIMITS.frameEvents) {
      if (this.run !== active) return
      this.framesEmitted++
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
