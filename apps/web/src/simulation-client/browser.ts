import { createSimulationClient } from './client'
import type { SimulationClient, SimulationClientOptions, WorkerTransport } from './types'

export const DEFAULT_BROWSER_LAG_POLL_INTERVAL_MS = 250

export function createWorkerTransport(
  createWorker: () => Worker = () => new Worker(
    new URL('../worker/simulation.worker.ts', import.meta.url),
    { type: 'module' },
  ),
): WorkerTransport {
  const worker = createWorker()
  const messageListeners = new Set<(data: unknown) => void>()
  const errorListeners = new Set<(error: { message: string }) => void>()
  const messageErrorListeners = new Set<() => void>()

  const onMessage = (event: MessageEvent<unknown>) => {
    for (const listener of messageListeners) listener(event.data)
  }
  const onError = (event: ErrorEvent) => {
    const message = event.message || (event.error instanceof Error ? event.error.message : 'Worker error')
    for (const listener of errorListeners) listener({ message })
  }
  const onMessageError = () => {
    for (const listener of messageErrorListeners) listener()
  }

  worker.addEventListener('message', onMessage)
  worker.addEventListener('error', onError)
  worker.addEventListener('messageerror', onMessageError)

  return {
    postMessage(message) {
      worker.postMessage(message)
    },
    onMessage(listener) {
      messageListeners.add(listener)
      return () => { messageListeners.delete(listener) }
    },
    onError(listener) {
      errorListeners.add(listener)
      return () => { errorListeners.delete(listener) }
    },
    onMessageError(listener) {
      messageErrorListeners.add(listener)
      return () => { messageErrorListeners.delete(listener) }
    },
    terminate() {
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

export interface BrowserSimulationClientOptions extends Omit<SimulationClientOptions, 'transport'> {
  readonly createWorker?: (() => Worker) | undefined
}

export function createBrowserSimulationClient(
  options?: BrowserSimulationClientOptions,
): SimulationClient {
  return createSimulationClient({
    ...options,
    lagPollIntervalMs: options?.lagPollIntervalMs ?? DEFAULT_BROWSER_LAG_POLL_INTERVAL_MS,
    transport: createWorkerTransport(options?.createWorker),
  })
}
