import { aggregateExperiment, createRunRecord } from '../../../../packages/analytics/src/index'
import type {
  ExperimentBatchOptions,
  ExperimentBatchProgress,
  ExperimentBatchResult,
  ExperimentJob,
  ExperimentPlan,
  RunRecord,
} from '../../../../packages/analytics/src/types'
import {
  createCancelledJobRecord,
  createFailedJobRecord,
  runExperimentJob,
} from './headless'
import type { ExperimentWorkerRequest, ExperimentWorkerResponse } from './protocol'

export interface BatchWorkerLike {
  postMessage(message: ExperimentWorkerRequest): void
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  addEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  removeEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void
  terminate(): void
}

export interface ExperimentBatchPoolOptions extends ExperimentBatchOptions {
  readonly mode?: 'auto' | 'worker' | 'direct'
  readonly confidence?: number
  readonly cancelGraceMs?: number
  readonly createWorker?: () => BatchWorkerLike
}

export interface ExperimentBatchController {
  cancel(): void
}

export interface StartedExperimentBatch {
  readonly controller: ExperimentBatchController
  readonly promise: Promise<ExperimentBatchResult>
}

const DEFAULT_CANCEL_GRACE_MS = 250
const MAX_POOL_WORKERS = 16

function defaultMaxWorkers(): number {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const cores = nav && typeof nav.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
    ? Math.floor(nav.hardwareConcurrency)
    : 2
  return Math.max(1, Math.min(4, cores))
}

function clampMaxWorkers(requested: number | undefined, jobCount: number): number {
  const base = requested !== undefined && Number.isFinite(requested)
    ? Math.floor(requested)
    : defaultMaxWorkers()
  const bounded = Math.max(1, Math.min(MAX_POOL_WORKERS, base))
  return jobCount > 0 ? Math.min(bounded, jobCount) : bounded
}

function isWorkerResponse(value: unknown): value is ExperimentWorkerResponse {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.type === 'string'
}

export function createBrowserBatchWorker(): BatchWorkerLike {
  const worker = new Worker(new URL('./experiment.worker.ts', import.meta.url), {
    type: 'module',
  })
  const messageWrappers = new Map<(event: { readonly data: unknown }) => void, EventListener>()
  const errorWrappers = new Map<(event: { readonly message?: string }) => void, EventListener>()

  return {
    postMessage(message) {
      worker.postMessage(message)
    },
    addEventListener(type, listener) {
      if (type === 'message') {
        const msgListener = listener as (event: { readonly data: unknown }) => void
        const wrapped: EventListener = (event) => {
          const messageEvent = event as MessageEvent<unknown>
          msgListener({ data: messageEvent.data })
        }
        messageWrappers.set(msgListener, wrapped)
        worker.addEventListener('message', wrapped)
        return
      }
      const errListener = listener as (event: { readonly message?: string }) => void
      const wrapped: EventListener = (event) => {
        const errorEvent = event as ErrorEvent
        errListener({ message: errorEvent.message || 'Batch worker crashed.' })
      }
      errorWrappers.set(errListener, wrapped)
      worker.addEventListener('error', wrapped)
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        const msgListener = listener as (event: { readonly data: unknown }) => void
        const wrapped = messageWrappers.get(msgListener)
        if (wrapped) {
          worker.removeEventListener('message', wrapped)
          messageWrappers.delete(msgListener)
        }
        return
      }
      const errListener = listener as (event: { readonly message?: string }) => void
      const wrapped = errorWrappers.get(errListener)
      if (wrapped) {
        worker.removeEventListener('error', wrapped)
        errorWrappers.delete(errListener)
      }
    },
    terminate() {
      messageWrappers.clear()
      errorWrappers.clear()
      worker.terminate()
    },
  }
}

function createPartialCancelledRecord(job: ExperimentJob, lastTick: number): RunRecord {
  if (lastTick <= 0) {
    return createCancelledJobRecord(job)
  }
  return createRunRecord({
    runId: job.runId,
    index: job.index,
    seed: job.seed,
    rotation: job.rotation,
    startAssignments: job.startAssignments,
    config: job.config,
    status: 'cancelled',
    started: true,
    endReason: null,
    terminalTick: null,
    ticksSimulated: lastTick,
    durationMs: 0,
    cancelledAtTick: lastTick,
    error: null,
    createdAtMs: Date.now(),
  })
}

