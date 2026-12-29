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
const MAX_SCENARIO_FRAGMENT_LENGTH = 64 * 1024
const ASSET_EXT_PATTERN = /\.(?:js|mjs|css|wasm|json|svg|png|webp|jpg|jpeg|ico|woff2?)$/i
const JS_EXT_PATTERN = /\.(?:js|mjs)$/i

function getScopeUrl() {
  if (self.registration && self.registration.scope) {
    return self.registration.scope
  }
  return new URL('./', self.location.href).href
}

function normalizeSameOrigin(raw, baseUrl, stripSearch) {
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
  let base
  let resolved
  try {
    base = new URL(getScopeUrl())
    resolved = new URL(raw, baseUrl || base.href)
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

function isCacheableResponse(response) {
  if (!response || response.status !== 200) return false
  if (response.type && response.type !== 'basic' && response.type !== 'default') return false
  const vary = response.headers && response.headers.get ? (response.headers.get('vary') || '') : ''
  if (vary.split(',').some(token => token.trim() === '*')) return false
  return true
}

function createCleanShellResponse(html, source) {
  const headers = new Headers(source.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  headers.delete('location')
  headers.delete('transfer-encoding')
  return new Response(html, {
    status: source.status,
    statusText: source.statusText,
    headers,
  })
}

function isHtml(response) {
  return /^text\/html(?:;|$)/i.test(response?.headers.get('content-type') || '')
}

function isStaticAsset(url) {
  return ASSET_EXT_PATTERN.test(new URL(url).pathname)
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
  if (!isCacheableResponse(response) || isHtml(response) || response.redirected) return null
  await cache.put(url, response.clone())
  return response
}

async function discoverAndCache(cache) {
  const scope = getScopeUrl()
  const indexUrl = normalizeSameOrigin('./index.html', scope, true)
  const rootUrl = normalizeSameOrigin('./', scope, true)
  if (!indexUrl || !rootUrl) throw new Error('Invalid offline shell address')

  const indexResponse = await fetch(indexUrl, { cache: 'no-cache' })
  if (!isCacheableResponse(indexResponse) || !isHtml(indexResponse)
      || (indexResponse.redirected && indexResponse.url !== rootUrl)) {
    throw new Error(`Unable to precache application shell (${indexResponse ? indexResponse.status : 'no response'})`)
  }
  const html = await indexResponse.clone().text()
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
      // Optional resources can be unavailable on first visit.
    }
    if (!response && item.depth === 0 && /\.(?:m?js|css)$/i.test(new URL(item.url).pathname)) {
      throw new Error('Unable to precache application entry assets')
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

  // Avoid replacing a working release with HTML whose entry assets failed.
  const shellResponse = indexResponse.redirected
    ? createCleanShellResponse(html, indexResponse)
    : indexResponse
  await cache.put(indexUrl, shellResponse.clone())
  await cache.put(rootUrl, shellResponse)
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
    if (!normalized || seen.has(normalized) || !isStaticAsset(normalized)) continue
    seen.add(normalized)
    try {
      const existing = await cache.match(normalized)
      if (existing && isCacheableResponse(existing) && !isHtml(existing)) continue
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

function unavailable(message) {
  return new Response(message, {
    status: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

async function serveNavigation(request, url, scope) {
  const index = new URL('index.html', scope).href
  let response
  try {
    response = await fetch(request)
  } catch {
    // Look up the canonical shell below.
  }
  if (response && response.status < 500) {
    // A deep link, redirect, error document or unrelated file must never replace the shell.
    if ((url === index || url === scope) && isCacheableResponse(response)
        && !response.redirected && isHtml(response) && !new URL(request.url).search) {
      try {
        const cache = await caches.open(CACHE_NAME)
        const html = await response.clone().text()
        for (const asset of extractHtmlAssets(html, index)) {
          if (/\.(?:m?js|css)$/i.test(new URL(asset).pathname) && !await cache.match(asset)) return response
        }
        await cache.put(index, response.clone())
        await cache.put(scope, response.clone())
      } catch {
        // Quota or cache permissions must not discard a working network response.
      }
    }
    return response
  }
  try {
    const cache = await caches.open(CACHE_NAME)
    for (const key of [index, scope]) {
      const cached = await cache.match(key)
      if (isCacheableResponse(cached) && !cached.redirected && isHtml(cached)) return cached
    }
  } catch {
    // Cache storage can be unavailable even with a controlling worker.
  }
  return response || unavailable('Traitverse is offline. Reconnect to cache the application shell.')
}

async function serveAsset(request, url) {
  let cache
  try {
    cache = await caches.open(CACHE_NAME)
    const cached = await cache.match(url)
    if (isCacheableResponse(cached) && !isHtml(cached)) return cached
  } catch {
    // Continue to the network on cache read failures.
  }
  let response
  try {
    response = await fetch(request)
  } catch {
    return unavailable('Offline asset unavailable.')
  }
  if (isHtml(response)) return unavailable('Expected an application asset, received HTML.')
  if (cache && isCacheableResponse(response) && !response.redirected) {
    try {
      await cache.put(url, response.clone())
    } catch {
      // The fetched asset is still usable.
    }
  }
  return response
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (!request || request.method !== 'GET' || request.headers?.has('range')) return

  const scope = getScopeUrl()
  const navigate = request.mode === 'navigate'
  const url = normalizeSameOrigin(request.url, scope, navigate)
  if (!url) return
  const path = new URL(url).pathname
  if (isStaticAsset(url)) {
    const asset = normalizeSameOrigin(request.url, scope, false)
    if (asset) event.respondWith(serveAsset(request, asset))
  } else if (navigate && (url === new URL('index.html', scope).href || !/\.[^/]+$/.test(path))) {
    event.respondWith(serveNavigation(request, url, scope))
  }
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
