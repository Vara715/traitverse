import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '@traitverse/content/catalog/index'
import type { DecisionRecord, Event, Snapshot } from '@traitverse/schema/index'
import { getQuickStartConfiguration, parseSeedInput } from '../app/courseCatalog'
import type { SimulationClientState } from '../simulation-client/index'
import { DEFAULT_MAX_CATCH_UP_TICKS } from '../worker/scheduler'
import {
  deriveEventFeed,
  derivePlaybackAvailability,
  deriveRunSummary,
  deriveSelectedAgent,
} from './deriveViewModel'

function makeState(overrides: Partial<SimulationClientState>): SimulationClientState {
  return {
    status: 'paused',
    runId: 'run:test-1',
    tick: 0,
    paused: true,
    speed: 1,
    snapshot: null,
    events: [],
    lastEventSequence: 0,
    eventHistoryTruncated: false,
    droppedEventCount: 0,
    rejections: [],
    errors: [],
    lag: {
      isLagging: false,
      backlogTicks: 0,
      droppedTicks: 0,
      totalDroppedTicks: 0,
      behindMs: 0,
      maxCatchUpTicks: DEFAULT_MAX_CATCH_UP_TICKS,
      expectedTick: 0,
      observedTick: 0,
      lastReportAtMs: null,
      lastMessage: null,
    },
    pendingRequests: 0,
    staleFramesDropped: 0,
    outOfOrderEventsDropped: 0,
    disposed: false,
    ...overrides,
  }
}

