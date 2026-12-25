import { runExperimentJob } from './headless'
import type { ExperimentWorkerRequest, ExperimentWorkerResponse } from './protocol'

interface WorkerMessageScope {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'messageerror', listener: () => void): void
  postMessage(message: ExperimentWorkerResponse): void
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isWorkerRequest(value: unknown): value is ExperimentWorkerRequest {
  if (!isObjectRecord(value) || typeof value.type !== 'string') return false
  if (value.type === 'init') return isObjectRecord(value.baseConfig)
  if (value.type === 'run') return isObjectRecord(value.job)
  if (value.type === 'cancel') return value.runId === undefined || typeof value.runId === 'string'
  if (value.type === 'dispose') return true
  return false
}

const scope = globalThis as unknown as Partial<WorkerMessageScope>

if (typeof scope.addEventListener === 'function' && typeof scope.postMessage === 'function') {
  const postMessage = scope.postMessage.bind(globalThis)
  let activeAbort: AbortController | null = null
  let activeRunId: string | null = null
  let disposed = false

  const emit = (message: ExperimentWorkerResponse): void => {
    postMessage(message)
  }

  scope.addEventListener('messageerror', () => {
    emit({
      type: 'error',
      runId: activeRunId,
      message: 'Batch worker could not deserialize incoming message.',
    })
  })

  scope.addEventListener('message', (event) => {
    if (!isWorkerRequest(event.data)) {
      emit({
        type: 'error',
        runId: activeRunId,
        message: 'Batch worker received an invalid request message.',
      })
      return
    }
    const request = event.data

    if (request.type === 'init') {
      if (!disposed) emit({ type: 'ready' })
      return
    }

    if (request.type === 'cancel') {
      if (!request.runId || request.runId === activeRunId) {
        activeAbort?.abort()
      }
      return
    }

    if (request.type === 'dispose') {
      disposed = true
      activeAbort?.abort()
      emit({ type: 'disposed' })
      return
    }

    if (disposed) {
      emit({
        type: 'error',
        runId: request.job.runId,
        message: 'Batch worker has been disposed.',
      })
      return
    }

    if (activeAbort !== null) {
      emit({
        type: 'error',
        runId: request.job.runId,
        message: `Batch worker is already executing run ${activeRunId ?? 'unknown'}.`,
      })
      return
    }

    const abortController = new AbortController()
    activeAbort = abortController
    activeRunId = request.job.runId
    const job = request.job
    const runOptions = request.options

    void runExperimentJob(job, {
      signal: abortController.signal,
      sampleInterval: runOptions?.sampleInterval,
      yieldEveryMs: runOptions?.yieldEveryMs,
      onProgress: (tick) => {
        emit({
          type: 'progress',
          runId: job.runId,
          tick,
          tickLimit: job.config.scenario.tickLimit,
        })
      },
    })
      .then((record) => {
        if (activeRunId === job.runId) {
          activeAbort = null
          activeRunId = null
        }
        emit({
          type: 'result',
          runId: job.runId,
          record,
        })
      })
      .catch((error: unknown) => {
        if (activeRunId === job.runId) {
          activeAbort = null
          activeRunId = null
        }
        const message = error instanceof Error ? error.message : String(error)
        emit({
          type: 'error',
          runId: job.runId,
          message,
        })
      })
  })
}
