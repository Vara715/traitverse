import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  OFFLINE_CACHE_NAME,
  OFFLINE_CACHE_PREFIX,
  extractBundleAssetUrls,
  extractHtmlAssetUrls,
  normalizeHostingBasePath,
  normalizeSameOriginUrl,
  registerOfflineServiceWorker,
  resolveOfflineAssetUrl,
  resolveServiceWorkerUrls,
} from './index'

const ORIGIN = 'https://traitverse.local'
const SCOPE = `${ORIGIN}/`
const DIST_DIR = resolve(process.cwd(), 'apps/web/dist')
const SW_PATH = resolve(process.cwd(), 'apps/web/public/sw.js')

interface MockCache {
  entries: Map<string, Response>
  put(key: string | Request, value: Response): Promise<void>
  match(key: string | Request): Promise<Response | undefined>
  keys(): Promise<Request[]>
}

function createServiceWorkerHarness(
  files: ReadonlyMap<string, { body: string; contentType: string }>,
  scopePath = '/',
) {
  const cachesMap = new Map<string, MockCache>()
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  let offline = false
  let skipWaitingCalled = false
  let clientsClaimed = false
  const scopeUrl = `${ORIGIN}${scopePath}`
  const swUrl = `${scopeUrl}sw.js`

  const openCache = (name: string): MockCache => {
    let existing = cachesMap.get(name)
    if (!existing) {
      const entries = new Map<string, Response>()
      existing = {
        entries,
        async put(key, value) {
          const url = typeof key === 'string' ? key : key.url
          entries.set(url, value.clone())
        },
        async match(key) {
          const url = typeof key === 'string' ? key : key.url
          const found = entries.get(url)
          return found ? found.clone() : undefined
        },
        async keys() {
          return [...entries.keys()].map(url => new Request(url))
        },
      }
      cachesMap.set(name, existing)
    }
    return existing
  }

  const cachesApi = {
    async open(name: string) {
      return openCache(name)
    },
    async keys() {
      return [...cachesMap.keys()]
    },
    async delete(name: string) {
      return cachesMap.delete(name)
    },
  }

  const fetchMock = async (input: string | Request): Promise<Response> => {
    if (offline) throw new TypeError('Failed to fetch (offline)')
    const url = typeof input === 'string' ? input : input.url
    const parsed = new URL(url)
    const entry = files.get(parsed.pathname)
    if (!entry) return new Response('Not found', { status: 404 })
    return new Response(entry.body, {
      status: 200,
      headers: { 'content-type': entry.contentType },
    })
  }

  const selfObj = {
    location: new URL(swUrl),
    registration: { scope: scopeUrl },
    clients: {
      async claim() {
        clientsClaimed = true
      },
    },
    async skipWaiting() {
      skipWaitingCalled = true
    },
    addEventListener(type: string, handler: (event: unknown) => void) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
  }

  const context = vm.createContext({
    self: selfObj,
    caches: cachesApi,
    fetch: fetchMock,
    URL,
    Response,
    Request,
    Headers,
    Set,
    Map,
    Promise,
    RegExp,
  })

  const swSource = readFileSync(SW_PATH, 'utf8')
  vm.runInContext(swSource, context, { filename: SW_PATH })

  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const waiters: Promise<unknown>[] = []
    const ev = {
      ...event,
      waitUntil(promise: Promise<unknown>) {
        waiters.push(promise)
      },
    }
    for (const handler of listeners.get(type) ?? []) {
      handler(ev)
    }
    await Promise.all(waiters)
  }

  const dispatchFetch = async (request: Request): Promise<Response | undefined> => {
    let result: Promise<Response> | undefined
    const ev = {
      request,
      respondWith(promise: Promise<Response>) {
        result = promise
      },
      waitUntil() {},
    }
    for (const handler of listeners.get('fetch') ?? []) {
      handler(ev)
    }
    return result ? await result : undefined
  }

  const sendMessage = async (data: unknown): Promise<unknown> => {
    let reply: unknown = undefined
    await dispatch('message', {
      data,
      ports: [{
        postMessage(payload: unknown) {
          reply = payload
        },
      }],
    })
    return reply
  }

  return {
    cachesMap,
    dispatch,
    dispatchFetch,
    sendMessage,
    setOffline(value: boolean) {
      offline = value
    },
    get skipWaitingCalled() { return skipWaitingCalled },
    get clientsClaimed() { return clientsClaimed },
  }
}

