import { expect, test as browserTest } from '@playwright/test'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '../../../packages/content/src/catalog/index'
import { recordReplay } from '../../../packages/core/src/replay/index'
import { button, test } from '../../smoke/offline'

browserTest('mixed v1 records survive upgrade, offline playback, rename and deletion', async ({ page, context }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const replay = recordReplay(course, { runId: 'run:existing', throughTick: 30, checkpointInterval: 15 })
  // Construct the old row explicitly so a change to the current writer cannot change the fixture.
  const row = {
    id: 'existing', recordVersion: 1, name: 'Existing recording', createdAt: 11, updatedAt: 12,
    engineVersion: replay.engineVersion, replayVersion: replay.replayVersion, configVersion: course.configVersion,
    seed: course.seed, scenarioName: course.scenario.name, runId: replay.runId, throughTick: 30,
    checkpointCount: replay.checkpoints.length, byteSize: JSON.stringify(replay).length, replay,
  }
  const scenario = { id: 'course', config: course, name: course.scenario.name, createdAt: 7, updatedAt: 8 }
  const template = { id: course.characters[0]!.id, template: course.characters[0]!, createdAt: 4, updatedAt: 5 }
  await page.goto('/sw.js')
  await page.evaluate(({ row, scenario, template }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('traitverse', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      const prefs = db.createObjectStore('preferences')
      prefs.put('Focused', 'profile')
      prefs.put('do not coerce', 1)
      prefs.put('invalid', '')
      prefs.put({ reducedMotion: true }, 'ui-settings')
      db.createObjectStore('settings', { keyPath: 'key' }).put({ key: 'profile', value: 'Balanced', updatedAt: 9 })
      db.createObjectStore('templates', { keyPath: 'id' }).put(template)
      db.createObjectStore('scenarios', { keyPath: 'id' }).put(scenario)
      const replays = db.createObjectStore('replays', { keyPath: 'id' })
      replays.put(row)
      replays.put({ ...row, id: 'broken', replay: { ...row.replay, commands: 'bad' } })
      replays.put({ ...row, id: 'legacy', name: 'Older engine', replay: { ...row.replay, engineVersion: '0.8.0' } })
      replays.put({ ...row, id: 'future', name: 'Future format', replay: { ...row.replay, replayVersion: 99 } })
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  }), { row, scenario, template })
  await page.goto('/')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await context.setOffline(true)
  const read = () => page.evaluate(() => new Promise<Record<string, unknown>>((resolve, reject) => {
    const request = indexedDB.open('traitverse')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(['settings', 'templates', 'scenarios', 'replays'])
      const settings = tx.objectStore('settings').getAll()
      const templates = tx.objectStore('templates').getAll()
      const scenarios = tx.objectStore('scenarios').getAll()
      const replays = tx.objectStore('replays').getAll()
      const indexes = Array.from(tx.objectStore('replays').indexNames)
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => resolve({
        version: db.version, settings: settings.result, templates: templates.result,
        scenarios: scenarios.result, replays: replays.result, indexes,
      })
      db.close()
    }
  }))
  const before = await read()
  expect(before).toMatchObject({
    version: 2, templates: [template], scenarios: [scenario],
    indexes: ['engineVersion', 'runId', 'updatedAt'],
    settings: [{ key: 'profile', value: 'Balanced', updatedAt: 9 },
      { key: 'ui-settings', value: { reducedMotion: true }, updatedAt: expect.any(Number) }],
  })
  expect(before.replays).toContainEqual(row)
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  expect(await read()).toEqual(before)
  await button(page, 'Replay Library').click()
  const library = page.getByRole('region', { name: 'Replay library' })
  await expect(library).toContainText('1 unreadable')
  await expect(library).toContainText('Unsupported')
  await button(page, 'View Snapshots').click()
  await expect(page.getByText('Snapshot-only fallback')).toBeVisible()
  const existing = library.getByRole('listitem').filter({ hasText: 'Existing recording' })
  await existing.getByRole('button', { name: 'Open' }).click()
  const slider = page.getByLabel('Seek replay tick')
  await button(page, 'Step +1').click()
  await expect(slider).toHaveValue('1')
  await button(page, 'Play').click()
  await expect(slider).toHaveValue('30')
  await expect(page.getByText('Checkpoints verified: 3 / 3')).toBeVisible()
  await existing.getByRole('button', { name: 'Rename' }).click()
  await page.getByLabel('Replay name').fill('Renamed')
  await button(page, 'Save').click()
  const renamed = library.getByRole('listitem').filter({ hasText: 'Renamed' })
  await renamed.getByRole('button', { name: 'Delete' }).click()
  await expect(slider).toHaveCount(0)
  await page.reload()
  const after = await read()
  expect(after).toEqual({ ...before, replays: (before.replays as (typeof row)[]).filter(item => item.id !== row.id) })
  expect(errors).toEqual([])
})

test('a generated long link opens in a fresh offline tab and survives a reload', async ({ offlinePlayer, context }) => {
  await button(offlinePlayer, 'Sharing').click()
  await offlinePlayer.getByRole('combobox', { name: 'Scenario' }).selectOption('obstacle-course')
  await button(offlinePlayer, 'Generate Share Link & JSON').click()
  const link = await offlinePlayer.getByLabel('Shareable URL fragment').inputValue()
  expect(new URL(link).hash.length).toBeGreaterThan(2048)
  const tab = await context.newPage()
  const launch = button(tab, 'Launch Imported Scenario')
  expect((await tab.goto(link))?.fromServiceWorker()).toBe(true)
  await expect(launch).toBeVisible()
  expect((await tab.reload())?.fromServiceWorker()).toBe(true)
  await expect(launch).toBeVisible()
  expect(tab.url()).toBe(link)
  await tab.goto('#scenario=v1.AAAA')
  await expect(tab.getByRole('alert')).toBeVisible()
  await expect(launch).toHaveCount(0)
  await tab.goto(link)
  await expect(launch).toBeVisible()
  await launch.click()
  await expect(tab.getByRole('heading', { name: course.scenario.name, exact: true })).toBeVisible()
})

test('a request that succeeds before abort does not publish a replay, and saving can retry', async ({ offlinePlayer: page }) => {
  await button(page, 'Replays').click()
  await expect(page.getByText('No replays saved locally yet.')).toBeVisible()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      const request = key === undefined ? put.call(this, value) : put.call(this, value, key)
      if (this.name === 'replays') {
        IDBObjectStore.prototype.put = put
        request.addEventListener('success', () => this.transaction.abort(), { once: true })
      }
      return request
    }
  })
  const generate = button(page, 'Generate Cooperative Gate Sample Replay')
  await generate.click()
  await expect(page.getByRole('alert')).toContainText(/interrupt|abort/i)
  await expect(button(page, 'Open')).toHaveCount(0)
  await generate.click()
  await expect(page.getByText('Exact replay', { exact: true })).toBeVisible()
  await page.reload()
  await button(page, 'Replay Library').click()
  await expect(button(page, 'Open')).toHaveCount(1)
  await button(page, 'Open').click()
  await button(page, 'Step +1').click()
  await expect(page.getByLabel('Seek replay tick')).toHaveValue('1')
})
