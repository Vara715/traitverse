import { MAX_BASE_URL_LENGTH as MAX_ASSET_URL_LENGTH, MAX_SCENARIO_FRAGMENT_LENGTH } from '../sharing/limits'

const ASSET_EXT_PATTERN = /\.(?:js|mjs|css|wasm|json|svg|png|webp|jpg|jpeg|ico|woff2?)$/i

/** Normalize a candidate same-origin URL against scopeUrl and reject traversal, out-of-scope, or cross-origin entries. */
export function normalizeSameOriginUrl(
  raw: string,
  baseUrl: string,
  scopeUrl: string,
  stripSearch = false,
): string | null {
  if (typeof raw !== 'string' || !raw) return null
  if (raw.length > MAX_ASSET_URL_LENGTH) {
    // Only scenario fragments get the larger budget, never paths or queries.
    if (!stripSearch || raw.length > MAX_ASSET_URL_LENGTH + 1 + MAX_SCENARIO_FRAGMENT_LENGTH) return null
    const hash = raw.indexOf('#')
    if (hash < 0 || hash > MAX_ASSET_URL_LENGTH || raw.length - hash - 1 > MAX_SCENARIO_FRAGMENT_LENGTH) return null
    if (!/^#scenario=v1\.[A-Za-z0-9_-]+$/.test(raw.slice(hash))) return null
    raw = raw.slice(0, hash)
  }
  const rawPath = raw.split(/[?#]/, 1)[0] || ''
  if (/\\|%2f|%5c|(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(rawPath)) return null
  let base: URL
  let resolved: URL
  try {
    base = new URL(scopeUrl)
    resolved = new URL(raw, baseUrl)
  } catch {
    return null
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
  if (resolved.username || resolved.password || resolved.origin !== base.origin) return null
  const scopePrefix = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`
  const scopeRoot = scopePrefix.length > 1 ? scopePrefix.slice(0, -1) : '/'
  if (resolved.pathname !== scopeRoot && !resolved.pathname.startsWith(scopePrefix)) return null
  if (resolved.pathname.endsWith('/sw.js')) return null
  resolved.hash = ''
  if (stripSearch) resolved.search = ''
  if (resolved.href.length > MAX_ASSET_URL_LENGTH) return null
  return resolved.href
}

/** Extract same-origin script, stylesheet, modulepreload, icon and manifest URLs from built HTML. */
export function extractHtmlAssetUrls(
  html: string,
  pageUrl: string,
  scopeUrl: string,
): readonly string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (raw: string | undefined) => {
    if (!raw) return
    const normalized = normalizeSameOriginUrl(raw, pageUrl, scopeUrl, false)
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    found.push(normalized)
  }

  const scriptRegex = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi
  let match: RegExpExecArray | null
  while ((match = scriptRegex.exec(html)) !== null) {
    add(match[1] ?? match[2] ?? match[3])
  }

  const linkRegex = /<link\b([^>]*)>/gi
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    const relMatch = /\brel\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const rel = (relMatch ? (relMatch[1] ?? relMatch[2] ?? relMatch[3] ?? '') : '').toLowerCase()
    if (!/(?:^|\s)(?:stylesheet|modulepreload|preload|icon|manifest|apple-touch-icon)(?:\s|$)/.test(rel)) {
      continue
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    if (hrefMatch) {
      add(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3])
    }
  }

  return found
}

/** Extract Vite worker and chunk URLs (including `new URL(..., import.meta.url)`) from a built JS bundle. */
export function extractBundleAssetUrls(
  source: string,
  bundleUrl: string,
  scopeUrl: string,
): readonly string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (raw: string | undefined, base: string) => {
    if (!raw) return
    const normalized = normalizeSameOriginUrl(raw, base, scopeUrl, false)
    if (!normalized || seen.has(normalized)) return
    try {
      if (!ASSET_EXT_PATTERN.test(new URL(normalized).pathname)) return
    } catch {
      return
    }
    seen.add(normalized)
    found.push(normalized)
  }

  const newUrlRegex = /new\s+URL\(\s*(?:"([^"]+)"|'([^']+)')\s*,\s*import\.meta\.url\s*\)/g
  let match: RegExpExecArray | null
  while ((match = newUrlRegex.exec(source)) !== null) {
    add(match[1] ?? match[2], bundleUrl)
  }

  const importRegex = /\bimport\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/g
  while ((match = importRegex.exec(source)) !== null) {
    add(match[1] ?? match[2], bundleUrl)
  }

  const assetPathRegex =
    /["']((?:\/[A-Za-z0-9._-]+)*\/assets\/[A-Za-z0-9_.-]+\.(?:js|mjs|css|wasm|json|svg|png|webp|woff2?)|(?:\.\.?\/)?assets\/[A-Za-z0-9_.-]+\.(?:js|mjs|css|wasm|json|svg|png|webp|woff2?))["']/g
  while ((match = assetPathRegex.exec(source)) !== null) {
    const candidate = match[1]
    if (!candidate) continue
    const base = candidate.startsWith('./') || candidate.startsWith('../') ? bundleUrl : scopeUrl
    add(candidate, base)
  }

  return found
}

/** Collect already-loaded same-origin runtime resource URLs so the SW can warm any dynamic chunks. */
export function collectLoadedResourceUrls(scopeUrl: string): readonly string[] {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return []
  }
  const seen = new Set<string>()
  const urls: string[] = []
  for (const entry of performance.getEntriesByType('resource')) {
    const normalized = normalizeSameOriginUrl(entry.name, scopeUrl, scopeUrl, false)
    if (!normalized || seen.has(normalized) || !ASSET_EXT_PATTERN.test(new URL(normalized).pathname)) continue
    seen.add(normalized)
    urls.push(normalized)
  }
  return urls
}
