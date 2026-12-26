import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '@traitverse/schema/content'
import { validateConfigurationData, validateMapDefinitionData } from '../validation/index'
import {
  CURATED_SCENARIOS,
  DEFAULT_CUSTOM_EMERGENCE_PACK,
  SCENARIO_EXTENSIONS_BY_ID,
  SEVEN_MODE_IDS,
  buildCuratedConfiguration,
  createCuratedBundle,
  getCuratedScenario,
  loadCourseRuleset,
  loadObstacleCourseBundle,
  validateScenarioExtensions,
} from './index'

describe('seven playable modes and advanced authoring extensions', () => {
  it('provides playable, validated bundles and disk JSON parity for all seven modes', () => {
    expect(SEVEN_MODE_IDS).toHaveLength(7)
    for (const modeId of SEVEN_MODE_IDS) {
      const entry = getCuratedScenario(modeId)
      expect(entry.id).toBe(modeId)
      expect(entry.isSevenModePrimary).toBe(true)

      const bundle = createCuratedBundle(modeId)
      expect(bundle.ok).toBe(true)
      expect(parseConfiguration(entry.configuration)).toEqual(entry.configuration)

      const semantic = validateConfigurationData(entry.configuration, { ruleset: entry.ruleset })
      expect(semantic.ok).toBe(true)
      const mapCheck = validateMapDefinitionData(entry.map)
      expect(mapCheck.ok).toBe(true)

      const mapDisk = JSON.parse(
        readFileSync(new URL(`../../../../content/maps/${modeId}.json`, import.meta.url), 'utf8'),
      )
      const scenarioDisk = JSON.parse(
        readFileSync(new URL(`../../../../content/scenarios/${modeId}.json`, import.meta.url), 'utf8'),
      )
      expect(mapDisk).toEqual(entry.map)
      expect(scenarioDisk).toEqual(entry.configuration)
      expect(loadObstacleCourseBundle(mapDisk, scenarioDisk, entry.ruleset).ok).toBe(true)

      if (modeId === 'custom-sandbox') {
        expect(entry.configuration.scenario.tickLimit).toBeNull()
        expect(entry.ruleset.endConditions.completionCondition).toBe('never')
        expect(entry.unlimitedPolicy).toBeTruthy()
      } else {
        expect(entry.configuration.scenario.objectives.length).toBeGreaterThanOrEqual(1)
        expect(entry.ruleset.endConditions.tickLimit).not.toBeNull()
      }
    }
    expect(CURATED_SCENARIOS.length).toBe(10)
  })

  it('supports participant counts 2, 6, and 10 across all five new scenarios', () => {
    const newIds = [
      'maze-puzzle',
      'resource-survival',
      'resource-competition',
      'long-term-progression',
      'custom-sandbox',
    ] as const
    for (const id of newIds) {
      for (const count of [2, 6, 10]) {
        const built = buildCuratedConfiguration(id, { participantCount: count, seed: 314 })
        expect(built.ok).toBe(true)
        if (built.ok) {
          expect(built.value.characters).toHaveLength(count)
          expect(built.value.scenario.starts).toHaveLength(count)
          expect(validateConfigurationData(built.value).ok).toBe(true)
        }
      }
    }
  })

  it('validates all scenario extensions, ruleset JSONs, and custom emergence pack while rejecting invalid payloads', () => {
    for (const modeId of SEVEN_MODE_IDS) {
      const entry = getCuratedScenario(modeId)
      const ext = SCENARIO_EXTENSIONS_BY_ID[modeId]
      const res = validateScenarioExtensions(ext, {
        knownObjectIds: new Set(entry.map.objects.map(o => o.id)),
        knownActionIds: new Set(entry.configuration.actions.map(a => a.id)),
        knownTeamIds: new Set(entry.ruleset.teams.map(t => t.id)),
      })
      expect(res.ok).toBe(true)

      const rulesetDisk = JSON.parse(
        readFileSync(new URL(`../../../../content/rulesets/${modeId}.json`, import.meta.url), 'utf8'),
      )
      expect(rulesetDisk).toEqual(entry.ruleset)
      expect(loadCourseRuleset(rulesetDisk, {
        knownObjectIds: new Set(entry.map.objects.map(o => o.id)),
        knownCharacterIds: new Set(entry.configuration.characters.map(c => c.id)),
      }).ok).toBe(true)
    }

    const customEmergenceDisk = JSON.parse(
      readFileSync(new URL('../../../../content/emergence/custom-rules.json', import.meta.url), 'utf8'),
    )
    expect(customEmergenceDisk).toEqual(DEFAULT_CUSTOM_EMERGENCE_PACK)

    const badExt = {
      ...SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'],
      script: 'alert(1)',
    }
    const rejected = validateScenarioExtensions(badExt)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(rejected.errors.some(e => e.code === 'scriptRejected')).toBe(true)
    }

    const badWindow = {
      ...SCENARIO_EXTENSIONS_BY_ID['maze-puzzle'],
      timedObjects: [
        {
          objectId: 'timed_seal',
          actionId: 'timed-passage--60--36--inner_seal',
          kind: 'passage',
          periodTicks: 60,
          openTicks: 70,
          phaseOffsetTicks: 0,
          respawnCooldownTicks: 0,
        },
      ],
    }
    expect(validateScenarioExtensions(badWindow).ok).toBe(false)

    const badUnlimited = {
      ...SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'],
      longDuration: {
        ...SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'].longDuration,
        unlimited: true,
        tickLimit: 1800,
      },
    }
    expect(validateScenarioExtensions(badUnlimited).ok).toBe(false)
  })
})
