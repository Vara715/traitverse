import type { SimulationTelemetry } from '@traitverse/core/simulation/subsystems'
import { createBrowserSimulationClient } from '../simulation-client/browser'
import type { BrowserSimulationClientOptions } from '../simulation-client/browser'
import type { SimulationClient } from '../simulation-client/types'

export type { SimulationTelemetry }

// The shell hosts the mode-specific report alongside the existing race dock.
let rankings: SimulationTelemetry['rankings'] | null = null
const rankingListeners = new Set<() => void>()
export const arenaRankings = {
  get: () => rankings,
  subscribe(listener: () => void) {
    rankingListeners.add(listener)
    return () => { rankingListeners.delete(listener) }
  },
}
function publishRankings(next: typeof rankings) {
  if (rankings === next) return
  rankings = next
  for (const listener of rankingListeners) listener()
}

export const ATTACH_TELEMETRY_KIND = 'traitverse:attachTelemetry'
export const TELEMETRY_MESSAGE_KIND = 'traitverse:telemetry'

export interface AttachTelemetryMessage {
  readonly kind: typeof ATTACH_TELEMETRY_KIND
  readonly port: MessagePort
}

export interface TelemetryMessage {
  readonly kind: typeof TELEMETRY_MESSAGE_KIND
  readonly telemetry: SimulationTelemetry
}

export function isAttachTelemetryMessage(data: unknown): data is AttachTelemetryMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { kind?: unknown }).kind === ATTACH_TELEMETRY_KIND &&
    typeof (data as { port?: unknown }).port === 'object' &&
    (data as { port?: unknown }).port !== null
  )
}

export function isTelemetryMessage(data: unknown): data is TelemetryMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { kind?: unknown }).kind === TELEMETRY_MESSAGE_KIND &&
    typeof (data as { telemetry?: unknown }).telemetry === 'object' &&
    (data as { telemetry?: unknown }).telemetry !== null
  )
}

export interface TelemetrySimulationHandle {
  readonly client: SimulationClient
  readonly getTelemetry: () => SimulationTelemetry | null
  readonly subscribeTelemetry: (listener: () => void) => () => void
  readonly dispose: () => void
}

/**
 * Create a browser SimulationClient paired with a dedicated MessagePort
 * telemetry channel so live dialogue bubbles, social provenance, planning,
 * and learning snapshots stream without altering strict V1 WorkerResponse messages.
 */
export function createTelemetrySimulationClient(
  options?: BrowserSimulationClientOptions,
): TelemetrySimulationHandle {
  let latest: SimulationTelemetry | null = null
  const listeners = new Set<() => void>()
  let port: MessagePort | null = null

  const publish = (next: SimulationTelemetry | null) => {
    latest = next
    publishRankings(next?.rankings ?? null)
    for (const listener of listeners) listener()
  }

  const baseCreateWorker = options?.createWorker ?? (() => new Worker(
    new URL('./simulation.worker.ts', import.meta.url),
    { type: 'module' },
  ))

  const client = createBrowserSimulationClient({
    ...options,
    createWorker: () => {
      const worker = baseCreateWorker()
      if (typeof MessageChannel === 'function') {
        try {
          const channel = new MessageChannel()
          port = channel.port1
          port.addEventListener('message', (event: MessageEvent<unknown>) => {
            if (isTelemetryMessage(event.data)) {
              publish(event.data.telemetry)
            }
          })
          port.start()
          const attach: AttachTelemetryMessage = {
            kind: ATTACH_TELEMETRY_KIND,
            port: channel.port2,
          }
          worker.postMessage(attach, [channel.port2])
        } catch {
          port = null
        }
      }
      return worker
    },
  })

  return {
    client,
    getTelemetry: () => latest,
    subscribeTelemetry: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose: () => {
      if (port) {
        try {
          port.close()
        } catch {
          // ignore close errors during teardown
        }
        port = null
      }
      listeners.clear()
      latest = null
      publishRankings(null)
      client.dispose()
    },
  }
}
