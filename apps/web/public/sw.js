/* Traitverse offline service worker.
 * Precaches the built application shell, JS/CSS bundles, and worker assets on
 * initial visit so the app can reload and run locally with networking disabled.
 */
'use strict'

const CACHE_PREFIX = 'traitverse-app-'
const CACHE_NAME = `${CACHE_PREFIX}v1`
const MAX_PRECACHE_URLS = 128
const MAX_DISCOVERY_DEPTH = 4
const MAX_SCAN_BYTES = 8 * 1024 * 1024
const MAX_ASSET_URL_LENGTH = 2048
// Navigation URLs may carry compressed #scenario=v1. fragments (up to 64 KiB).
// Query and hash are stripped before cache lookup; path length stays <= 2048.
const MAX_NAVIGATE_URL_LENGTH = 65536 + MAX_ASSET_URL_LENGTH
const ASSET_EXT_PATTERN = /\.(?:js|mjs|css|wasm|json|svg|png|webp|jpg|jpeg|ico|woff2?)$/i
const JS_EXT_PATTERN = /\.(?:js|mjs)$/i

function getScopeUrl() {
  if (self.registration && self.registration.scope) {
    return self.registration.scope
  }
  return new URL('./', self.location.href).href
}

function getSwPathname() {
  try {
    return new URL(self.location.href).pathname
  } catch {
    return '/sw.js'
  }
}

