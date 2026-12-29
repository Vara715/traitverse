export const DEFAULT_HOSTING_BASE_PATH = '/'

const TRAVERSAL_SEGMENT = /(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i
const ENCODED_SEPARATOR = /%2f|%5c/i
const UNSUPPORTED_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/**
 * Normalize a static hosting base path for Vite builds, worker URLs, and
 * offline service-worker registration.
 *
 * Accepted forms:
 * - undefined, "", "/" -> "/"
 * - ".", "./" -> "./"
 * - Subpath such as "traitverse", "/traitverse", or "/traitverse/" -> "/traitverse/"
 * - Origin URL such as "https://cdn.example.org/traitverse" -> "https://cdn.example.org/traitverse/"
 */
export function normalizeHostingBasePath(raw?: string | undefined): string {
  if (raw === undefined) return DEFAULT_HOSTING_BASE_PATH
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '/') return DEFAULT_HOSTING_BASE_PATH
  if (trimmed === '.' || trimmed === './') return './'

  if (trimmed.includes('\\') || ENCODED_SEPARATOR.test(trimmed)) {
    throw new Error(`Invalid hosting base path "${raw}": slashes and backslashes must not be escaped.`)
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error(`Invalid hosting base path "${raw}": query strings and hash fragments are not allowed.`)
  }
  if (trimmed.startsWith('//')) {
    throw new Error(`Invalid hosting base path "${raw}": protocol-relative URLs are not allowed.`)
  }
  if (TRAVERSAL_SEGMENT.test(trimmed)) {
    throw new Error(`Invalid hosting base path "${raw}": parent-directory traversal is not allowed.`)
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new Error(`Invalid hosting base path "${raw}": malformed URL.`)
    }
    if (parsed.username || parsed.password) {
      throw new Error(`Invalid hosting base path "${raw}": embedded URL credentials are not allowed.`)
    }
    const collapsedPath = parsed.pathname.replace(/\/{2,}/g, '/')
    const normalizedPath = collapsedPath.endsWith('/') ? collapsedPath : `${collapsedPath}/`
    return `${parsed.origin}${normalizedPath}`
  }

  if (UNSUPPORTED_SCHEME.test(trimmed)) {
    throw new Error(`Invalid hosting base path "${raw}": unsupported URL scheme.`)
  }
  if (trimmed.startsWith('./') || trimmed.startsWith('../')) {
    throw new Error(`Invalid hosting base path "${raw}": use "./" or an absolute subpath such as "/traitverse/".`)
  }

  const collapsed = trimmed.replace(/\/{2,}/g, '/')
  const stripped = collapsed.replace(/^\/+|\/+$/g, '')
  if (stripped === '') return DEFAULT_HOSTING_BASE_PATH
  return `/${stripped}/`
}

/**
 * Resolve a root-relative public asset path (such as "sw.js") against the
 * configured static hosting base path.
 */
export function resolveOfflineAssetUrl(assetPath: string, basePath?: string | undefined): string {
  const normalizedBase = normalizeHostingBasePath(basePath)
  const trimmed = assetPath.trim()
  if (trimmed === '') {
    throw new Error('Asset path must not be empty.')
  }
  if (trimmed.includes('\\') || ENCODED_SEPARATOR.test(trimmed) || trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error(`Invalid offline asset path "${assetPath}".`)
  }
  if (trimmed.startsWith('//') || UNSUPPORTED_SCHEME.test(trimmed)) {
    throw new Error(`Offline asset path "${assetPath}" must be relative to the hosting base path.`)
  }
  if (TRAVERSAL_SEGMENT.test(trimmed)) {
    throw new Error(`Offline asset path "${assetPath}" must not contain parent-directory traversal.`)
  }
  const clean = trimmed.replace(/^(?:\.\/|\/)+/, '')
  if (clean === '') {
    throw new Error(`Invalid offline asset path "${assetPath}".`)
  }
  return `${normalizedBase}${clean}`
}

export interface ServiceWorkerUrls {
  readonly scriptUrl: string
  readonly scope: string
}

/**
 * Derive the service worker script URL and scope for the configured hosting
 * base path. Falls back to relative "./sw.js" and "./" when assets are served
 * from a different origin than the page because service workers require same-origin URLs.
 */
export function resolveServiceWorkerUrls(
  basePath?: string | undefined,
  pageOrigin?: string | undefined,
): ServiceWorkerUrls {
  const normalizedBase = normalizeHostingBasePath(basePath)
  if (/^https?:\/\//i.test(normalizedBase) && pageOrigin) {
    const assetOrigin = new URL(normalizedBase).origin
    if (assetOrigin !== pageOrigin) {
      return {
        scriptUrl: './sw.js',
        scope: './',
      }
    }
  }
  return {
    scriptUrl: resolveOfflineAssetUrl('sw.js', normalizedBase),
    scope: normalizedBase,
  }
}
