import { isBrowserOnline, normalizeGalleryServiceUrl } from './config'
import { GalleryError } from './errors'
import { HttpGalleryAdapter } from './httpAdapter'
import type { HttpGalleryAdapterOptions } from './httpAdapter'
import { LocalGalleryAdapter } from './localAdapter'
import type { LocalGalleryAdapterOptions } from './localAdapter'
import type {
  GalleryAdapter,
  GalleryAdapterStatus,
  GalleryConnectionState,
} from './types'

export interface ResilientGalleryController {
  readonly local: LocalGalleryAdapter
  readonly remote: HttpGalleryAdapter | null
  readonly active: GalleryAdapter
  readonly status: GalleryAdapterStatus
  setOptedIn(optedIn: boolean): GalleryAdapterStatus
  setServiceUrl(url: string | null | undefined): GalleryAdapterStatus
  markConnection(state: GalleryConnectionState, error?: string | null): GalleryAdapterStatus
}

export interface CreateResilientGalleryOptions {
  readonly serviceUrl?: string | null | undefined
  readonly optedIn?: boolean | undefined
  readonly localOptions?: LocalGalleryAdapterOptions | undefined
  readonly fetchImpl?: HttpGalleryAdapterOptions['fetchImpl']
  readonly timeoutMs?: number | undefined
  readonly isOnline?: (() => boolean) | undefined
}

/**
 * Coordinates the always-available local gallery adapter with an optional opt-in
 * HTTP service adapter. Defaults strictly to local-only mode with zero network I/O.
 * Never silently publishes remote mutations when disconnected or unconfigured.
 */
export function createResilientGalleryController(
  options?: CreateResilientGalleryOptions,
): ResilientGalleryController {
  const local = new LocalGalleryAdapter(options?.localOptions)
  const onlineCheck = options?.isOnline ?? (() => isBrowserOnline())
  let optedIn = options?.optedIn === true
  let serviceConfig = normalizeGalleryServiceUrl(options?.serviceUrl ?? null)
  let remote: HttpGalleryAdapter | null = buildRemote()
  let lastError: string | null = serviceConfig.valid ? null : serviceConfig.error
  let connection: GalleryConnectionState = deriveInitialConnection()

  function buildRemote(): HttpGalleryAdapter | null {
    if (!serviceConfig.valid || !serviceConfig.serviceUrl) return null
    return new HttpGalleryAdapter({
      baseUrl: serviceConfig.serviceUrl,
      fetchImpl: options?.fetchImpl,
      timeoutMs: options?.timeoutMs,
      isOnline: onlineCheck,
    })
  }

  function deriveInitialConnection(): GalleryConnectionState {
    if (!serviceConfig.valid) return 'error'
    if (!serviceConfig.serviceUrl) return 'local-only'
    if (!optedIn) return 'opt-in-disabled'
    if (!onlineCheck()) return 'offline'
    return 'connected'
  }

  function buildStatus(): GalleryAdapterStatus {
    const useRemote = Boolean(remote && optedIn)
    return {
      mode: useRemote ? 'remote' : 'local',
      connection,
      serviceUrl: serviceConfig.serviceUrl,
      configured: Boolean(serviceConfig.valid && serviceConfig.serviceUrl),
      optedIn,
      lastError,
    }
  }

  return {
    local,
    get remote() {
      return remote
    },
    get active(): GalleryAdapter {
      if (remote && optedIn && connection !== 'offline') {
        return remote
      }
      return local
    },
    get status(): GalleryAdapterStatus {
      return buildStatus()
    },
    setOptedIn(nextOptedIn: boolean) {
      optedIn = nextOptedIn
      lastError = serviceConfig.valid ? null : serviceConfig.error
      connection = deriveInitialConnection()
      return buildStatus()
    },
    setServiceUrl(rawUrl: string | null | undefined) {
      serviceConfig = normalizeGalleryServiceUrl(rawUrl)
      remote = buildRemote()
      lastError = serviceConfig.valid ? null : serviceConfig.error
      if (!serviceConfig.valid) {
        optedIn = false
      }
      connection = deriveInitialConnection()
      return buildStatus()
    },
    markConnection(state: GalleryConnectionState, error?: string | null) {
      connection = state
      lastError = error ?? null
      return buildStatus()
    },
  }
}

/**
 * Helper to distinguish connectivity failures (where local browsing/play should continue)
 * from validation/authorization/rate-limit errors that must be shown directly to the user.
 */
export function isDisconnectedGalleryError(error: unknown): boolean {
  return error instanceof GalleryError && (error.code === 'offline' || error.code === 'timeout')
}