function loadBuiltFiles(): {
  files: Map<string, { body: string; contentType: string }>
  html: string
  jsPath: string
  cssPath: string
  workerPath: string
} {
  const html = readFileSync(resolve(DIST_DIR, 'index.html'), 'utf8')
  const assetFiles = readdirSync(resolve(DIST_DIR, 'assets'))
  const jsFile = assetFiles.find(name => name.startsWith('index-') && name.endsWith('.js'))
  const cssFile = assetFiles.find(name => name.startsWith('index-') && name.endsWith('.css'))
  const workerFile = assetFiles.find(name => name.startsWith('simulation.worker-') && name.endsWith('.js'))
  if (!jsFile || !cssFile || !workerFile) {
    throw new Error('Expected built web assets (index JS/CSS and simulation worker) in apps/web/dist/assets')
  }
  const files = new Map<string, { body: string; contentType: string }>([
    ['/index.html', { body: html, contentType: 'text/html; charset=utf-8' }],
    [`/assets/${jsFile}`, { body: readFileSync(resolve(DIST_DIR, 'assets', jsFile), 'utf8'), contentType: 'application/javascript' }],
    [`/assets/${cssFile}`, { body: readFileSync(resolve(DIST_DIR, 'assets', cssFile), 'utf8'), contentType: 'text/css' }],
    [`/assets/${workerFile}`, { body: readFileSync(resolve(DIST_DIR, 'assets', workerFile), 'utf8'), contentType: 'application/javascript' }],
  ])
  return {
    files,
    html,
    jsPath: `/assets/${jsFile}`,
    cssPath: `/assets/${cssFile}`,
    workerPath: `/assets/${workerFile}`,
  }
}

