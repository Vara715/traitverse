import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '../../../packages/content/src/catalog/index'
import {
  DEFAULT_GENERATION_HEIGHT,
  DEFAULT_GENERATION_WIDTH,
  GENERATION_TEMPLATE_IDS,
  generateSeededCourse,
} from '../../../packages/content/src/generation/index'
import { parseConfiguration } from '../../../packages/schema/src/index'
import type { DecisionRecord, Event, Snapshot } from '../../../packages/schema/src/index'
import { SnapshotInterpolator } from '../../../packages/renderer/src/interpolation'
import { createRequire } from 'node:module'

const requireWeb = createRequire(new URL('../../../apps/web/package.json', import.meta.url))
const { createElement } = requireWeb('react') as {
  createElement: (type: unknown, props?: Record<string, unknown>) => unknown
}
const { renderToString } = requireWeb('react-dom/server') as {
  renderToString: (element: unknown) => string
}
import { CreateView } from '../../../apps/web/src/app/CreateView'
import { EditorView } from '../../../apps/web/src/app/EditorView'
import {
  buildConfigIndexes,
  computePlaybackAvailability,
  deriveEventFeed,
  deriveEventFeedFromLists,
  derivePlaybackAvailability,
  deriveRunSummary,
  deriveRunSummaryFromParts,
  deriveSelectedAgent,
  deriveSelectedAgentFromParts,
} from '../../../apps/web/src/arena/deriveViewModel'
import {
  createBlankEditorDraft,
  createDefaultEditorDraft,
  createEditorStore,
} from '../../../apps/web/src/editor/index'
import type { SimulationClientState } from '../../../apps/web/src/simulation-client/index'
import { DEFAULT_MAX_CATCH_UP_TICKS } from '../../../apps/web/src/worker/scheduler'