function buildProgress(
  total: number,
  recordsByIndex: ReadonlyMap<number, RunRecord>,
  queued: number,
  activeJobs: readonly {
    readonly runId: string
    readonly index: number
    readonly seed: number
    readonly rotation: number
    readonly tick: number
    readonly tickLimit: number | null
  }[],
): ExperimentBatchProgress {
  let completed = 0
  let terminal = 0
  let failed = 0
  let cancelled = 0
  let partial = 0
  for (const record of recordsByIndex.values()) {
    if (record.status === 'completed') completed += 1
    if (record.terminal) terminal += 1
    if (record.status === 'failed') failed += 1
    if (record.status === 'cancelled') cancelled += 1
    if (record.partial) partial += 1
  }
  return {
    total,
    completed,
    queued,
    active: activeJobs.length,
    terminal,
    failed,
    cancelled,
    partial,
    activeJobs,
  }
}

function orderRecords(plan: ExperimentPlan, recordsByIndex: ReadonlyMap<number, RunRecord>): RunRecord[] {
  const ordered: RunRecord[] = []
  for (const job of plan.runs) {
    const record = recordsByIndex.get(job.index)
    if (record) ordered.push(record)
  }
  return ordered
}

function resolveUseWorkers(options: ExperimentBatchPoolOptions): boolean {
  if (options.createWorker) return true
  if (options.mode === 'direct') return false
  if (options.mode === 'worker') return typeof Worker === 'function'
  return typeof Worker === 'function'
}

