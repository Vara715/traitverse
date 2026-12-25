import { describe, expect, it } from 'vitest'
import type { Configuration } from '../catalog/types'
import {
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  OBSTACLE_COURSE_RULESET,
  DEFAULT_ACTIONS,
  DEFAULT_TRAITS,
  DEFAULT_CHARACTERS,
} from '../catalog/obstacleCourse'
import { validateConfigurationData, isPlayable } from './scenario'
import { validateMapDefinitionData } from './map'
import { analyzePrerequisites } from './prerequisites'
import { buildFreeGrid } from './grid'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

describe('shared scenario validation', () => {
  it('accepts the curated catalog bundle', () => {
    const scenario = validateConfigurationData(OBSTACLE_COURSE_CONFIGURATION, {
      ruleset: OBSTACLE_COURSE_RULESET,
    })
    expect(scenario.ok).toBe(true)
    expect(isPlayable(scenario)).toBe(true)
    const map = validateMapDefinitionData(OBSTACLE_COURSE_MAP)
    expect(map.ok).toBe(true)
  })

  it('reports unreachable required goals with clear diagnostics', () => {
    const config = clone(OBSTACLE_COURSE_CONFIGURATION)
    const sealed: Configuration['scenario']['objects'][number] = {
      id: 'wall_blockade',
      kind: 'wall',
      position: { x: 112, y: 2 },
      width: 6,
      height: 68,
      active: true,
      actionIds: [],
    }
    const candidate = {
      ...config,
      scenario: {
        ...config.scenario,
        objects: [...config.scenario.objects, sealed],
      },
    }
    const result = validateConfigurationData(candidate, { ruleset: OBSTACLE_COURSE_RULESET })
    expect(result.ok).toBe(false)
    expect(result.errors.some(issue => issue.code === 'unreachableRequiredGoal' || issue.code === 'unreachableGoal')).toBe(true)
  })

  it('reports contradictory action prerequisites', () => {
    const config = clone(OBSTACLE_COURSE_CONFIGURATION)
    const broken = {
      ...config,
      actions: config.actions.map(action => action.id === 'toggle_north_gate'
        ? {
            ...action,
            precondition: {
              op: 'all' as const,
              children: [
                { op: 'objectActive' as const, objectId: 'switch_north', value: false },
                { op: 'objectActive' as const, objectId: 'switch_north', value: true },
              ],
            },
          }
        : action),
    }
    const result = validateConfigurationData(broken, { ruleset: OBSTACLE_COURSE_RULESET })
    expect(result.ok).toBe(false)
    expect(result.errors.some(issue => issue.code === 'invalidPrerequisite')).toBe(true)
  })

  it('reports insufficient team members for quorum team objectives', () => {
    const ruleset = clone(OBSTACLE_COURSE_RULESET)
    const broken = {
      ...ruleset,
      objectives: ruleset.objectives.map(objective => objective.id === 'finish'
        ? {
            ...objective,
            mode: 'teamObjective' as const,
            teamRule: { aggregation: 'quorum' as const, quorumCount: 4, requireActiveOnly: false },
          }
        : objective),
    }
    const config = clone(OBSTACLE_COURSE_CONFIGURATION)
    const result = validateConfigurationData(config, { ruleset: broken, minTeamSize: 2 })
    expect(result.ok).toBe(false)
    expect(result.errors.some(issue => issue.code === 'insufficientTeamMembers')).toBe(true)
  })

  it('reports a player count outside the map range', () => {
    const config = clone(OBSTACLE_COURSE_CONFIGURATION)
    const result = validateConfigurationData(config, { ruleset: OBSTACLE_COURSE_RULESET, minParticipants: 8 })
    expect(result.ok).toBe(false)
    expect(result.errors.some(issue => issue.code === 'invalidParticipantCount')).toBe(true)
  })

  it('detects starts placed inside solid walls', () => {
    const config = clone(OBSTACLE_COURSE_CONFIGURATION)
    const starts = config.scenario.starts as { templateId: string; position: { x: number; y: number } }[]
    starts[0]!.position = { x: 1, y: 11 }
    const result = validateConfigurationData(config, { ruleset: OBSTACLE_COURSE_RULESET })
    expect(result.ok).toBe(false)
    expect(result.errors.some(issue => issue.code === 'startClearance')).toBe(true)
  })

  it('validates editor-style drafts and explains blockers', () => {
    const draft = {
      kind: 'editor-draft',
      id: 'obstacle-course',
      name: 'Draft',
      width: 40,
      height: 40,
      tickLimit: 600,
      characters: DEFAULT_CHARACTERS.slice(0, 2),
      traits: DEFAULT_TRAITS,
      actions: DEFAULT_ACTIONS.filter(action => action.id === 'walk'),
      starts: [
        { templateId: 'ada', position: { x: 8, y: 10 } },
        { templateId: 'sol', position: { x: 8, y: 20 } },
      ],
      objects: [
        { id: 'wall_n', kind: 'wall', position: { x: 0, y: 0 }, width: 40, height: 2, active: true, actionIds: [] },
        { id: 'goal_1', kind: 'goal', position: { x: 34, y: 8 }, width: 4, height: 24, active: true, actionIds: ['walk'] },
      ],
      objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'goal_1' } }],
    }
    const valid = validateConfigurationData(draft)
    expect(valid.ok).toBe(true)
    const blocked = validateConfigurationData({
      ...draft,
      objects: draft.objects.filter(object => object.kind !== 'goal'),
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.errors.some(issue => issue.code === 'missingGoal')).toBe(true)
    expect(blocked.blockers.length).toBeGreaterThan(0)
  })
})

