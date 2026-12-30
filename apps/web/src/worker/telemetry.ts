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
export const TELEMETRY_CONSUMED = 'traitverse:telemetryConsumed'
export const TELEMETRY_MESSAGE_KIND = 'traitverse:telemetry'

export interface AttachTelemetryMessage {
  readonly kind: typeof ATTACH_TELEMETRY_KIND
  readonly port: MessagePort
}

export interface TelemetryMessage {
  readonly kind: typeof TELEMETRY_MESSAGE_KIND
  readonly telemetry: SimulationTelemetry
  readonly transitionRequestId?: number
}

function readOwnDataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  if (!descriptor || !('value' in descriptor)) return undefined
  return descriptor.value
}

function isPlainRecord(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isAttachTelemetryMessage(data: unknown): data is AttachTelemetryMessage {
  if (!isPlainRecord(data)) return false
  if (readOwnDataProperty(data, 'kind') !== ATTACH_TELEMETRY_KIND) return false
  const port = readOwnDataProperty(data, 'port')
  if (typeof port !== 'object' || port === null) return false
  // MessagePort methods live on its prototype. Never evaluate a getter on
  // a message-shaped object just to decide whether to accept it.
  for (let owner: object | null = port; owner; owner = Object.getPrototypeOf(owner)) {
    const method = Object.getOwnPropertyDescriptor(owner, 'postMessage')
    if (method) return typeof method.value === 'function'
  }
  return false
}

export function isTelemetryMessage(data: unknown): data is TelemetryMessage {
  if (!isPlainRecord(data)) return false
  if (readOwnDataProperty(data, 'kind') !== TELEMETRY_MESSAGE_KIND) return false
  const transition = Object.getOwnPropertyDescriptor(data, 'transitionRequestId')
  if (transition && !Number.isSafeInteger(transition.value)) return false
  const telemetry = readOwnDataProperty(data, 'telemetry')
  return typeof telemetry === 'object' && telemetry !== null && !Array.isArray(telemetry)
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
  let latest: TelemetryMessage | null = null
  let early: TelemetryMessage | null = null
  let lastPublishedRankings: SimulationTelemetry['rankings'] | null = null
  let disposed = false
  const listeners = new Set<() => void>()
  let port: MessagePort | null = null
  let onPortMessage: ((event: MessageEvent<unknown>) => void) | null = null

  const closePort = () => {
    const activePort = port
    const activeListener = onPortMessage
    port = null
    onPortMessage = null
    if (!activePort) return
    if (activeListener) {
      try {
        activePort.removeEventListener('message', activeListener)
      } catch {
        // ignore listener removal errors during teardown
      }
    }
    try {
      activePort.close()
    } catch {
      // ignore close errors during teardown
    }
  }

  const publish = (next: TelemetryMessage | null) => {
    if (disposed) return
    latest = next
    const nextRankings = next?.telemetry.rankings ?? null
    lastPublishedRankings = nextRankings
    publishRankings(nextRankings)
    for (const listener of listeners) listener()
  }

  const baseCreateWorker = options?.createWorker ?? (() => new Worker(
    new URL('./simulation.worker.ts', import.meta.url),
    { type: 'module' },
  ))

  const worker = baseCreateWorker()
  const baseClient = createBrowserSimulationClient({ ...options, createWorker: () => worker })
  const matchesActiveRun = (message: TelemetryMessage) => {
    const { runId, transitionRequestId } = baseClient.getState()
    return message.telemetry.runId === runId
      && (message.transitionRequestId === undefined || message.transitionRequestId === transitionRequestId)
  }
  // Frames and inspector updates use independent ports. An initial update
  // can beat its run's first frame, including a rewind of the same run.
  const unsubscribe = baseClient.subscribe(() => {
    if (early && matchesActiveRun(early)) {
      const next = early
      early = null
      publish(next)
    } else if (latest && !matchesActiveRun(latest)) {
      publish(null)
    }
    if (!baseClient.getState().pendingRequests) early = null
  })
  if (typeof MessageChannel === 'function') {
    let channel: MessageChannel | undefined
    try {
      channel = new MessageChannel()
      port = channel.port1
      onPortMessage = (event: MessageEvent<unknown>) => {
        if (disposed || !isTelemetryMessage(event.data)) return
        try {
          const { pendingRequests, transitionRequestId = 0 } = baseClient.getState()
          const next = event.data
          if (matchesActiveRun(next)) publish(next)
          else if (pendingRequests
            && (next.transitionRequestId === undefined || next.transitionRequestId > transitionRequestId)
            && (!early || early.transitionRequestId === undefined
              || next.transitionRequestId === undefined
              || next.transitionRequestId >= early.transitionRequestId)) early = next
        } finally {
          if (port) {
            try {
              port.postMessage(TELEMETRY_CONSUMED)
            } catch {
              closePort()
            }
          }
        }
      }
      port.addEventListener('message', onPortMessage)
      port.start()
      const attach: AttachTelemetryMessage = { kind: ATTACH_TELEMETRY_KIND, port: channel.port2 }
      worker.postMessage(attach, [channel.port2])
    } catch {
      closePort()
      channel?.port2.close()
    }
  }

  const releaseTelemetry = () => {
    unsubscribe()
    closePort()
    early = null
    latest = null
    if (lastPublishedRankings !== null && arenaRankings.get() === lastPublishedRankings) {
      publishRankings(null)
    }
    lastPublishedRankings = null
  }

  const unsubscribeFailure = baseClient.onError(failure => {
    if (failure.source !== 'worker' || failure.code !== 'workerError') return
    releaseTelemetry()
    for (const listener of listeners) listener()
  })

  const dispose = () => {
    if (disposed) return
    disposed = true
    unsubscribeFailure()
    listeners.clear()
    releaseTelemetry()
    baseClient.dispose()
  }

  const client: SimulationClient = {
    ...baseClient,
    dispose,
  }

  return {
    client,
    getTelemetry: () => latest?.telemetry ?? null,
    subscribeTelemetry: (listener) => {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose,
  }
}
