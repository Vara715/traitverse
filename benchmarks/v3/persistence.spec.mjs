import { arch, availableParallelism, cpus, platform, totalmem } from 'node:os'
import { test, expect } from '@playwright/test'
import { createSimulation } from '../../packages/core/src/index.ts'
import { config } from './scenario.mjs'

test('ten-agent replay survives each IndexedDB write and reopening', async ({ page, browser }, info) => {
  const sim = createSimulation(config, 'run:v3')
  for (let tick = 1; tick <= 240; tick++) {
    sim.step()
    sim.events()
  }
  const replay = sim.serializeReplay()
  expect(replay.throughTick).toBe(240)
  // Use an empty document at the Vite origin to isolate the adapter from UI hydration.
  await page.route('**/v3-probe', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('/v3-probe')
  const result = await page.evaluate(async input => {
    const { createStorageAdapter } = await import('/src/storage/adapter.ts')
    const { buildReplayRecord } = await import('/src/replays/library.ts')
    const storage = createStorageAdapter({ databaseName: 'traitverse-v3-probe' })
    const check = result => {
      if (!result.ok) throw Error(result.error.message)
      return result.value
    }
    const { record } = check(buildReplayRecord(input, { id: 'v3-probe' }))
    const opened = check(await storage.open())
    const samples = []
    for (let i = 0; i <= 24; i++) {
      const next = { ...record, updatedAt: record.updatedAt + i }
      const start = performance.now()
      check(await storage.putReplayRecord(next))
      const stored = performance.now()
      const loaded = check(await storage.getReplayRecord(next.id))
      const end = performance.now()
      if (JSON.stringify(next) !== JSON.stringify(loaded)) throw Error('Replay readback mismatch')
      if (i) samples.push({ writeMs: stored - start, readMs: end - stored })
    }
    storage.close()
    const reopened = check(await storage.getReplayRecord(record.id))
    if (reopened?.updatedAt !== record.updatedAt + 24 ||
        JSON.stringify(reopened.replay) !== JSON.stringify(record.replay)) throw Error('Replay reopen mismatch')
    check(await storage.reset())
    return { databaseVersion: opened.version, bytes: record.byteSize, warmup: 1, samples }
  }, replay)
  const report = { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
    parallelism: availableParallelism(), memoryGiB: totalmem() / 2 ** 30, chromium: browser.version(),
    backend: 'IndexedDB', scenario: config.scenario.id, agents: config.characters.length,
    seed: config.seed, throughTick: replay.throughTick, ...result }
  console.info(JSON.stringify(report))
  await info.attach('indexeddb.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' })
})
