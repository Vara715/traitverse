import { expect, test } from '@playwright/test'
import { button } from './offline'

test('opening Replays upgrades a real v1 profile and retains it on offline relaunch', async ({ page, context }) => {
  test.fail(true, 'App keeps its v1 idb-keyval preferences connection open, blocking the v2 storage upgrade; tracked in docs/acceptance/mvp.md')
  // Use a same-origin static document before the application first opens IndexedDB.
  await page.goto('/sw.js')
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('traitverse', 1)
    request.onupgradeneeded = () => {
      const preferences = request.result.createObjectStore('preferences')
      preferences.put('Focused', 'profile')
      preferences.put('invalid key', '')
      preferences.put('ignored', 'x'.repeat(129))
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Focused trait weights' })).toBeVisible()
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await context.setOffline(true)
  await button(page, 'Replays').click()
  await expect.poll(() => page.evaluate(async () =>
    (await indexedDB.databases()).find(db => db.name === 'traitverse')?.version)).toBe(2)
  const settings = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open('traitverse')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(['settings', 'replays', 'scenarios'])
      const rows = tx.objectStore('settings').getAll()
      const replayIndexes = Array.from(tx.objectStore('replays').indexNames)
      const scenarioIndexes = Array.from(tx.objectStore('scenarios').indexNames)
      rows.onerror = () => reject(rows.error)
      rows.onsuccess = () => resolve({ stores: Array.from(db.objectStoreNames), rows: rows.result, replayIndexes, scenarioIndexes })
      db.close()
    }
  }))
  expect(settings).toEqual({ stores: ['preferences', 'replays', 'scenarios', 'settings', 'templates'],
    replayIndexes: ['engineVersion', 'runId', 'updatedAt'], scenarioIndexes: ['name', 'updatedAt'],
    rows: [{ key: 'profile', value: 'Focused', updatedAt: expect.any(Number) }] })
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  await expect(page.getByRole('heading', { name: 'Focused trait weights' })).toBeVisible()
})