describe('offline asset discovery and service worker', () => {
  it('discovers built app shell, JS/CSS and worker asset URLs while rejecting unsafe URLs', () => {
    const built = loadBuiltFiles()
    const htmlAssets = extractHtmlAssetUrls(built.html, `${ORIGIN}/index.html`, SCOPE)
    expect(htmlAssets).toContain(`${ORIGIN}${built.jsPath}`)
    expect(htmlAssets).toContain(`${ORIGIN}${built.cssPath}`)

    const jsSource = built.files.get(built.jsPath)!.body
    const bundleAssets = extractBundleAssetUrls(jsSource, `${ORIGIN}${built.jsPath}`, SCOPE)
    expect(bundleAssets).toContain(`${ORIGIN}${built.workerPath}`)

    expect(normalizeSameOriginUrl('https://evil.example/a.js', SCOPE, SCOPE)).toBeNull()
    expect(normalizeSameOriginUrl('/sw.js', SCOPE, SCOPE)).toBeNull()
    expect(normalizeSameOriginUrl('/assets/../secret.json', SCOPE, SCOPE)).toBeNull()
    expect(normalizeSameOriginUrl('/index.html?foo=1#scenario=v1.abc', SCOPE, SCOPE, true)).toBe(`${ORIGIN}/index.html`)
  })

  it('caches built app and worker assets on install and serves offline relaunches', async () => {
    const built = loadBuiltFiles()
    const harness = createServiceWorkerHarness(built.files)

    // Pre-seed a stale cache from an older release to test activation cleanup.
    harness.cachesMap.set(`${OFFLINE_CACHE_PREFIX}old`, {
      entries: new Map(),
      async put() {},
      async match() { return undefined },
      async keys() { return [] },
    })

    await harness.dispatch('install', {})
    expect(harness.skipWaitingCalled).toBe(true)

    await harness.dispatch('activate', {})
    expect(harness.clientsClaimed).toBe(true)
    expect(harness.cachesMap.has(`${OFFLINE_CACHE_PREFIX}old`)).toBe(false)
    expect(harness.cachesMap.has(OFFLINE_CACHE_NAME)).toBe(true)

    const status = await harness.sendMessage({ type: 'GET_CACHE_STATUS' }) as {
      type: string
      cacheName: string
      count: number
      cachedUrls: string[]
    }
    expect(status.type).toBe('CACHE_STATUS')
    expect(status.cacheName).toBe(OFFLINE_CACHE_NAME)
    expect(status.cachedUrls).toContain(`${ORIGIN}/index.html`)
    expect(status.cachedUrls).toContain(`${ORIGIN}/`)
    expect(status.cachedUrls).toContain(`${ORIGIN}${built.jsPath}`)
    expect(status.cachedUrls).toContain(`${ORIGIN}${built.cssPath}`)
    expect(status.cachedUrls).toContain(`${ORIGIN}${built.workerPath}`)

    // Disable networking completely and verify relaunch + worker asset loading succeed.
    harness.setOffline(true)

    const navRequest = {
      method: 'GET',
      mode: 'navigate',
      url: `${ORIGIN}/?offline=1#scenario=v1.abc`,
      headers: new Headers(),
    } as unknown as Request
    const navResponse = await harness.dispatchFetch(navRequest)
    expect(navResponse?.status).toBe(200)
    expect(await navResponse?.text()).toBe(built.html)

    // Long share-URL navigation (> 2,048 chars hash fragment) must still serve cached index.html offline.
    const longShareNav = {
      method: 'GET',
      mode: 'navigate',
      url: `${ORIGIN}/#scenario=v1.${'A'.repeat(3200)}`,
      headers: new Headers(),
    } as unknown as Request
    const longShareResponse = await harness.dispatchFetch(longShareNav)
    expect(longShareResponse?.status).toBe(200)
    expect(await longShareResponse?.text()).toBe(built.html)

    // Oversized navigation URLs above the fragment ceiling and oversized asset fetches remain rejected.
    const oversizedNav = {
      method: 'GET',
      mode: 'navigate',
      url: `${ORIGIN}/#scenario=v1.${'A'.repeat(70000)}`,
      headers: new Headers(),
    } as unknown as Request
    expect(await harness.dispatchFetch(oversizedNav)).toBeUndefined()
    const oversizedAsset = await harness.dispatchFetch(new Request(`${ORIGIN}/assets/${'a'.repeat(2100)}.js`))
    expect(oversizedAsset).toBeUndefined()

    const workerRequest = new Request(`${ORIGIN}${built.workerPath}`, { method: 'GET' })
    const workerResponse = await harness.dispatchFetch(workerRequest)
    expect(workerResponse?.status).toBe(200)
    expect(await workerResponse?.text()).toBe(built.files.get(built.workerPath)!.body)

    const jsRequest = new Request(`${ORIGIN}${built.jsPath}`, { method: 'GET' })
    const jsResponse = await harness.dispatchFetch(jsRequest)
    expect(jsResponse?.status).toBe(200)

    const cssRequest = new Request(`${ORIGIN}${built.cssPath}`, { method: 'GET' })
    const cssResponse = await harness.dispatchFetch(cssRequest)
    expect(cssResponse?.status).toBe(200)

    // Uncached asset offline returns an honest 503 instead of crashing.
    const missingResponse = await harness.dispatchFetch(new Request(`${ORIGIN}/assets/missing.js`))
    expect(missingResponse?.status).toBe(503)

    // CLEAR_CACHE deletes all Traitverse caches cleanly.
    const cleared = await harness.sendMessage({ type: 'CLEAR_CACHE' }) as { ok: boolean }
    expect(cleared.ok).toBe(true)
    expect(harness.cachesMap.size).toBe(0)
  })

  it('registers safely when unsupported or failing and reports recoverable status', async () => {
    const unsupported = await registerOfflineServiceWorker()
    expect(unsupported.status.phase).toBe('unsupported')
    expect(unsupported.status.error).toBeTruthy()
    unsupported.dispose()

    const failingContainer = {
      controller: null,
      async register() {
        throw new Error('Blocked by browser policy')
      },
    } as unknown as ServiceWorkerContainer
    const failed = await registerOfflineServiceWorker({ serviceWorker: failingContainer })
    expect(failed.status.phase).toBe('error')
    expect(failed.status.error).toContain('Blocked by browser policy')
    failed.dispose()
  })

  it('normalizes hosting base paths and resolves subpath worker and offline asset URLs', async () => {
    expect(normalizeHostingBasePath()).toBe('/')
    expect(normalizeHostingBasePath('')).toBe('/')
    expect(normalizeHostingBasePath('/')).toBe('/')
    expect(normalizeHostingBasePath('.')).toBe('./')
    expect(normalizeHostingBasePath('./')).toBe('./')
    expect(normalizeHostingBasePath('/traitverse')).toBe('/traitverse/')
    expect(normalizeHostingBasePath('traitverse/')).toBe('/traitverse/')
    expect(normalizeHostingBasePath('org/traitverse')).toBe('/org/traitverse/')
    expect(normalizeHostingBasePath('https://cdn.example.org/traitverse')).toBe('https://cdn.example.org/traitverse/')

    expect(() => normalizeHostingBasePath('//evil.example/traitverse/')).toThrow()
    expect(() => normalizeHostingBasePath('/traitverse/../other/')).toThrow()
    expect(() => normalizeHostingBasePath('/traitverse/?debug=1')).toThrow()
    expect(() => normalizeHostingBasePath('/traitverse/#top')).toThrow()
    expect(() => normalizeHostingBasePath(['https://', 'user', ':', 'pass', '@example.org/traitverse/'].join(''))).toThrow()
    expect(() => normalizeHostingBasePath('javascript:alert(1)')).toThrow()
    expect(() => normalizeHostingBasePath('./subpath/')).toThrow()

    expect(resolveOfflineAssetUrl('sw.js', '/')).toBe('/sw.js')
    expect(resolveOfflineAssetUrl('/sw.js', '/traitverse/')).toBe('/traitverse/sw.js')
    expect(resolveOfflineAssetUrl('./sw.js', './')).toBe('./sw.js')
    expect(resolveServiceWorkerUrls('/traitverse/')).toEqual({
      scriptUrl: '/traitverse/sw.js',
      scope: '/traitverse/',
    })
    expect(resolveServiceWorkerUrls('https://cdn.example.org/traitverse/', 'https://app.example.org')).toEqual({
      scriptUrl: './sw.js',
      scope: './',
    })

    const subScope = `${ORIGIN}/traitverse/`
    const subHtml = [
      '<link rel="stylesheet" crossorigin href="/traitverse/assets/index-ABC.css">',
      '<script type="module" crossorigin src="/traitverse/assets/index-ABC.js"></script>',
      '<script type="module" crossorigin src="/other-app/assets/ignored.js"></script>',
    ].join('\n')
    expect(extractHtmlAssetUrls(subHtml, `${subScope}index.html`, subScope)).toEqual([
      `${subScope}assets/index-ABC.js`,
      `${subScope}assets/index-ABC.css`,
    ])

    const subBundle = [
      'new Worker(new URL("/traitverse/assets/simulation.worker-111.js", import.meta.url), { type: "module" })',
      'new Worker(new URL("./experiment.worker-222.js", import.meta.url), { type: "module" })',
      'import("./ArenaWorkspace-333.js")',
      'const deps = ["/traitverse/assets/lazy-444.js", "/other-app/assets/secret-555.js"]',
    ].join('\n')
    expect(extractBundleAssetUrls(subBundle, `${subScope}assets/index-ABC.js`, subScope)).toEqual([
      `${subScope}assets/simulation.worker-111.js`,
      `${subScope}assets/experiment.worker-222.js`,
      `${subScope}assets/ArenaWorkspace-333.js`,
      `${subScope}assets/lazy-444.js`,
    ])
    expect(normalizeSameOriginUrl('/traitverse2/assets/a.js', subScope, subScope)).toBeNull()
    expect(normalizeSameOriginUrl('/traitverse/sw.js', subScope, subScope)).toBeNull()

    const registered: Array<{ scriptUrl: string; scope: string | undefined }> = []
    const mockContainer = {
      controller: null,
      async register(scriptUrl: string | URL, options?: RegistrationOptions) {
        registered.push({ scriptUrl: String(scriptUrl), scope: options?.scope })
        return {
          scope: `${ORIGIN}/traitverse/`,
          active: null,
          waiting: null,
          installing: null,
          addEventListener() {},
          removeEventListener() {},
        } as unknown as ServiceWorkerRegistration
      },
    } as unknown as ServiceWorkerContainer
    const handle = await registerOfflineServiceWorker({
      basePath: '/traitverse/',
      serviceWorker: mockContainer,
      loadedResourceUrls: [],
    })
    expect(registered).toEqual([{ scriptUrl: '/traitverse/sw.js', scope: '/traitverse/' }])
    handle.dispose()

    // Service worker under /traitverse/ discovers subpath mapDeps and rejects sibling scopes.
    const subFiles = new Map<string, { body: string; contentType: string }>([
      ['/traitverse/index.html', { body: '<script type="module" src="/traitverse/assets/index-1.js"></script>', contentType: 'text/html' }],
      ['/traitverse/assets/index-1.js', { body: 'const deps=["/traitverse/assets/lazy-2.js","/traitverse2/assets/leak.js"]', contentType: 'application/javascript' }],
      ['/traitverse/assets/lazy-2.js', { body: 'export const ok = true', contentType: 'application/javascript' }],
      ['/traitverse2/assets/leak.js', { body: 'export const leak = true', contentType: 'application/javascript' }],
    ])
    const subHarness = createServiceWorkerHarness(subFiles, '/traitverse/')
    await subHarness.dispatch('install', {})
    const subStatus = await subHarness.sendMessage({ type: 'GET_CACHE_STATUS' }) as { cachedUrls: string[] }
    expect(subStatus.cachedUrls).toContain(`${subScope}index.html`)
    expect(subStatus.cachedUrls).toContain(`${subScope}assets/lazy-2.js`)
    expect(subStatus.cachedUrls).not.toContain(`${ORIGIN}/traitverse2/assets/leak.js`)
  })
})
