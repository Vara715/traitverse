import { test as base, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const canvas = (page: Page) => page.locator('.arena-canvas-host canvas')

export async function downloadText(page: Page, name: string) {
  const pending = page.waitForEvent('download')
  await button(page, name).click()
  const download = await pending
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export const test = base.extend<{ offlinePlayer: Page }>({
  offlinePlayer: async ({ context, page, baseURL }, use) => {
    const problems: string[] = []
    const origin = new URL(baseURL!).origin
    let disconnected = false
    page.on('pageerror', error => problems.push(error.message))
    context.on('request', request => {
      const url = new URL(request.url())
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) problems.push('External request to ' + url.origin)
    })
    await context.routeWebSocket(/.*/, socket => {
      problems.push('Unexpected WebSocket')
      return socket.close()
    })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (!/^https?:$/.test(url.protocol)) return route.continue()
      // Also deny network fallback from the service worker itself. The
      // network-first navigation handler should fall back to its saved shell.
      return !disconnected && url.origin === origin ? route.continue() : route.abort()
    })
    await page.goto('/')
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30_000 })
    const assets = await page.evaluate(async () => {
      const urls: string[] = []
      for (const name of await caches.keys()) {
        const cache = await caches.open(name)
        for (const request of await cache.keys()) urls.push(new URL(request.url).pathname)
      }
      return urls
    })
    for (const asset of [/^\/index\.html$/, /\/simulation\.worker-[\w-]+\.js$/, /\/experiment\.worker-[\w-]+\.js$/]) {
      expect(assets.some(path => asset.test(path)), 'Precached ' + asset).toBe(true)
    }
    disconnected = true
    await context.setOffline(true)
    const response = await page.reload()
    expect(response?.ok()).toBe(true)
    expect(response?.fromServiceWorker()).toBe(true)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    const missing = await page.evaluate(async () => {
      const response = await fetch('/assets/uncached-acceptance-probe.js', {
        headers: { Accept: 'application/javascript' },
      })
      return [response.status, response.headers.get('content-type')]
    })
    expect([404, 503]).toContain(missing[0])
    expect(missing[1] ?? '').not.toContain('text/html')
    await button(page, 'Play Simulation').click()
    await expect(button(page, 'Quick Start')).toBeVisible()
    await use(page)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    expect(problems).toEqual([])
  },
})
