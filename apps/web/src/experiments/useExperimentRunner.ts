import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ExperimentBatchProgress,
  ExperimentBatchResult,
  ExperimentPlan,
} from '../../../../packages/analytics/src/types'
import { startExperimentBatch } from '../batch-worker/index'
import type { ExperimentBatchController, ExperimentBatchPoolOptions } from '../batch-worker/index'

export type ExperimentRunnerStatus = 'idle' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'error'

export interface ExperimentRunnerState {
  readonly status: ExperimentRunnerStatus
  readonly progress: ExperimentBatchProgress | null
  readonly result: ExperimentBatchResult | null
  readonly error: string | null
  readonly start: (plan: ExperimentPlan, options?: ExperimentBatchPoolOptions) => void
  readonly cancel: () => void
  readonly reset: () => void
}

export function useExperimentRunner(): ExperimentRunnerState {
  const [status, setStatus] = useState<ExperimentRunnerStatus>('idle')
  const [progress, setProgress] = useState<ExperimentBatchProgress | null>(null)
  const [result, setResult] = useState<ExperimentBatchResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<ExperimentBatchController | null>(null)
  const generationRef = useRef(0)

  const cancel = useCallback(() => {
    const controller = controllerRef.current
    if (!controller) return
    setStatus('cancelling')
    controller.cancel()
  }, [])

  const reset = useCallback(() => {
    generationRef.current += 1
    controllerRef.current?.cancel()
    controllerRef.current = null
    setStatus('idle')
    setProgress(null)
    setResult(null)
    setError(null)
  }, [])

  const start = useCallback((plan: ExperimentPlan, options: ExperimentBatchPoolOptions = {}) => {
    generationRef.current += 1
    const generation = generationRef.current
    controllerRef.current?.cancel()
    setStatus('running')
    setError(null)
    setResult(null)
    setProgress({
      total: plan.runCount,
      completed: 0,
      queued: plan.runCount,
      active: 0,
      terminal: 0,
      failed: 0,
      cancelled: 0,
      partial: 0,
      activeJobs: [],
    })

    const started = startExperimentBatch(plan, {
      ...options,
      onProgress: (nextProgress) => {
        if (generationRef.current !== generation) return
        setProgress(nextProgress)
        options.onProgress?.(nextProgress)
      },
    })
    controllerRef.current = started.controller

    void started.promise
      .then((batchResult) => {
        if (generationRef.current !== generation) return
        controllerRef.current = null
        setProgress(batchResult.progress)
        setResult(batchResult)
        setStatus(batchResult.cancelled ? 'cancelled' : 'completed')
      })
      .catch((err: unknown) => {
        if (generationRef.current !== generation) return
        controllerRef.current = null
        setError(err instanceof Error ? err.message : String(err))
        setStatus('error')
      })
  }, [])

  useEffect(() => {
    return () => {
      generationRef.current += 1
      controllerRef.current?.cancel()
      controllerRef.current = null
    }
  }, [])

  return { status, progress, result, error, start, cancel, reset }
}