describe('prerequisite analysis', () => {
  it('unlocks gated paths in sequence and exposes unreachable switches', () => {
    const objects = [
      { id: 'wall_top', kind: 'wall', position: { x: 0, y: 0 }, width: 40, height: 2, active: true },
      { id: 'wall_bottom', kind: 'wall', position: { x: 0, y: 38 }, width: 40, height: 2, active: true },
      { id: 'gate', kind: 'gate', position: { x: 20, y: 2 }, width: 2, height: 36, active: true },
      { id: 'switch', kind: 'switch', position: { x: 10, y: 20 }, width: 2, height: 2, active: false },
      { id: 'goal', kind: 'goal', position: { x: 34, y: 10 }, width: 3, height: 20, active: true },
    ]
    const actions = [
      {
        id: 'open',
        index: 0,
        handler: 'interact',
        precondition: { op: 'atObject', objectId: 'switch' },
        effects: [{ op: 'setObjectActive', objectId: 'gate', value: false }],
      },
    ]
    const result = analyzePrerequisites(
      objects, actions, [{ x: 6, y: 20 }], 40, 40, 1,
      blockers => buildFreeGrid(40, 40, 1, blockers),
    )
    expect(result.appliedActions.has('open')).toBe(true)
    expect(result.active.get('gate')).toBe(false)
    expect(result.unsatisfiedActions).toHaveLength(0)

    const blockedActions = [
      {
        id: 'open',
        index: 0,
        handler: 'interact',
        precondition: { op: 'all', children: [{ op: 'atObject', objectId: 'goal' }, { op: 'objectActive', objectId: 'gate', value: false }] },
        effects: [{ op: 'setObjectActive', objectId: 'gate', value: false }],
      },
    ]
    const blocked = analyzePrerequisites(
      objects, blockedActions, [{ x: 6, y: 20 }], 40, 40, 1,
      blockers => buildFreeGrid(40, 40, 1, blockers),
    )
    expect(blocked.appliedActions.has('open')).toBe(false)
    expect(blocked.lockedGateIds).toContain('gate')
    expect(blocked.unsatisfiedActions).toHaveLength(1)
  })
})
