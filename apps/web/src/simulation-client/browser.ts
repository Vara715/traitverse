import { CONSUMED_FRAME_BATCH, ENABLE_FRAME_WINDOW, FRAME_BATCH, isScheduledFrame } from '../worker/delivery'
import { createSimulationClient } from './client'
import type { SimulationClient, SimulationClientOptions, WorkerTransport } from './types'

export const DEFAULT_BROWSER_LAG_POLL_INTERVAL_MS = 250

export function createWorkerTransport(
  createWorker: () => Worker = () => new Worker(
    new URL('../worker/simulation.worker.ts', import.meta.url),
    { type: 'module' },
  ),
  useFrameWindow = false,
): WorkerTransport {
  const worker = createWorker()
  const messageListeners = new Set<(data: unknown) => void>()
  const errorListeners = new Set<(error: { message: string }) => void>()
  const messageErrorListeners = new Set<() => void>()
  let terminated = false
  let consumed = 0

  const fail = (message: string) => {
    for (const listener of errorListeners) listener({ message })
  }
  const onMessage = (event: MessageEvent<unknown>) => {
    try {
      for (const listener of messageListeners) listener(event.data)
    } finally {
      if (!terminated && useFrameWindow && isScheduledFrame(event.data) && ++consumed === FRAME_BATCH) {
        consumed = 0
        try {
          worker.postMessage(CONSUMED_FRAME_BATCH)
        } catch {
          fail('Could not acknowledge simulation frames')
        }
      }
    }
  }
  const onError = (event: ErrorEvent) => {
    const message = event.message || (event.error instanceof Error ? event.error.message : 'Worker error')
    fail(message)
  }
  const onMessageError = () => {
    // A lost frame can contain authoritative events and consumes a credit
    // we can no longer identify. Continuing could permanently stall delivery.
    if (useFrameWindow) return fail('Could not deserialize message from simulation worker')
    for (const listener of messageErrorListeners) listener()
  }

  if (useFrameWindow) {
    try {
      worker.postMessage(ENABLE_FRAME_WINDOW)
    } catch (error) {
      worker.terminate()
      throw error
    }
  }
  worker.addEventListener('message', onMessage)
  worker.addEventListener('error', onError)
  worker.addEventListener('messageerror', onMessageError)

  return {
    postMessage(message) {
      if (terminated) throw new Error('Worker transport has been terminated')
      worker.postMessage(message)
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
    onMessageError(listener) {
      if (terminated) return () => {}
      messageErrorListeners.add(listener)
      return () => { messageErrorListeners.delete(listener) }
    },
    terminate() {
      if (terminated) return
      terminated = true
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onError)
      worker.removeEventListener('messageerror', onMessageError)
      messageListeners.clear()
      errorListeners.clear()
      messageErrorListeners.clear()
      worker.terminate()
    },
  }
}

export interface BrowserSimulationClientOptions extends Omit<SimulationClientOptions, 'transport' | 'thinFrames'> {
  readonly createWorker?: (() => Worker) | undefined
}

export function createBrowserSimulationClient(
  options?: BrowserSimulationClientOptions,
): SimulationClient {
  const transport = createWorkerTransport(options?.createWorker, true)
  try {
    return createSimulationClient({
      ...options,
      lagPollIntervalMs: options?.lagPollIntervalMs ?? DEFAULT_BROWSER_LAG_POLL_INTERVAL_MS,
      thinFrames: true,
      transport,
    })
  } catch (error) {
    transport.terminate()
    throw error
  }
}