function normalizeSameOrigin(raw, baseUrl, stripSearch) {
  const maxRawLength = stripSearch ? MAX_NAVIGATE_URL_LENGTH : MAX_ASSET_URL_LENGTH
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxRawLength) return null
  const rawPath = raw.split(/[?#]/, 1)[0] || ''
  if (rawPath.length > MAX_ASSET_URL_LENGTH) return null
  if (/(?:^|\/)\.\.(?:\/|$)/.test(rawPath)) return null
  let base
  let resolved
  try {
    base = new URL(getScopeUrl())
    resolved = new URL(raw, baseUrl || base.href)
  } catch {
    return null
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
  if (resolved.origin !== base.origin) return null
  const scopePrefix = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`
  const scopeRoot = scopePrefix.length > 1 ? scopePrefix.slice(0, -1) : '/'
  if (resolved.pathname !== scopeRoot && !resolved.pathname.startsWith(scopePrefix)) return null
  if (resolved.pathname === getSwPathname()) return null
  resolved.hash = ''
  if (stripSearch) resolved.search = ''
  if (resolved.href.length > MAX_ASSET_URL_LENGTH) return null
  return resolved.href
}

function isCacheableResponse(response) {
  if (!response || !response.ok) return false
  if (response.type && response.type !== 'basic' && response.type !== 'default') return false
  return true
}

function extractHtmlAssets(html, pageUrl) {
  const found = []
  const seen = new Set()
  const add = raw => {
    const normalized = normalizeSameOrigin(raw, pageUrl, false)
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    found.push(normalized)
  }

  const scriptRegex = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi
  let match
  while ((match = scriptRegex.exec(html)) !== null) {
    add(match[1] || match[2] || match[3])
  }

  const linkRegex = /<link\b([^>]*)>/gi
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = match[1] || ''
    const relMatch = /\brel\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const rel = (relMatch ? (relMatch[1] || relMatch[2] || relMatch[3] || '') : '').toLowerCase()
    if (!/(?:^|\s)(?:stylesheet|modulepreload|preload|icon|manifest|apple-touch-icon)(?:\s|$)/.test(rel)) {
      continue
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    if (hrefMatch) {
      add(hrefMatch[1] || hrefMatch[2] || hrefMatch[3])
    }
  }

  return found
}

function extractBundleAssets(source, bundleUrl) {
  const found = []
  const seen = new Set()
  const scopeUrl = getScopeUrl()
  const add = (raw, base) => {
    const normalized = normalizeSameOrigin(raw, base, false)
    if (!normalized || seen.has(normalized)) return
    try {
      if (!ASSET_EXT_PATTERN.test(new URL(normalized).pathname)) return
    } catch {
      return
    }
    seen.add(normalized)
    found.push(normalized)
  }

  // Vite worker pattern: new URL("/assets/simulation.worker-XXXX.js", import.meta.url)
  const newUrlRegex = /new\s+URL\(\s*(?:"([^"]+)"|'([^']+)')\s*,\s*import\.meta\.url\s*\)/g
  let match
  while ((match = newUrlRegex.exec(source)) !== null) {
    add(match[1] || match[2], bundleUrl)
  }

  // Dynamic ES module imports: import("./chunk-XXXX.js")
  const importRegex = /\bimport\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/g
  while ((match = importRegex.exec(source)) !== null) {
    add(match[1] || match[2], bundleUrl)
  }

  // Static relative/root/subpath asset paths inside bundles (e.g. Vite mapDeps arrays).
  const assetPathRegex = /["']((?:\/[A-Za-z0-9._-]+)*\/assets\/[A-Za-z0-9_.-]+\.(?:js|mjs|css|wasm|json|svg|png|webp|woff2?)|(?:\.\.?\/)?assets\/[A-Za-z0-9_.-]+\.(?:js|mjs|css|wasm|json|svg|png|webp|woff2?))["']/g
  while ((match = assetPathRegex.exec(source)) !== null) {
    const candidate = match[1]
    const base = candidate.startsWith('./') || candidate.startsWith('../') ? bundleUrl : scopeUrl
    add(candidate, base)
  }

  return found
}

function isJavaScriptAsset(url, response) {
  const contentType = response && response.headers ? (response.headers.get('content-type') || '') : ''
  if (/javascript|ecmascript/i.test(contentType)) return true
  try {
    return JS_EXT_PATTERN.test(new URL(url).pathname)
  } catch {
    return false
  }
}

async function fetchAndCache(cache, url, fetchOptions) {
  const response = await fetch(url, fetchOptions)
  if (!isCacheableResponse(response)) return null
  await cache.put(url, response.clone())
  return response
}

async function discoverAndCache(cache) {
  const scope = getScopeUrl()
  const indexUrl = normalizeSameOrigin('./index.html', scope, true)
  const rootUrl = normalizeSameOrigin('./', scope, true)
  if (!indexUrl || !rootUrl) return

  const indexResponse = await fetch(indexUrl, { cache: 'no-cache' })
  if (!isCacheableResponse(indexResponse)) {
    throw new Error(`Unable to precache application shell (${indexResponse ? indexResponse.status : 'no response'})`)
  }
  await cache.put(indexUrl, indexResponse.clone())
  await cache.put(rootUrl, indexResponse.clone())

  const html = await indexResponse.text()
  const visited = new Set([indexUrl, rootUrl])
  const queue = extractHtmlAssets(html, indexUrl).map(url => ({ url, depth: 0 }))

  while (queue.length > 0 && visited.size < MAX_PRECACHE_URLS) {
    const item = queue.shift()
    if (!item || visited.has(item.url)) continue
    visited.add(item.url)

    let response = null
    try {
      response = await fetchAndCache(cache, item.url, { cache: 'no-cache' })
    } catch {
      continue
    }
    if (!response || item.depth >= MAX_DISCOVERY_DEPTH) continue
    if (!isJavaScriptAsset(item.url, response)) continue

    let source = ''
    try {
      source = await response.text()
    } catch {
      continue
    }
    if (source.length > MAX_SCAN_BYTES) continue
    for (const nestedUrl of extractBundleAssets(source, item.url)) {
      if (!visited.has(nestedUrl) && queue.length + visited.size < MAX_PRECACHE_URLS) {
        queue.push({ url: nestedUrl, depth: item.depth + 1 })
      }
    }
  }
}

async function getCacheStatus() {
  const cache = await caches.open(CACHE_NAME)
  const keys = await cache.keys()
  const cachedUrls = keys.map(req => (typeof req === 'string' ? req : req.url)).sort()
  return {
    type: 'CACHE_STATUS',
    cacheName: CACHE_NAME,
    count: cachedUrls.length,
    cachedUrls,
  }
}

async function cacheExplicitUrls(rawUrls) {
  const cache = await caches.open(CACHE_NAME)
  const scope = getScopeUrl()
  const list = Array.isArray(rawUrls) ? rawUrls.slice(0, MAX_PRECACHE_URLS) : []
  const seen = new Set()
  for (const raw of list) {
    const normalized = normalizeSameOrigin(raw, scope, false)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    try {
      const existing = await cache.match(normalized)
      if (existing) continue
      await fetchAndCache(cache, normalized, { cache: 'default' })
    } catch {
      // Best-effort warmup for optional or transiently unavailable URLs.
    }
  }
  return getCacheStatus()
}

function replyToMessage(event, payload) {
  if (event.ports && event.ports[0]) {
    event.ports[0].postMessage(payload)
    return
  }
  if (event.source && typeof event.source.postMessage === 'function') {
    event.source.postMessage(payload)
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => discoverAndCache(cache))
      .then(() => (typeof self.skipWaiting === 'function' ? self.skipWaiting() : undefined)),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(names => Promise.all(
        names
          .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map(name => caches.delete(name)),
      ))
      .then(() => (self.clients && typeof self.clients.claim === 'function' ? self.clients.claim() : undefined)),
  )
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (!request || request.method !== 'GET') return
  if (request.headers && request.headers.has && request.headers.has('range')) return

  const scope = getScopeUrl()
  const isNavigate = request.mode === 'navigate'
  const normalizedUrl = normalizeSameOrigin(request.url, scope, isNavigate)
  if (!normalizedUrl) return

  if (isNavigate) {
    const indexUrl = normalizeSameOrigin('./index.html', scope, true)
    const rootUrl = normalizeSameOrigin('./', scope, true)
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME)
      try {
        const response = await fetch(request)
        if (isCacheableResponse(response) && indexUrl && rootUrl) {
          await cache.put(indexUrl, response.clone())
          await cache.put(rootUrl, response.clone())
        }
        return response
      } catch {
        const cachedIndex = (indexUrl && await cache.match(indexUrl))
          || (rootUrl && await cache.match(rootUrl))
          || await cache.match(normalizedUrl)
        if (cachedIndex) return cachedIndex
        return new Response('Traitverse is offline and the application shell has not been cached yet.', {
          status: 503,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
    })())
    return
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME)
    const cached = await cache.match(normalizedUrl)
    if (cached) return cached
    try {
      const response = await fetch(request)
      if (isCacheableResponse(response)) {
        await cache.put(normalizedUrl, response.clone())
      }
      return response
    } catch {
      return new Response('Offline asset unavailable.', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
  })())
})

self.addEventListener('message', event => {
  const data = event.data
  if (!data || typeof data !== 'object') return

  switch (data.type) {
    case 'SKIP_WAITING':
      if (typeof self.skipWaiting === 'function') self.skipWaiting()
      break
    case 'GET_CACHE_STATUS':
      event.waitUntil(
        getCacheStatus()
          .then(status => replyToMessage(event, status))
          .catch(() => replyToMessage(event, { type: 'CACHE_STATUS', cacheName: CACHE_NAME, count: 0, cachedUrls: [] })),
      )
      break
    case 'CACHE_URLS':
      event.waitUntil(
        cacheExplicitUrls(data.urls)
          .then(status => replyToMessage(event, status))
          .catch(() => replyToMessage(event, { type: 'CACHE_STATUS', cacheName: CACHE_NAME, count: 0, cachedUrls: [] })),
      )
      break
    case 'CLEAR_CACHE':
      event.waitUntil(
        caches
          .keys()
          .then(names => Promise.all(names.filter(name => name.startsWith(CACHE_PREFIX)).map(name => caches.delete(name))))
          .then(() => replyToMessage(event, { type: 'CACHE_CLEARED', ok: true }))
          .catch(() => replyToMessage(event, { type: 'CACHE_CLEARED', ok: false })),
      )
      break
  }
})
