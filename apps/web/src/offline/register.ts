import { resolveServiceWorkerUrls } from './basePath'
import {
  DEFAULT_SERVICE_WORKER_SCOPE,
  MAX_PRECACHE_URLS,
  OFFLINE_CACHE_NAME,
} from './constants'
import { collectLoadedResourceUrls } from './discovery'

export type OfflinePhase =
  | 'unsupported'
  | 'idle'
  | 'registering'
  | 'ready'
  | 'updating'
  | 'error'

export interface OfflineStatus {
  readonly phase: OfflinePhase
  readonly online: boolean
  readonly cacheName: string
  readonly cachedCount: number
  readonly cachedUrls: readonly string[]
  readonly updateAvailable: boolean
  readonly error: string | null
}

export interface RegisterOfflineOptions {
  readonly basePath?: string | undefined
  readonly scriptUrl?: string | undefined
  readonly scope?: string | undefined
  readonly onStatusChange?: ((status: OfflineStatus) => void) | undefined
  readonly messageTimeoutMs?: number | undefined
  readonly serviceWorker?: ServiceWorkerContainer | undefined
  readonly isOnline?: (() => boolean) | undefined
  readonly loadedResourceUrls?: readonly string[] | undefined
}

interface CacheStatusReply {
  readonly type: 'CACHE_STATUS'
  readonly cacheName: string
  readonly count: number
  readonly cachedUrls: readonly string[]
}

function readOnline(override?: () => boolean): boolean {
  if (override) return override()
  if (typeof navigator === 'undefined') return true
  return navigator.onLine !== false
}

