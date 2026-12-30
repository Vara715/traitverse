import { createWorkerRuntime } from '../worker/runtime'
import type { WorkerRuntime, WorkerRuntimeOptions } from '../worker/runtime'
import type { LagReport } from '../worker/scheduler'
import { createSimulationClient } from './client'
import type { SimulationClient, SimulationClientOptions, WorkerTransport } from './types'

export interface DirectWorkerTransport extends WorkerTransport {
  readonly runtime: WorkerRuntime
  advanceTicks(count: number): number
  flushScheduler(nowMs?: number): LagReport | null
}

export function createDirectTransport(
  options?: Omit<WorkerRuntimeOptions, 'emit'>,
): DirectWorkerTransport {
  const messageListeners = new Set<(data: unknown) => void>()
  const errorListeners = new Set<(error: { message: string }) => void>()
  let terminated = false

  const runtime = createWorkerRuntime({
    ...options,
    emit: (response) => {
      if (terminated) return
      for (const listener of messageListeners) listener(response)
    },
  })

  return {
    runtime,
    postMessage(message) {
      if (terminated) throw new Error('Direct transport has been terminated')
      runtime.handleMessage(message)
    },
    onMessage(listener) {
      if (terminated) return () => {}
      messageListeners.add(listener)
      return () => { messageListeners.delete(listener) }
    },
    onError(listener) {
      if (terminated) return () => {}
      errorListeners.add(listener)
      return () => { errorListeners.delete(listener) }
    },
    terminate() {
      if (terminated) return
      terminated = true
      runtime.dispose()
      messageListeners.clear()
      errorListeners.clear()
    },
    advanceTicks(count) {
      return runtime.advanceTicks(count)
    },
    flushScheduler(nowMs) {
      return runtime.flushScheduler(nowMs)
    },
  }
}

export interface HeadlessSimulationClientOptions
  extends Omit<SimulationClientOptions, 'transport'> {
  readonly maxCatchUpTicks?: number | undefined
  readonly maxTurnDurationMs?: number | undefined
  readonly lagReportIntervalMs?: number | undefined
  readonly telemetryIntervalMs?: number | undefined
  readonly onWorkerLag?: ((report: LagReport) => void) | undefined
}

export interface HeadlessSimulationClient extends SimulationClient {
  readonly runtime: WorkerRuntime
  /** Advance whole simulation ticks directly, independent of wall-clock scheduling or speed. */
  advanceTicks(count: number): number
  /** Flush one wall-clock scheduler cycle using an optional deterministic timestamp. */
  flushScheduler(nowMs?: number): LagReport | null
}

export function createHeadlessSimulationClient(
  options?: HeadlessSimulationClientOptions,
): HeadlessSimulationClient {
  const transport = createDirectTransport({
    clock: options?.clock,
    thinFrames: options?.thinFrames,
    maxCatchUpTicks: options?.maxCatchUpTicks,
    maxTurnDurationMs: options?.maxTurnDurationMs,
    lagReportIntervalMs: options?.lagReportIntervalMs,
    telemetryIntervalMs: options?.telemetryIntervalMs,
    onLag: options?.onWorkerLag,
  })
  const client = createSimulationClient({
    ...options,
    defaultMaxCatchUpTicks: options?.defaultMaxCatchUpTicks ?? options?.maxCatchUpTicks,
    transport,
  })
  return {
    ...client,
    runtime: transport.runtime,
    advanceTicks: (count) => transport.advanceTicks(count),
    flushScheduler: (nowMs) => transport.flushScheduler(nowMs),
  }
}