export function startExperimentBatch(
  plan: ExperimentPlan,
  options: ExperimentBatchPoolOptions = {},
): StartedExperimentBatch {
  const maxWorkers = clampMaxWorkers(options.maxWorkers, plan.runCount)
  const confidence = options.confidence ?? 0.95
  const cancelGraceMs = Math.max(0, Math.floor(options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS))
  const total = plan.runCount
  const recordsByIndex = new Map<number, RunRecord>()
  const queue: ExperimentJob[] = [...plan.runs]
  let cancelRequested = options.signal?.aborted === true
  let queuedCancelled = 0
  let workersCreated = 0
  let workersReleased = 0
  let disposed = false

  const emitProgress = (
    activeJobs: readonly {
      readonly runId: string
      readonly index: number
      readonly seed: number
      readonly rotation: number
      readonly tick: number
      readonly tickLimit: number | null
    }[],
  ): void => {
    options.onProgress?.(buildProgress(total, recordsByIndex, queue.length, activeJobs))
  }

  const finalizeQueuedAsCancelled = (): void => {
    while (queue.length > 0) {
      const job = queue.shift()!
      if (!recordsByIndex.has(job.index)) {
        recordsByIndex.set(job.index, createCancelledJobRecord(job))
        queuedCancelled += 1
      }
    }
  }

  let onCancel = (): void => {
    cancelRequested = true
    finalizeQueuedAsCancelled()
  }

  const signalListener = (): void => {
    onCancel()
  }
  if (options.signal && !options.signal.aborted) {
    options.signal.addEventListener('abort', signalListener, { once: true })
  }

  const detachSignal = (): void => {
    if (options.signal) {
      options.signal.removeEventListener('abort', signalListener)
    }
  }

  const buildResult = (activeWorkers: number): ExperimentBatchResult => {
    const orderedRecords = orderRecords(plan, recordsByIndex)
    const aggregate = aggregateExperiment(orderedRecords, {
      planned: plan.runCount,
      confidence,
    })
    const progress = buildProgress(total, recordsByIndex, 0, [])
    return {
      plan,
      records: orderedRecords,
      orderedRecords,
      aggregate,
      progress,
      cancelled: cancelRequested,
      cleanup: {
        maxWorkers,
        workersCreated,
        workersReleased,
        activeWorkers,
        queuedCancelled,
        disposed,
      },
    }
  }

  const promise = new Promise<ExperimentBatchResult>((resolve) => {
    if (total === 0) {
      disposed = true
      detachSignal()
      emitProgress([])
      resolve(buildResult(0))
      return
    }

    if (cancelRequested) {
      finalizeQueuedAsCancelled()
      disposed = true
      detachSignal()
      emitProgress([])
      resolve(buildResult(0))
      return
    }

    const useWorkers = resolveUseWorkers(options)

    if (!useWorkers) {
      interface DirectSlot {
        currentJob: ExperimentJob | null
        lastTick: number
        abort: AbortController | null
        released: boolean
      }
      const slots: DirectSlot[] = []
      const activeJobsList = () =>
        slots
          .filter((slot): slot is DirectSlot & { currentJob: ExperimentJob } => slot.currentJob !== null)
          .map(slot => ({
            runId: slot.currentJob.runId,
            index: slot.currentJob.index,
            seed: slot.currentJob.seed,
            rotation: slot.currentJob.rotation,
            tick: slot.lastTick,
            tickLimit: slot.currentJob.config.scenario.tickLimit,
          }))

      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        for (const slot of slots) {
          if (!slot.released) {
            slot.released = true
            slot.abort?.abort()
            slot.abort = null
            slot.currentJob = null
            workersReleased += 1
          }
        }
        disposed = true
        detachSignal()
        emitProgress([])
        resolve(buildResult(0))
      }

      onCancel = () => {
        if (cancelRequested) return
        cancelRequested = true
        finalizeQueuedAsCancelled()
        for (const slot of slots) {
          slot.abort?.abort()
        }
        emitProgress(activeJobsList())
      }

      const runSlot = async (slot: DirectSlot): Promise<void> => {
        for (;;) {
          if (cancelRequested || queue.length === 0) break
          const job = queue.shift()!
          const abort = new AbortController()
          slot.currentJob = job
          slot.lastTick = 0
          slot.abort = abort
          emitProgress(activeJobsList())
          try {
            const record = await runExperimentJob(job, {
              signal: abort.signal,
              sampleInterval: options.sampleInterval,
              yieldEveryMs: options.yieldEveryMs,
              onProgress: (tick) => {
                slot.lastTick = tick
                emitProgress(activeJobsList())
              },
            })
            recordsByIndex.set(job.index, record)
          } catch (error) {
            recordsByIndex.set(job.index, createFailedJobRecord(job, error))
          } finally {
            slot.currentJob = null
            slot.abort = null
          }
          emitProgress(activeJobsList())
        }
        if (!slot.released) {
          slot.released = true
          workersReleased += 1
        }
      }

      const slotCount = Math.min(maxWorkers, queue.length)
      const tasks: Promise<void>[] = []
      for (let i = 0; i < slotCount; i += 1) {
        workersCreated += 1
        const slot: DirectSlot = { currentJob: null, lastTick: 0, abort: null, released: false }
        slots.push(slot)
        tasks.push(runSlot(slot))
      }
      void Promise.all(tasks).then(finish)
      return
    }

    const createWorker = options.createWorker ?? createBrowserBatchWorker

    interface WorkerSlot {
      readonly worker: BatchWorkerLike
      readonly onMessage: (event: { readonly data: unknown }) => void
      readonly onError: (event: { readonly message?: string }) => void
      currentJob: ExperimentJob | null
      lastTick: number
      cancelTimer: ReturnType<typeof setTimeout> | null
      released: boolean
    }

    const activeSlots = new Set<WorkerSlot>()
    let settled = false

    const activeJobsList = () => {
      const list: {
        readonly runId: string
        readonly index: number
        readonly seed: number
        readonly rotation: number
        readonly tick: number
        readonly tickLimit: number | null
      }[] = []
      for (const slot of activeSlots) {
        if (!slot.currentJob) continue
        list.push({
          runId: slot.currentJob.runId,
          index: slot.currentJob.index,
          seed: slot.currentJob.seed,
          rotation: slot.currentJob.rotation,
          tick: slot.lastTick,
          tickLimit: slot.currentJob.config.scenario.tickLimit,
        })
      }
      return list
    }

    const releaseSlot = (slot: WorkerSlot, sendDispose: boolean): void => {
      if (slot.released) return
      slot.released = true
      if (slot.cancelTimer !== null) {
        clearTimeout(slot.cancelTimer)
        slot.cancelTimer = null
      }
      slot.currentJob = null
      activeSlots.delete(slot)
      slot.worker.removeEventListener('message', slot.onMessage)
      slot.worker.removeEventListener('error', slot.onError)
      if (sendDispose) {
        try {
          slot.worker.postMessage({ type: 'dispose' })
        } catch {
          // Worker may already be closed.
        }
      }
      try {
        slot.worker.terminate()
      } catch {
        // Best-effort worker cleanup.
      }
      workersReleased += 1
    }

    const maybeFinish = (): void => {
      if (settled) return
      if (!cancelRequested && queue.length > 0) return
      if (activeSlots.size > 0) return
      settled = true
      disposed = true
      detachSignal()
      emitProgress([])
      resolve(buildResult(activeSlots.size))
    }

    const dispatchNext = (slot: WorkerSlot): void => {
      if (slot.released) return
      if (cancelRequested || queue.length === 0) {
        releaseSlot(slot, true)
        maybeFinish()
        return
      }
      const job = queue.shift()!
      slot.currentJob = job
      slot.lastTick = 0
      emitProgress(activeJobsList())
      try {
        slot.worker.postMessage({
          type: 'run',
          job,
          options: {
            ...(options.sampleInterval !== undefined ? { sampleInterval: options.sampleInterval } : {}),
            ...(options.yieldEveryMs !== undefined ? { yieldEveryMs: options.yieldEveryMs } : {}),
          },
        })
      } catch (error) {
        recordsByIndex.set(job.index, createFailedJobRecord(job, error))
        slot.currentJob = null
        releaseSlot(slot, false)
        emitProgress(activeJobsList())
        if (!cancelRequested && queue.length > 0) spawnSlot()
        maybeFinish()
      }
    }

    const cancelSlot = (slot: WorkerSlot): void => {
      if (slot.released) return
      const job = slot.currentJob
      if (!job) {
        releaseSlot(slot, true)
        return
      }
      try {
        slot.worker.postMessage({ type: 'cancel', runId: job.runId })
      } catch {
        // Fall through to immediate release.
        recordsByIndex.set(job.index, createPartialCancelledRecord(job, slot.lastTick))
        releaseSlot(slot, false)
        emitProgress(activeJobsList())
        maybeFinish()
        return
      }
      if (slot.cancelTimer !== null) clearTimeout(slot.cancelTimer)
      slot.cancelTimer = setTimeout(() => {
        if (slot.released || slot.currentJob !== job) return
        recordsByIndex.set(job.index, createPartialCancelledRecord(job, slot.lastTick))
        releaseSlot(slot, false)
        emitProgress(activeJobsList())
        maybeFinish()
      }, cancelGraceMs)
    }

    const spawnSlot = (): void => {
      if (cancelRequested || queue.length === 0) return
      let worker: BatchWorkerLike
      try {
        worker = createWorker()
      } catch (error) {
        while (queue.length > 0) {
          const job = queue.shift()!
          recordsByIndex.set(job.index, createFailedJobRecord(job, error))
        }
        maybeFinish()
        return
      }
      workersCreated += 1
      const slot: WorkerSlot = {
        worker,
        onMessage: () => undefined,
        onError: () => undefined,
        currentJob: null,
        lastTick: 0,
        cancelTimer: null,
        released: false,
      }

      const handleMessage = (event: { readonly data: unknown }): void => {
        if (slot.released || !isWorkerResponse(event.data)) return
        const response = event.data
        if (response.type === 'ready' || response.type === 'disposed') return
        if (response.type === 'progress') {
          if (slot.currentJob && response.runId === slot.currentJob.runId) {
            slot.lastTick = Math.max(slot.lastTick, response.tick)
            emitProgress(activeJobsList())
          }
          return
        }
        if (response.type === 'result') {
          const job = slot.currentJob
          if (!job || response.runId !== job.runId) return
          if (slot.cancelTimer !== null) {
            clearTimeout(slot.cancelTimer)
            slot.cancelTimer = null
          }
          recordsByIndex.set(job.index, response.record)
          slot.currentJob = null
          emitProgress(activeJobsList())
          dispatchNext(slot)
          return
        }
        if (response.type === 'error') {
          const job = slot.currentJob
          if (job && (response.runId === null || response.runId === job.runId)) {
            if (slot.cancelTimer !== null) {
              clearTimeout(slot.cancelTimer)
              slot.cancelTimer = null
            }
            recordsByIndex.set(job.index, createFailedJobRecord(job, new Error(response.message)))
            slot.currentJob = null
            emitProgress(activeJobsList())
            dispatchNext(slot)
          }
        }
      }

      const handleError = (event: { readonly message?: string }): void => {
        if (slot.released) return
        const job = slot.currentJob
        if (job) {
          recordsByIndex.set(
            job.index,
            createFailedJobRecord(job, new Error(event.message || 'Batch worker error.')),
          )
        }
        releaseSlot(slot, false)
        emitProgress(activeJobsList())
        if (!cancelRequested && queue.length > 0) spawnSlot()
        maybeFinish()
      }

      ;(slot as { onMessage: typeof handleMessage }).onMessage = handleMessage
      ;(slot as { onError: typeof handleError }).onError = handleError
      activeSlots.add(slot)
      worker.addEventListener('message', handleMessage)
      worker.addEventListener('error', handleError)
      dispatchNext(slot)
    }

    onCancel = () => {
      if (cancelRequested) return
      cancelRequested = true
      finalizeQueuedAsCancelled()
      const snapshot = [...activeSlots]
      for (const slot of snapshot) {
        cancelSlot(slot)
      }
      emitProgress(activeJobsList())
      maybeFinish()
    }

    const initialCount = Math.min(maxWorkers, queue.length)
    for (let i = 0; i < initialCount; i += 1) {
      spawnSlot()
    }
    maybeFinish()
  })

  return {
    controller: {
      cancel: () => onCancel(),
    },
    promise,
  }
}

export function runExperimentBatch(
  plan: ExperimentPlan,
  options: ExperimentBatchPoolOptions = {},
): Promise<ExperimentBatchResult> {
  return startExperimentBatch(plan, options).promise
}
