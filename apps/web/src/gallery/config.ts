import { LIMITS } from '@traitverse/schema/index'
import type { GalleryLimits } from './types'

export const DEFAULT_GALLERY_LIMITS: Readonly<GalleryLimits> = Object.freeze({
  maxMapPayloadBytes: LIMITS.configBytes,
  maxTraitPayloadBytes: 8 * 1024,
  maxPublishRequestBytes: LIMITS.configBytes + 16 * 1024,
  maxReportRequestBytes: 4 * 1024,
  maxModerationRequestBytes: 4 * 1024,
  maxResponseBytes: 1024 * 1024,
  maxTitleLength: 80,
  maxSummaryLength: 280,
  maxAuthorNameLength: 48,
  maxAttributionNoteLength: 240,
  maxTags: 6,
  maxTagLength: 24,
  maxReportDetailsLength: 500,
  maxModerationNoteLength: 500,
  defaultPageLimit: 20,
  maxPageLimit: 50,
  maxItemsPerUser: 25,
  maxTotalItems: 500,
  autoQuarantineReports: 3,
})

export const DEFAULT_LOCAL_STORAGE_KEY = 'gallery.local.v1'
export const DEFAULT_OPT_IN_PREF_KEY = 'gallery.remote.optIn.v1'
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
export const MAX_LOCAL_STORE_BYTES = 4 * 1024 * 1024
export const MAX_LOCAL_ITEMS = 60

export interface NormalizedGalleryServiceConfig {
  readonly serviceUrl: string | null
  readonly valid: boolean
  readonly error: string | null
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]'
}

/**
 * Validate and normalize an optional gallery service base URL.
 * Enforces HTTPS for non-loopback origins, forbids credentials/query/hash, and strips trailing slashes.
 */
export function normalizeGalleryServiceUrl(raw: string | null | undefined): NormalizedGalleryServiceConfig {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { serviceUrl: null, valid: true, error: null }
  }
  const trimmed = raw.trim()
  if (trimmed.length > 512) {
    return { serviceUrl: null, valid: false, error: 'Gallery service URL is too long.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { serviceUrl: null, valid: false, error: 'Gallery service URL is not a valid URL.' }
  }
  if (parsed.username || parsed.password) {
    return { serviceUrl: null, valid: false, error: 'Gallery service URL must not contain embedded credentials.' }
  }
  if (parsed.search || parsed.hash) {
    return { serviceUrl: null, valid: false, error: 'Gallery service URL must not include query or hash parameters.' }
  }
  if (parsed.protocol === 'https:') {
    // Allowed for remote and local TLS endpoints.
  } else if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) {
    // Allowed strictly for local loopback development.
  } else {
    return {
      serviceUrl: null,
      valid: false,
      error: 'Gallery service URL must use https:// (http:// is allowed only for localhost/127.0.0.1/::1).',
    }
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return {
    serviceUrl: `${parsed.origin}${normalizedPath}`,
    valid: true,
    error: null,
  }
}

/**
 * Read optional build-time VITE_GALLERY_SERVICE_URL (unset by default for local-only mode).
 */
export function readConfiguredGalleryServiceUrl(override?: string | null | undefined): NormalizedGalleryServiceConfig {
  if (override !== undefined) {
    return normalizeGalleryServiceUrl(override)
  }
  const envUrl = typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env as Record<string, unknown>).VITE_GALLERY_SERVICE_URL
    : undefined
  return normalizeGalleryServiceUrl(typeof envUrl === 'string' ? envUrl : null)
}

export function isBrowserOnline(override?: () => boolean): boolean {
  if (override) return override()
  if (typeof navigator === 'undefined') return true
  return navigator.onLine !== false
}