function sendWorkerMessage<T>(
  worker: ServiceWorker,
  message: unknown,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise<T | null>(resolve => {
    if (typeof MessageChannel === 'undefined') {
      worker.postMessage(message)
      resolve(null)
      return
    }
    const channel = new MessageChannel()
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      channel.port1.onmessage = null
      resolve(null)
    }, timeoutMs)

    channel.port1.onmessage = (event: MessageEvent<T>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(event.data)
    }
    try {
      worker.postMessage(message, [channel.port2])
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

function pickWorker(registration: ServiceWorkerRegistration): ServiceWorker | null {
  return registration.active ?? registration.waiting ?? registration.installing ?? null
}

function getServiceWorkerContainer(override?: ServiceWorkerContainer): ServiceWorkerContainer | null {
  if (override) return override
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  return navigator.serviceWorker
}

function defaultScopeUrl(scope: string): string {
  if (typeof location !== 'undefined' && location.href) {
    try {
      return new URL(scope, location.href).href
    } catch {
      return location.href
    }
  }
  return 'http://localhost/'
}

export async function getOfflineCacheStatus(
  registration?: ServiceWorkerRegistration | null,
  options?: { readonly timeoutMs?: number | undefined; readonly serviceWorker?: ServiceWorkerContainer | undefined },
): Promise<CacheStatusReply | null> {
  const timeoutMs = options?.timeoutMs ?? 2000
  const container = getServiceWorkerContainer(options?.serviceWorker)
  const target = registration
    ? pickWorker(registration)
    : container?.controller ?? (await container?.getRegistration?.())?.active ?? null
  if (!target) return null
  return sendWorkerMessage<CacheStatusReply>(target, { type: 'GET_CACHE_STATUS' }, timeoutMs)
}

export async function requestOfflineWarmup(
  urls: readonly string[],
  registration?: ServiceWorkerRegistration | null,
  options?: { readonly timeoutMs?: number | undefined; readonly serviceWorker?: ServiceWorkerContainer | undefined },
): Promise<CacheStatusReply | null> {
  const timeoutMs = options?.timeoutMs ?? 5000
  const container = getServiceWorkerContainer(options?.serviceWorker)
  const target = registration
    ? pickWorker(registration)
    : container?.controller ?? (await container?.getRegistration?.())?.active ?? null
  if (!target) return null
  return sendWorkerMessage<CacheStatusReply>(
    target,
    { type: 'CACHE_URLS', urls: urls.slice(0, MAX_PRECACHE_URLS) },
    timeoutMs,
  )
}

export async function clearOfflineCache(
  registration?: ServiceWorkerRegistration | null,
  options?: { readonly timeoutMs?: number | undefined; readonly serviceWorker?: ServiceWorkerContainer | undefined },
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? 3000
  const container = getServiceWorkerContainer(options?.serviceWorker)
  const target = registration
    ? pickWorker(registration)
    : container?.controller ?? (await container?.getRegistration?.())?.active ?? null
  if (!target) return false
  const reply = await sendWorkerMessage<{ readonly type: string; readonly ok: boolean }>(
    target,
    { type: 'CLEAR_CACHE' },
    timeoutMs,
  )
  return Boolean(reply?.ok)
}

export function subscribeConnectivity(listener: (online: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const onOnline = () => listener(true)
  const onOffline = () => listener(false)
  window.addEventListener('online', onOnline)
  window.addEventListener('offline', onOffline)
  return () => {
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
  }
}

export interface OfflineRegistrationHandle {
  readonly status: OfflineStatus
  readonly registration: ServiceWorkerRegistration | null
  readonly refreshCache: () => Promise<OfflineStatus>
  readonly clearCache: () => Promise<OfflineStatus>
  readonly dispose: () => void
}

/**
 * Register the Traitverse offline service worker, warm already-loaded runtime
 * assets (including worker bundles), and return a recoverable status handle.
 */
function readConfiguredBasePath(): string {
  const configured = typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.BASE_URL
    : undefined
  return typeof configured === 'string' && configured.length > 0
    ? configured
    : DEFAULT_SERVICE_WORKER_SCOPE
}

function readPageOrigin(): string | undefined {
  if (typeof location !== 'undefined' && typeof location.origin === 'string' && location.origin !== 'null') {
    return location.origin
  }
  return undefined
}

export async function registerOfflineServiceWorker(
  options?: RegisterOfflineOptions,
): Promise<OfflineRegistrationHandle> {
  const resolvedDefaults = resolveServiceWorkerUrls(
    options?.basePath ?? readConfiguredBasePath(),
    readPageOrigin(),
  )
  const scriptUrl = options?.scriptUrl ?? resolvedDefaults.scriptUrl
  const scope = options?.scope ?? resolvedDefaults.scope
  const timeoutMs = options?.messageTimeoutMs ?? 3000
  const container = getServiceWorkerContainer(options?.serviceWorker)

  let current: OfflineStatus = {
    phase: container ? 'registering' : 'unsupported',
    online: readOnline(options?.isOnline),
    cacheName: OFFLINE_CACHE_NAME,
    cachedCount: 0,
    cachedUrls: [],
    updateAvailable: false,
    error: container ? null : 'Offline caching is unavailable because this browser does not support service workers.',
  }

  const update = (next: Partial<OfflineStatus>) => {
    current = { ...current, ...next }
    options?.onStatusChange?.(current)
  }

  const stopConnectivity = subscribeConnectivity(online => {
    update({ online })
  })

  if (!container) {
    options?.onStatusChange?.(current)
    return {
      get status() { return current },
      registration: null,
      refreshCache: async () => current,
      clearCache: async () => current,
      dispose: stopConnectivity,
    }
  }

  options?.onStatusChange?.(current)
  let registration: ServiceWorkerRegistration | null = null
  try {
    registration = await container.register(scriptUrl, { scope })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Service worker registration failed.'
    update({
      phase: 'error',
      error: `Offline caching could not be enabled: ${message}`,
    })
    return {
      get status() { return current },
      registration: null,
      refreshCache: async () => current,
      clearCache: async () => current,
      dispose: stopConnectivity,
    }
  }

  const onUpdateFound = () => {
    const installing = registration?.installing
    if (!installing) return
    update({ phase: 'updating' })
    const onStateChange = () => {
      if (installing.state === 'installed' && container.controller) {
        update({ phase: 'ready', updateAvailable: true })
      }
    }
    installing.addEventListener?.('statechange', onStateChange)
  }
  registration.addEventListener?.('updatefound', onUpdateFound)

  const refreshCache = async (): Promise<OfflineStatus> => {
    const resolvedScope = registration?.scope ?? defaultScopeUrl(scope)
    const runtimeUrls = options?.loadedResourceUrls ?? collectLoadedResourceUrls(resolvedScope)
    const reply = runtimeUrls.length > 0
      ? await requestOfflineWarmup(runtimeUrls, registration, { timeoutMs, serviceWorker: container })
      : await getOfflineCacheStatus(registration, { timeoutMs, serviceWorker: container })
    if (reply) {
      update({
        phase: 'ready',
        cacheName: reply.cacheName,
        cachedCount: reply.count,
        cachedUrls: reply.cachedUrls,
        error: null,
      })
    } else {
      update({ phase: 'ready', error: null })
    }
    return current
  }

  const clearCache = async (): Promise<OfflineStatus> => {
    const cleared = await clearOfflineCache(registration, { timeoutMs, serviceWorker: container })
    if (cleared) {
      update({ cachedCount: 0, cachedUrls: [], error: null })
    } else {
      update({ error: 'Could not clear the offline cache right now.' })
    }
    return current
  }

  await refreshCache()

  return {
    get status() { return current },
    registration,
    refreshCache,
    clearCache,
    dispose: () => {
      stopConnectivity()
      registration?.removeEventListener?.('updatefound', onUpdateFound)
    },
  }
}
