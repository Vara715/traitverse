import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CURATED_SCENARIOS,
  INCENTIVE_COOP_MAP,
  INCENTIVE_SOLO_MAP,
  buildCuratedConfiguration,
  createCuratedBundle,
  loadObstacleCourseBundle,
} from './index'

describe('curated maps, scenarios, and incentive scenario pair', () => {
  it('validates every curated bundle and confirms on-disk JSON parity', () => {
    expect(CURATED_SCENARIOS.length).toBeGreaterThanOrEqual(5)
    for (const entry of CURATED_SCENARIOS) {
      const bundle = createCuratedBundle(entry.id)
      expect(bundle.ok).toBe(true)

      const mapDisk = JSON.parse(
        readFileSync(new URL(`../../../../content/maps/${entry.id}.json`, import.meta.url), 'utf8'),
      )
      const scenarioDisk = JSON.parse(
        readFileSync(new URL(`../../../../content/scenarios/${entry.id}.json`, import.meta.url), 'utf8'),
      )
      const diskBundle = loadObstacleCourseBundle(mapDisk, scenarioDisk, entry.ruleset)
      expect(diskBundle.ok).toBe(true)
      expect(mapDisk).toEqual(entry.map)
      expect(scenarioDisk).toEqual(entry.configuration)
    }
  })

  it('supports participant counts 2..10 across curated scenarios', () => {
    for (const id of ['coop-gate', 'clue-puzzle', 'incentive-coop', 'incentive-solo'] as const) {
      for (const count of [2, 6, 10]) {
        const built = buildCuratedConfiguration(id, { participantCount: count, seed: 77 })
        expect(built.ok).toBe(true)
        if (built.ok) {
          expect(built.value.characters).toHaveLength(count)
          expect(built.value.scenario.starts).toHaveLength(count)
        }
      }
    }
  })

  it('shares identical geometry and spawn slots across the incentive scenario pair', () => {
    expect(INCENTIVE_COOP_MAP.width).toBe(INCENTIVE_SOLO_MAP.width)
    expect(INCENTIVE_COOP_MAP.height).toBe(INCENTIVE_SOLO_MAP.height)
    expect(INCENTIVE_COOP_MAP.objects).toEqual(INCENTIVE_SOLO_MAP.objects)
    expect(INCENTIVE_COOP_MAP.defaultSpawnSlots).toEqual(INCENTIVE_SOLO_MAP.defaultSpawnSlots)
    expect(INCENTIVE_COOP_MAP.extraSpawnSlots).toEqual(INCENTIVE_SOLO_MAP.extraSpawnSlots)
  })
})
