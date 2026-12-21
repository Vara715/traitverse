import { useEffect, useState, useSyncExternalStore } from 'react'
import { DEFAULT_MAX_CATCH_UP_TICKS } from '../worker/scheduler'
import { createBrowserSimulationClient } from './browser'
import type { SimulationClient, SimulationClientState } from './types'

const DISCONNECTED_STATE: SimulationClientState = Object.freeze({
  status: 'idle',
  runId: null,
  tick: 0,
  paused: true,
  speed: 1,
  snapshot: null,
  events: Object.freeze([]),
  lastEventSequence: 0,
  eventHistoryTruncated: false,
  droppedEventCount: 0,
  rejections: Object.freeze([]),
  errors: Object.freeze([]),
  lag: Object.freeze({
    isLagging: false,
    backlogTicks: 0,
    droppedTicks: 0,
    totalDroppedTicks: 0,
    behindMs: 0,
    maxCatchUpTicks: DEFAULT_MAX_CATCH_UP_TICKS,
    expectedTick: 0,
    observedTick: 0,
    lastReportAtMs: null,
    lastMessage: null,
  }),
  pendingRequests: 0,
  staleFramesDropped: 0,
  outOfOrderEventsDropped: 0,
  disposed: false,
})

const noopSubscribe = () => () => {}
const getDisconnectedState = () => DISCONNECTED_STATE
const getServerClient = () => null

interface OwnedClientSlot {
  subscribe(listener: () => void): () => void
  getClient(): SimulationClient | null
  set(next: SimulationClient | null): void
}

function createOwnedClientSlot(): OwnedClientSlot {
  let current: SimulationClient | null = null
  const listeners = new Set<() => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getClient: () => current,
    set(next) {
      if (current === next) return
      current = next
      for (const listener of listeners) listener()
    },
  }
}

/** Subscribe a React component to an externally owned SimulationClient. */
export function useSimulationClient(client: SimulationClient | null): SimulationClientState {
  return useSyncExternalStore(
    client ? client.subscribe : noopSubscribe,
    client ? client.getState : getDisconnectedState,
    client ? client.getState : getDisconnectedState,
  )
}

/**
 * Own a SimulationClient across mount/unmount (StrictMode-safe) and dispose on teardown.
 * Defaults to a browser module-worker client when no factory is supplied.
 */
export function useOwnedSimulationClient(
  factory: () => SimulationClient = createBrowserSimulationClient,
): { readonly client: SimulationClient | null; readonly state: SimulationClientState } {
  const [slot] = useState(createOwnedClientSlot)

  useEffect(() => {
    const instance = factory()
    slot.set(instance)
    return () => {
      slot.set(null)
      instance.dispose()
    }
  }, [factory, slot])

  const client = useSyncExternalStore(slot.subscribe, slot.getClient, getServerClient)
  const state = useSimulationClient(client)
  return { client, state }
}
