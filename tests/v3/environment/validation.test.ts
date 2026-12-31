import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '../../../packages/schema/src/content'
import {
  instantiateObjectFromTemplate,
  parseActionTemplate,
  parseEnvironmentScenario,
  parseObjectTemplate,
  validateEnvironmentAction,
  validateEnvironmentScenario,
} from '../../../packages/schema/src/environment/index'
import { projectScenarioToV1Configuration } from '../../../packages/core/src/environment/index'
import {
  ALL_V3_ENVIRONMENT_SCENARIOS,
  BARRIER_ALTERNATE_SCENARIO,
  MULTI_SOLUTION_VAULT_SCENARIO,
  SHARED_ACTION_TEMPLATES,
  SHARED_OBJECT_TEMPLATES,
} from '../../../packages/content/src/scenarios/v3/index'

function cloneScenario(base = MULTI_SOLUTION_VAULT_SCENARIO): Record<string, unknown> {
  return JSON.parse(JSON.stringify(base)) as Record<string, unknown>
}

describe('environment schema validation and security', () => {
  it('validates all declarative V3 scenario fixtures and projects cleanly to V1 Configuration', () => {
    expect(ALL_V3_ENVIRONMENT_SCENARIOS.length).toBeGreaterThanOrEqual(6)
    for (const scenario of ALL_V3_ENVIRONMENT_SCENARIOS) {
      const checked = validateEnvironmentScenario(scenario)
      expect(checked.ok).toBe(true)
      expect(Object.isFrozen(scenario)).toBe(true)
      const v1 = projectScenarioToV1Configuration(scenario)
      expect(() => parseConfiguration(v1)).not.toThrow()
      expect(v1.scenario.id).toBe(scenario.id)
    }
    // Verify JSON round-trip parsing works on string imports.
    const fromText = parseEnvironmentScenario(JSON.stringify(BARRIER_ALTERNATE_SCENARIO))
    expect(fromText.id).toBe('barrier-breach-alternate')
  })

  it('instantiates reusable object and action templates safely', () => {
    const tpl = parseObjectTemplate(JSON.parse(JSON.stringify(SHARED_OBJECT_TEMPLATES[0])))
    const instance = instantiateObjectFromTemplate(tpl, {
      id: 'bench_east',
      position: { x: 20, y: 20 },
      dynamic: true,
      expiresAtTick: 200,
    })
    expect(instance.id).toBe('bench_east')
    expect(instance.dynamic).toBe(true)
    expect(instance.permanent).toBe(false)
    expect(Object.isFrozen(instance)).toBe(true)

    const actionTpl = parseActionTemplate(JSON.parse(JSON.stringify(SHARED_ACTION_TEMPLATES[0])))
    expect(actionTpl.id).toBe('tpl_walk')
  })

  it('rejects executable payloads, prototype pollution, getters, non-plain prototypes, and circular refs', () => {
    const withScriptKey = { ...cloneScenario(), script: 'globalThis.pwned = 1' }
    expect(validateEnvironmentScenario(withScriptKey).ok).toBe(false)

    const withProto = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>
    expect(validateEnvironmentScenario({ ...cloneScenario(), extra: withProto }).ok).toBe(false)

    const withConstructor = cloneScenario()
    withConstructor['constructor'] = { prototype: { bad: true } }
    expect(validateEnvironmentScenario(withConstructor).ok).toBe(false)

    const withFunction = cloneScenario()
    ;(withFunction['actions'] as Record<string, unknown>[])[0]!['run'] = () => 1
    expect(validateEnvironmentScenario(withFunction).ok).toBe(false)

    // Accessor getter must NEVER execute during validation.
    let getterRan = false
    const withGetter = cloneScenario()
    Object.defineProperty(withGetter, 'description', {
      enumerable: true,
      get() {
        getterRan = true
        return 'safe'
      },
    })
    expect(validateEnvironmentScenario(withGetter).ok).toBe(false)
    expect(getterRan).toBe(false)

    const withRegex = cloneScenario()
    withRegex['extra'] = /abc/
    expect(validateEnvironmentScenario(withRegex).ok).toBe(false)

    const circular = cloneScenario()
    circular['self'] = circular
    expect(validateEnvironmentScenario(circular).ok).toBe(false)

    for (const badText of [
      '<script>alert(1)</script>',
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'eval("1+1")',
      'new Function("return 1")',
      '() => { return 1 }',
      'globalThis.secret',
      'process.env.TOKEN',
    ]) {
      const s = cloneScenario()
      s['description'] = badText
      expect(validateEnvironmentScenario(s).ok).toBe(false)
    }

    const sparse = cloneScenario()
    const arr: unknown[] = []
    arr[2] = 'gap'
    sparse['tags'] = arr
    expect(validateEnvironmentScenario(sparse).ok).toBe(false)
  })

  it('rejects structural, reference, cycle, bounds, and invariant violations', () => {
    // Unknown action reference on object.
    const badRef = cloneScenario()
    ;((badRef['objects'] as Record<string, unknown>[])[0]!['actionIds'] as string[]).push('nonexistent_action')
    expect(validateEnvironmentScenario(badRef).ok).toBe(false)

    // Overlapping static solids.
    const overlap = cloneScenario()
    const objs = overlap['objects'] as Record<string, unknown>[]
    objs.push({
      id: 'bad_wall',
      name: 'Bad Wall',
      kind: 'wall',
      v1Kind: 'wall',
      position: { x: 40, y: 18 },
      width: 4,
      height: 4,
      active: true,
      solid: true,
      occludes: true,
      dynamic: false,
      permanent: true,
      actionIds: [],
      tags: [],
      mechanic: null,
      expiresAtTick: null,
    })
    expect(validateEnvironmentScenario(overlap).ok).toBe(false)

    // Circular puzzle DAG.
    const cyclePuzzle = cloneScenario()
    ;(cyclePuzzle['objects'] as Record<string, unknown>[]).push({
      id: 'cyc_puzzle',
      name: 'Cyclic Puzzle',
      kind: 'puzzle',
      v1Kind: 'puzzle',
      position: { x: 10, y: 40 },
      width: 2,
      height: 2,
      active: true,
      solid: false,
      occludes: false,
      dynamic: false,
      permanent: true,
      actionIds: [],
      tags: [],
      expiresAtTick: null,
      mechanic: {
        kind: 'puzzle',
        steps: [
          { id: 's1', label: 'S1', actionId: 'wait', requiredStepIds: ['s2'], requiredClueIds: [], requiredItems: [], requiredToolKind: null, resetOnWrongOrder: false, stepPenaltyEnergy: 0 },
          { id: 's2', label: 'S2', actionId: 'wait', requiredStepIds: ['s1'], requiredClueIds: [], requiredItems: [], requiredToolKind: null, resetOnWrongOrder: false, stepPenaltyEnergy: 0 },
        ],
        resetIdleTicks: null,
        completionEffects: [],
        expiresAtTick: null,
      },
    })
    expect(validateEnvironmentScenario(cyclePuzzle).ok).toBe(false)

    // Circular construction support graph.
    const cycleSupport = cloneScenario()
    const supObjs = cycleSupport['objects'] as Record<string, unknown>[]
    const makeSite = (id: string, dep: string, x: number) => ({
      id,
      name: id,
      kind: 'constructionSite',
      v1Kind: 'puzzle',
      position: { x, y: 40 },
      width: 2,
      height: 2,
      active: true,
      solid: false,
      occludes: false,
      dynamic: false,
      permanent: true,
      actionIds: [],
      tags: [],
      expiresAtTick: null,
      mechanic: {
        kind: 'constructionSite',
        siteType: 'scaffold',
        requiredSupportIds: [dep],
        stages: [{ id: 'st', label: 'Build', actionId: 'wait', requiredItems: [], requiredToolKind: null, energyCost: 0, durationTicks: 2, requiredSupportIds: [] }],
        resultObject: null,
        dismantleRefundItems: [],
        builtTtlTicks: null,
      },
    })
    supObjs.push(makeSite('site_a', 'site_b', 6), makeSite('site_b', 'site_a', 10))
    expect(validateEnvironmentScenario(cycleSupport).ok).toBe(false)

    // Invalid uncertainty probabilities summing > 1.
    const badProb = cloneScenario()
    ;((badProb['actions'] as Record<string, unknown>[])[0]!['uncertainty'] as Record<string, unknown>)['successProbability'] = 0.8
    ;((badProb['actions'] as Record<string, unknown>[])[0]!['uncertainty'] as Record<string, unknown>)['partialProbability'] = 0.5
    expect(validateEnvironmentScenario(badProb).ok).toBe(false)

    // Invalid periodic window (openTicks > periodTicks).
    const badWindow = cloneScenario()
    ;((badWindow['actions'] as Record<string, unknown>[])[0]!['expiry'] as Record<string, unknown>)['window'] = {
      periodTicks: 10,
      openTicks: 12,
      phaseOffsetTicks: 0,
    }
    expect(validateEnvironmentScenario(badWindow).ok).toBe(false)

    // Invalid action carrying executable code string.
    expect(validateEnvironmentAction({
      ...(cloneScenario()['actions'] as Record<string, unknown>[])[0],
      description: 'javascript:void(0)',
    }).ok).toBe(false)

    // Oversized JSON string rejected.
    expect(validateEnvironmentScenario(' '.repeat(300_000)).ok).toBe(false)

    // Initial dynamic count exceeding retentionLimits.maxDynamicObjects.
    const badRetention = cloneScenario(BARRIER_ALTERNATE_SCENARIO)
    ;(badRetention['retentionLimits'] as Record<string, unknown>)['maxDynamicObjects'] = 0
    expect(validateEnvironmentScenario(badRetention).ok).toBe(false)
  })
})