function makeState(overrides: Partial<SimulationClientState>): SimulationClientState {
  return {
    status: 'running',
    runId: 'run:stability-1',
    tick: 0,
    paused: false,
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

function makeSnapshot(runId: `run:${string}`, tick: number, status: Snapshot['status'] = 'running'): Snapshot {
  return {
    runId,
    tick,
    status,
    agents: OBSTACLE_COURSE_CONFIGURATION.characters.map((character, idx) => ({
      id: `agent:${character.id}`,
      position: { x: 10 + tick * 0.2, y: 10 + idx * 6 },
      radius: 1.8,
      energy: 0.9,
      result: { status: 'active' },
      lastDecision: null,
    })),
    objects: OBSTACLE_COURSE_CONFIGURATION.scenario.objects.map((object) => ({
      id: `object:${object.id}`,
      kind: object.kind,
      position: { x: object.position.x, y: object.position.y },
      width: object.width,
      height: object.height,
      active: object.active,
    })),
  }
}

describe('web-stability view-model parity and caching', () => {
  it('matches split helpers to full-state derivations and indexes objects in O(1)', () => {
    const config = OBSTACLE_COURSE_CONFIGURATION
    const ada = config.characters[0]!
    const sol = config.characters[1]!
    const firstObj = config.scenario.objects[0]!
    const decision: DecisionRecord = {
      tick: 6,
      agentId: `agent:${ada.id}`,
      observations: [
        {
          subject: `object:${firstObj.id}`,
          position: { x: firstObj.position.x, y: firstObj.position.y },
          tick: 6,
          confidence: 1,
          source: { type: 'sight' },
        },
        {
          subject: `agent:${sol.id}`,
          position: { x: 12, y: 16 },
          tick: 6,
          confidence: 0.85,
          source: { type: 'report', from: `agent:${sol.id}` },
        },
      ],
      selected: config.actions[0]!.id,
      alternatives: [],
    }
    const events: readonly Event[] = Object.freeze([
      { runId: 'run:stability-1', tick: 6, sequence: 1, type: 'decision', decision },
      { runId: 'run:stability-1', tick: 7, sequence: 2, type: 'commandApplied', commandSequence: 1 },
    ])
    const snapshot = makeSnapshot('run:stability-1', 7)
    const state = makeState({ tick: 7, snapshot, events, lastEventSequence: 2 })

    const indexes = buildConfigIndexes(config)
    expect(indexes.objectsById.get(firstObj.id)?.id).toBe(firstObj.id)
    expect(buildConfigIndexes(config)).toBe(indexes)

    expect(deriveRunSummaryFromParts(state.runId, state.tick, state.snapshot, state.events, config))
      .toEqual(deriveRunSummary(state, config))
    expect(computePlaybackAvailability({
      runId: state.runId,
      disposed: state.disposed,
      status: state.status,
      snapshotStatus: state.snapshot?.status ?? null,
      paused: state.paused,
      hasProgressTick: state.tick > 0,
      hasProgressEvents: state.events.length > 0,
    })).toEqual(derivePlaybackAvailability(state))

    const filters = { showLifecycle: true, showDecisions: true, showErrors: true }
    expect(deriveEventFeedFromLists(state.events, state.rejections, state.errors, config, filters))
      .toEqual(deriveEventFeed(state, config, filters))

    const selected = deriveSelectedAgent(state, config, `agent:${ada.id}`)
    expect(deriveSelectedAgentFromParts(state.runId, state.tick, state.snapshot, state.events, config, `agent:${ada.id}`))
      .toEqual(selected)
    expect(selected?.memory.some((entry) => entry.subject === `object:${firstObj.id}`)).toBe(true)
    expect(selected?.relationships.find((row) => row.agentId === `agent:${sol.id}`)?.reportsReceived).toBe(1)
  })
})

describe('web-stability procedural generation and SSR controls', () => {
  it('reproduces fingerprints, rejects invalid options, falls back on tiny bounds, and server-renders CreateView', () => {
    for (const template of GENERATION_TEMPLATE_IDS) {
      const a = generateSeededCourse({
        seed: 42,
        template,
        participantCount: 6,
        width: DEFAULT_GENERATION_WIDTH,
        height: DEFAULT_GENERATION_HEIGHT,
      })
      const b = generateSeededCourse({
        seed: 42,
        template,
        participantCount: 6,
        width: DEFAULT_GENERATION_WIDTH,
        height: DEFAULT_GENERATION_HEIGHT,
      })
      expect(a.ok).toBe(true)
      expect(b.ok).toBe(true)
      if (!a.ok || !b.ok) continue
      expect(a.fingerprint).toBe(b.fingerprint)
      const parsed = parseConfiguration({
        ...a.configuration,
        runtime: {
          version: 1,
          ruleset: a.ruleset,
          procedural: { template, fingerprint: a.fingerprint, usedFallback: a.usedFallback },
        },
      })
      expect(parsed.runtime?.procedural?.fingerprint).toBe(a.fingerprint)
    }

    const fallback = generateSeededCourse({ seed: 7, template: 'lanes', participantCount: 6, width: 12, height: 12 })
    expect(fallback.ok).toBe(true)
    if (fallback.ok) {
      expect(fallback.usedFallback).toBe(true)
      expect(fallback.fallbackReason).toBeTruthy()
    }

    expect(generateSeededCourse({ seed: -1 }).ok).toBe(false)
    expect(generateSeededCourse({ seed: 42, participantCount: 1 }).ok).toBe(false)
    expect(generateSeededCourse({ seed: 42, width: 0, height: 56 }).ok).toBe(false)
    expect(generateSeededCourse({ seed: 42, width: 96, height: 20_000 }).ok).toBe(false)

    const html = renderToString(createElement(CreateView, {
      launch: () => {},
      edit: () => {},
      gallery: () => {},
    }))
    expect(html).toContain('Procedural generator')
    expect(html).toContain('Next seed')
    expect(html).toContain('name="template"')
    expect(html).toContain('name="seed"')
    expect(html).toContain('name="count"')
    expect(html).toContain('name="width"')
    expect(html).toContain('name="height"')
  })
})

describe('web-stability editor caching and repeated lifecycle bounds', () => {
  it('caches editor validation for unchanged drafts, invalidates on edit, and server-renders EditorView', () => {
    const store = createEditorStore(createDefaultEditorDraft())
    const first = store.getValidation()
    expect(store.getValidation()).toBe(first)
    store.dispatch({ type: 'set-grid-size', gridSize: 2 })
    expect(store.getValidation()).toBe(first)
    store.dispatch({ type: 'update-settings', patch: { name: 'Updated Track' } })
    expect(store.getValidation()).not.toBe(first)

    const blankStore = createEditorStore(createBlankEditorDraft())
    expect(blankStore.getValidation().ok).toBe(false)

    const html = renderToString(createElement(EditorView, {
      onLaunchConfig: () => {},
    }))
    expect(html).toContain('Load curated map:')
    expect(html).toContain('Course editor')
  })

  it('bounds interpolator trails and resets cleanly across repeated run and teardown cycles', () => {
    const interpolator = new SnapshotInterpolator(12)
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const runId = `run:cycle-${cycle}` as const
      for (let tick = 0; tick < 60; tick += 1) {
        interpolator.push(makeSnapshot(runId, tick), { paused: false, speed: 1, nowMs: tick * 33 })
        interpolator.sample(tick * 33 + 16)
      }
      for (const character of OBSTACLE_COURSE_CONFIGURATION.characters) {
        expect(interpolator.getTrail(`agent:${character.id}`).length).toBeLessThanOrEqual(12)
      }
      interpolator.clear()
      expect(interpolator.getLatestSnapshot()).toBeNull()
      for (const character of OBSTACLE_COURSE_CONFIGURATION.characters) {
        expect(interpolator.getTrail(`agent:${character.id}`)).toHaveLength(0)
      }
    }
  })
})
