export type ReplaySeekListener = (tick: number) => boolean

const listeners = new Set<ReplaySeekListener>()
const subscribers = new Set<() => void>()

function notify(): void {
  for (const subscriber of subscribers) subscriber()
}

export function registerReplaySeek(listener: ReplaySeekListener): () => void {
  listeners.add(listener)
  notify()
  return () => {
    listeners.delete(listener)
    notify()
  }
}

export function requestReplaySeek(tick: number): boolean {
  if (!Number.isFinite(tick) || listeners.size === 0) return false
  let handled = false
  for (const listener of listeners) {
    if (listener(tick)) handled = true
  }
  return handled
}

export function hasReplaySeekListener(): boolean {
  return listeners.size > 0
}

export function subscribeReplaySeek(subscriber: () => void): () => void {
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}