describe('Quick Start catalog and arena view derivations', () => {
  it('validates both six-template Quick Start rosters and seed parsing', () => {
    const course = getQuickStartConfiguration('course')
    expect(course.ok).toBe(true)
    if (course.ok) {
      expect(course.config.characters).toHaveLength(6)
      expect(course.config.scenario.width).toBe(120)
      expect(course.config.scenario.height).toBe(72)
    }

    const presets = getQuickStartConfiguration('presets', 42)
    expect(presets.ok).toBe(true)
    if (presets.ok) {
      expect(presets.config.characters).toHaveLength(6)
      expect(presets.config.seed).toBe(42)
    }

    expect(parseSeedInput('20261220')).toBe(20261220)
    expect(parseSeedInput('-1')).toBeNull()
    expect(parseSeedInput('abc')).toBeNull()
    expect(parseSeedInput('4294967296')).toBeNull()
  })

  it('derives competition ties and incomplete stopped runs strictly from core events', () => {
    const snapshot: Snapshot = {
      runId: 'run:test-1',
      tick: 120,
      status: 'ended',
      agents: OBSTACLE_COURSE_CONFIGURATION.characters.map((c, idx) => ({
        id: `agent:${c.id}`,
        position: { x: 10 + idx * 10, y: 11 + idx * 10 },
        radius: 1.8,
        energy: 0.75,
        result: idx < 2
          ? { status: 'finished', finishTick: 100 }
          : { status: 'dnf' },
        lastDecision: null,
      })),
      objects: [],
    }
    const events: Event[] = [
      { runId: 'run:test-1', tick: 100, sequence: 1, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' },
      { runId: 'run:test-1', tick: 100, sequence: 2, type: 'goalCrossed', agentId: 'agent:sol', objectiveId: 'finish' },
      { runId: 'run:test-1', tick: 120, sequence: 3, type: 'ended', reason: 'stopped' },
    ]
    const summary = deriveRunSummary(
      makeState({ status: 'ended', tick: 120, snapshot, events, lastEventSequence: 3 }),
      OBSTACLE_COURSE_CONFIGURATION,
    )

    expect(summary.ended).toBe(true)
    expect(summary.isIncomplete).toBe(true)
    expect(summary.endReason).toBe('stopped')
    expect(summary.finishedCount).toBe(2)
    expect(summary.dnfCount).toBe(4)
    expect(summary.tiedCount).toBe(2)
    expect(summary.rows[0]?.rank).toBe(1)
    expect(summary.rows[0]?.tied).toBe(true)
    expect(summary.rows[1]?.rank).toBe(1)
    expect(summary.rows[2]?.rank).toBeNull()
    expect(summary.rows[2]?.incompleteReason).toBe('Stopped early')
  })

  it('requires confirmation only for active progress and exposes unavailable snapshot fields honestly', () => {
    const initial = derivePlaybackAvailability(makeState({ tick: 0, paused: true, events: [] }))
    expect(initial.hasActiveProgress).toBe(false)
    expect(initial.canStep).toBe(true)

    const running = derivePlaybackAvailability(makeState({ status: 'running', tick: 12, paused: false }))
    expect(running.hasActiveProgress).toBe(true)
    expect(running.canStep).toBe(false)
    expect(running.stepDisabledReason).toBe('Pause before stepping')

    const ended = derivePlaybackAvailability(makeState({ status: 'ended', tick: 20, paused: true }))
    expect(ended.hasActiveProgress).toBe(false)
    expect(ended.canReset).toBe(true)

    const snapshot: Snapshot = {
      runId: 'run:test-1',
      tick: 5,
      status: 'running',
      agents: OBSTACLE_COURSE_CONFIGURATION.characters.map((c) => ({
        id: `agent:${c.id}`,
        position: { x: 10, y: 11 },
        radius: 1.8,
        energy: 0.9,
        result: { status: 'active' },
        lastDecision: null,
      })),
      objects: [],
    }
    const selected = deriveSelectedAgent(
      makeState({ status: 'running', tick: 5, snapshot }),
      OBSTACLE_COURSE_CONFIGURATION,
      'agent:ada',
    )
    expect(selected?.name).toBe('Ada')
    expect(selected?.unavailableRuntimeFields.length).toBeGreaterThanOrEqual(4)

    const feed = deriveEventFeed(
      makeState({
        events: [
          { runId: 'run:test-1', tick: 5, sequence: 1, type: 'commandApplied', commandSequence: 1 },
        ],
      }),
      OBSTACLE_COURSE_CONFIGURATION,
      { showLifecycle: true, showDecisions: false, showErrors: true },
    )
    expect(feed).toHaveLength(1)
    expect(feed[0]?.kind).toBe('commandApplied')
  })

  it('derives goals, actions, memory, relationships, traits, dimensions and capabilities for the inspector', () => {
    const config = OBSTACLE_COURSE_CONFIGURATION
    const ada = config.characters[0]!
    const sol = config.characters[1]!
    const objectiveId = config.scenario.objectives[0]!.id
    const selectedAction = config.actions[0]!
    const otherAction = config.actions[1] ?? selectedAction
    const objectiveObjectId = (() => {
      const objective = config.scenario.objectives.find((item) => item.id === objectiveId)!
      const completeWhen = objective.completeWhen
      return completeWhen.op === 'atObject' ? completeWhen.objectId : 'resource_north'
    })()

    const adaDecision: DecisionRecord = {
      tick: 5,
      agentId: `agent:${ada.id}`,
      observations: [
        {
          subject: `object:${objectiveObjectId}`,
          position: { x: 70, y: 9 },
          tick: 4,
          confidence: 1,
          source: { type: 'sight' },
        },
        {
          subject: `object:${objectiveObjectId}`,
          position: { x: 71, y: 9 },
          tick: 5,
          confidence: 0.8,
          source: { type: 'report', from: `agent:${sol.id}` },
        },
        {
          subject: `agent:${sol.id}`,
          position: { x: 12, y: 10 },
          tick: 5,
          confidence: 0.9,
          source: { type: 'sight' },
        },
      ],
      selected: selectedAction.id,
      alternatives: [
        {
          feasible: true,
          actionId: selectedAction.id,
          utility: 0.5,
          factors: {
            progress: 0.2,
            personality: 0.1,
            learned: 0,
            social: 0,
            information: 0,
            cost: -0.1,
            uncertainty: 0,
            repeatedFailure: 0,
            noise: 0,
          },
        },
        { feasible: false, actionId: otherAction.id, reason: 'precondition' },
      ],
    }
    const solDecision: DecisionRecord = {
      tick: 5,
      agentId: `agent:${sol.id}`,
      observations: [
        {
          subject: `object:${objectiveObjectId}`,
          position: { x: 70, y: 9 },
          tick: 5,
          confidence: 0.7,
          source: { type: 'report', from: `agent:${ada.id}` },
        },
      ],
      selected: null,
      alternatives: [],
    }
    const snapshot: Snapshot = {
      runId: 'run:test-1',
      tick: 5,
      status: 'running',
      agents: config.characters.map((character) => ({
        id: `agent:${character.id}`,
        position: { x: 10, y: 11 },
        radius: 1.8,
        energy: 0.9,
        result: { status: 'active' },
        lastDecision: character.id === ada.id ? adaDecision : character.id === sol.id ? solDecision : null,
      })),
      objects: [],
    }
    const events: Event[] = [
      {
        runId: 'run:test-1',
        tick: 4,
        sequence: 1,
        type: 'goalCrossed',
        agentId: `agent:${ada.id}`,
        objectiveId,
      },
      { runId: 'run:test-1', tick: 5, sequence: 2, type: 'decision', decision: adaDecision },
      { runId: 'run:test-1', tick: 5, sequence: 3, type: 'decision', decision: solDecision },
    ]
    const selected = deriveSelectedAgent(
      makeState({ status: 'running', tick: 5, snapshot, events, lastEventSequence: 3 }),
      config,
      `agent:${ada.id}`,
    )
    expect(selected).not.toBeNull()
    if (!selected) return

    expect(selected.configuredTraits).toHaveLength(ada.traits.length)
    expect(selected.effectiveDimensions).toHaveLength(12)
    expect(selected.capabilities.rows).toHaveLength(8)
    expect(selected.capabilities.source).toBe('default')
    expect(selected.goals).toHaveLength(config.scenario.objectives.length)
    expect(selected.goals.find((goal) => goal.id === objectiveId)).toMatchObject({
      completed: true,
      tick: 4,
    })

    expect(selected.actions).toHaveLength(config.actions.length)
    expect(selected.actions.find((action) => action.id === selectedAction.id)).toMatchObject({
      status: 'selected',
      utility: 0.5,
    })
    expect(selected.actions.find((action) => action.id === otherAction.id)).toMatchObject({
      status: 'infeasible',
      reason: 'precondition',
    })

    const memory = selected.memory.find((entry) => entry.subject === `object:${objectiveObjectId}`)
    expect(memory).toMatchObject({
      sightings: 1,
      reports: 1,
      observationCount: 2,
      sourceType: 'report',
    })
    expect(memory?.label).toContain(objectiveObjectId)

    const relationship = selected.relationships.find((item) => item.agentId === `agent:${sol.id}`)
    expect(relationship).toMatchObject({
      name: sol.name,
      reportsReceived: 1,
      reportsSent: 1,
      sightings: 1,
    })
    expect(relationship?.subjects).toContain(objectiveObjectId)
    expect(selected.memoryDecisionCount).toBe(1)
  })
})
