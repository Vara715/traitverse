import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '@traitverse/schema/content'
import {
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  OBSTACLE_COURSE_RULESET,
  buildObstacleCourseConfiguration,
  createDefaultObstacleCourseBundle,
  createObstacleCourseRulesetSpec,
  loadConfiguration,
  loadCourseRuleset,
  loadObstacleCourseBundle,
  loadObstacleMap,
} from './index'

describe('curated obstacle course content and typed loader', () => {
  it('loads the default six-participant bundle with alternate routes, checkpoints, goal, and explicit end conditions', () => {
    const bundle = createDefaultObstacleCourseBundle()
    expect(bundle.ok).toBe(true)
    if (!bundle.ok) return

    expect(bundle.value.map.defaultParticipantCount).toBe(6)
    expect(bundle.value.map.defaultSpawnSlots).toHaveLength(6)
    expect(bundle.value.map.extraSpawnSlots).toHaveLength(4)
    expect(bundle.value.map.routes.length).toBeGreaterThanOrEqual(3)
    expect(bundle.value.configuration.characters).toHaveLength(6)
    expect(bundle.value.configuration.scenario.starts).toHaveLength(6)
    expect(bundle.value.configuration.scenario.tickLimit).toBe(1800)
    expect(Object.isFrozen(bundle.value)).toBe(true)

    // Exact compatibility with @traitverse/schema parseConfiguration.
    expect(parseConfiguration(JSON.stringify(OBSTACLE_COURSE_CONFIGURATION))).toEqual(OBSTACLE_COURSE_CONFIGURATION)
  })

  it('supports participant counts 2..10 and unlimited runs (tickLimit: null)', () => {
    for (const count of [2, 6, 10]) {
      const built = buildObstacleCourseConfiguration({ participantCount: count, tickLimit: null, seed: 99 })
      expect(built.ok).toBe(true)
      if (built.ok) {
        expect(built.value.characters).toHaveLength(count)
        expect(built.value.scenario.starts).toHaveLength(count)
        expect(built.value.scenario.tickLimit).toBeNull()
        expect(built.value.seed).toBe(99)
      }
    }

    const unlimitedRuleset = createObstacleCourseRulesetSpec({ tickLimit: null, mode: 'score' })
    const loadedRuleset = loadCourseRuleset(unlimitedRuleset, {
      knownObjectIds: new Set(OBSTACLE_COURSE_MAP.objects.map(o => o.id)),
      knownCharacterIds: new Set(OBSTACLE_COURSE_CONFIGURATION.characters.map(c => c.id)),
    })
    expect(loadedRuleset.ok).toBe(true)
  })

  it('reports meaningful reasons for invalid participant counts and mismatched starts', () => {
    const tooFew = buildObstacleCourseConfiguration({ participantCount: 1 })
    expect(tooFew.ok).toBe(false)
    if (!tooFew.ok) {
      expect(tooFew.errors[0]?.code).toBe('invalidParticipantCount')
      expect(tooFew.errors[0]?.message).toMatch(/below the minimum of 2/)
    }

    const tooMany = buildObstacleCourseConfiguration({ participantCount: 11 })
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) {
      expect(tooMany.errors[0]?.code).toBe('invalidParticipantCount')
      expect(tooMany.errors[0]?.message).toMatch(/exceeds the maximum of 10/)
    }

    const mismatch = {
      ...OBSTACLE_COURSE_CONFIGURATION,
      scenario: {
        ...OBSTACLE_COURSE_CONFIGURATION.scenario,
        starts: OBSTACLE_COURSE_CONFIGURATION.scenario.starts.slice(0, 5),
      },
    }
    const mismatchResult = loadConfiguration(mismatch)
    expect(mismatchResult.ok).toBe(false)
    if (!mismatchResult.ok) {
      const startErr = mismatchResult.errors.find(e => e.code === 'startMismatch')
      expect(startErr?.message).toMatch(/5 start\(s\) for 6 character\(s\)/)
    }
  })

  it('reports meaningful reasons with hints for unknown trait, action, object, checkpoint, and route references', () => {
    const brokenConfig = {
      ...OBSTACLE_COURSE_CONFIGURATION,
      characters: OBSTACLE_COURSE_CONFIGURATION.characters.map((c, idx) =>
        idx === 0 ? { ...c, traits: [{ traitId: 'stealth', intensity: 0.5 }] } : c,
      ),
      scenario: {
        ...OBSTACLE_COURSE_CONFIGURATION.scenario,
        objectives: [
          ...OBSTACLE_COURSE_CONFIGURATION.scenario.objectives,
          { id: 'bad_obj', name: 'Bad', completeWhen: { op: 'atObject', objectId: 'ghost_goal' } },
        ],
      },
    }
    const cfgRes = loadConfiguration(brokenConfig)
    expect(cfgRes.ok).toBe(false)
    if (!cfgRes.ok) {
      expect(cfgRes.errors.some(e => e.code === 'unknownReference' && e.message.includes('stealth') && (e.hint?.includes('discipline') ?? false))).toBe(true)
      expect(cfgRes.errors.some(e => e.code === 'unknownReference' && e.message.includes('ghost_goal') && (e.hint?.includes('goal_finish') ?? false))).toBe(true)
    }

    const brokenMap = {
      ...OBSTACLE_COURSE_MAP,
      routes: OBSTACLE_COURSE_MAP.routes.map((r, idx) =>
        idx === 0 ? { ...r, checkpointIds: ['missing_cp'] } : r,
      ),
    }
    const mapRes = loadObstacleMap(brokenMap)
    expect(mapRes.ok).toBe(false)
    if (!mapRes.ok) {
      expect(mapRes.errors.some(e => e.code === 'unknownReference' && e.message.includes('missing_cp'))).toBe(true)
    }
  })

  it('rejects embedded scripts, getters, and mismatched map/scenario bundles', () => {
    const withScript = { ...OBSTACLE_COURSE_MAP, script: 'alert(1)' }
    const scriptRes = loadObstacleMap(withScript)
    expect(scriptRes.ok).toBe(false)
    if (!scriptRes.ok) {
      expect(scriptRes.errors[0]?.code).toBe('scriptRejected')
    }

    const missingWallConfig = {
      ...OBSTACLE_COURSE_CONFIGURATION,
      scenario: {
        ...OBSTACLE_COURSE_CONFIGURATION.scenario,
        objects: OBSTACLE_COURSE_CONFIGURATION.scenario.objects.filter(o => o.id !== 'rest_staging'),
      },
    }
    const bundleRes = loadObstacleCourseBundle(OBSTACLE_COURSE_MAP, missingWallConfig, OBSTACLE_COURSE_RULESET)
    expect(bundleRes.ok).toBe(false)
    if (!bundleRes.ok) {
      expect(bundleRes.errors.some(e => e.code === 'unknownReference' && e.message.includes('rest_staging'))).toBe(true)
    }
  })
})
