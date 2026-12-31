import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '../../../packages/content/src/catalog/index'
import { defaultCameraBounds } from '../../../packages/renderer/src/camera'
import { DEFAULT_WORLD_PADDING_PX, DEFAULT_WORLD_SCALE } from '../../../packages/renderer/src/types'
import type { DialogueBubble } from '../../../packages/renderer/src/types'
import type { DecisionRecord, Event, Snapshot } from '../../../packages/schema/src/index'
import type { SimulationTelemetry } from '../../../packages/core/src/simulation/subsystems'
import {
  DEFAULT_AUDIO_PREFERENCES,
  createAudioCueCursor,
  createAudioEngine,
  decodeAudioPreferences,
  deriveAudioCues,
  encodeAudioPreferences,
} from '../../../apps/web/src/audio/index'
import {
  deriveConflicts,
  deriveDecisionBreakdown,
  deriveDirectionalRelationships,
  deriveLearningOverview,
  derivePlannedTargetVectors,
} from '../../../apps/web/src/arena/analysisModel'
import { AnalysisPanel } from '../../../apps/web/src/arena/AnalysisPanel'
import type { AnalysisPanelProps } from '../../../apps/web/src/arena/AnalysisPanel'
import {
  BROADCAST_DWELL_MS,
  computeDirectorCameraTarget,
  createCameraDirectorState,
} from '../../../apps/web/src/arena/cameraDirector'
import {
  createPathHistory,
  recordSnapshotPaths,
} from '../../../apps/web/src/arena/pathHistory'
import {
  createNotificationTracker,
  deriveAgentExpressiveStates,
  deriveRunProgress,
  deriveWorldObjectSummary,
  extractNewNotifications,
  mergeNotifications,
  placeSpeechBubble,
  selectDisplayBubbles,
} from '../../../apps/web/src/arena/spectatorModel'

function makeSnapshot(tick: number): Snapshot {
  const config = OBSTACLE_COURSE_CONFIGURATION
  const ada = config.characters[0]!
  const sol = config.characters[1]!
  const goalObj = config.scenario.objects.find((o) => o.kind === 'goal') ?? config.scenario.objects[0]!
  const decision: DecisionRecord = {
    tick,
    agentId: `agent:${ada.id}`,
    observations: [
      {
        subject: `object:${goalObj.id}`,
        position: { x: goalObj.position.x, y: goalObj.position.y },
        tick,
        confidence: 1,
        source: { type: 'sight' },
      },
      {
        subject: `object:${goalObj.id}`,
        position: { x: goalObj.position.x + 12, y: goalObj.position.y },
        tick,
        confidence: 0.7,
        source: { type: 'report', from: `agent:${sol.id}` },
      },
    ],
    selected: config.actions[0]!.id,
    alternatives: [
      {
        feasible: true,
        actionId: config.actions[0]!.id,
        utility: 0.62,
        factors: {
          progress: 0.4,
          personality: 0.2,
          learned: 0.05,
          social: 0,
          information: 0.1,
          cost: -0.13,
          uncertainty: 0,
          repeatedFailure: 0,
          noise: 0,
        },
      },
      {
        feasible: true,
        actionId: config.actions[1]?.id ?? config.actions[0]!.id,
        utility: 0.54,
        factors: {
          progress: 0.35,
          personality: 0.15,
          learned: 0,
          social: 0.1,
          information: 0.05,
          cost: -0.11,
          uncertainty: 0,
          repeatedFailure: 0,
          noise: 0,
        },
      },
    ],
  }
  return {
    runId: 'run:spectator-test',
    tick,
    status: 'running',
    agents: config.characters.map((c, idx) => ({
      id: `agent:${c.id}`,
      position: { x: 10 + idx * 12, y: 12 + idx * 6 },
      radius: 1.8,
      energy: idx === 1 ? 0.18 : 0.85,
      result: idx === 2 ? { status: 'finished', finishTick: Math.max(1, tick - 5) } : { status: 'active' },
      lastDecision: idx === 0 ? decision : null,
    })),
    objects: config.scenario.objects.map((o) => ({
      id: `object:${o.id}`,
      kind: o.kind,
      position: { x: o.position.x, y: o.position.y },
      width: o.width,
      height: o.height,
      active: o.active,
    })),
  }
}

function makeTelemetry(tick: number): SimulationTelemetry {
  const config = OBSTACLE_COURSE_CONFIGURATION
  const adaId = `agent:${config.characters[0]!.id}` as const
  const solId = `agent:${config.characters[1]!.id}` as const
  const goalObj = config.scenario.objects.find((o) => o.kind === 'goal') ?? config.scenario.objects[0]!
  return {
    runId: 'run:spectator-test',
    tick,
    activeBubbles: [
      {
        type: 'dialogue',
        id: 'dlg:1',
        runId: 'run:spectator-test',
        tick,
        sequence: 1,
        speakerId: adaId,
        recipientId: solId,
        position: { x: 10, y: 12 },
        speechKind: 'proposal',
        tone: 'cooperative',
        text: 'Let us coordinate on the switch!',
        displayDurationTicks: 50,
        expiresAtTick: tick + 50,
        provenance: {
          messageId: 'msg:1',
          proposalId: 'prop:1',
          commitmentId: null,
          originAgentId: adaId,
          hops: 0,
          subjectId: `object:${goalObj.id}`,
          sourceActionId: null,
          reason: null,
        },
      },
      {
        type: 'dialogue',
        id: 'dlg:2',
        runId: 'run:spectator-test',
        tick,
        sequence: 2,
        speakerId: solId,
        recipientId: adaId,
        position: { x: 22, y: 18 },
        speechKind: 'refuse',
        tone: 'urgent',
        text: 'Cannot reach switch yet.',
        displayDurationTicks: 50,
        expiresAtTick: tick + 50,
        provenance: {
          messageId: 'msg:2',
          proposalId: 'prop:1',
          commitmentId: null,
          originAgentId: solId,
          hops: 0,
          subjectId: null,
          sourceActionId: null,
          reason: 'lowEnergy',
        },
      },
    ],
    dialogueHistory: [],
    socialSummary: {
      cooperationAllowed: true,
      messagesSent: 2,
      messagesDelivered: 1,
      messagesRejected: 1,
      activeAlliances: [],
      activeCommitments: [],
      relationships: [
        {
          from: adaId,
          to: solId,
          trust: 0.42,
          familiarity: 0.5,
          respect: 0.35,
          rivalry: 0.12,
          cooperationPropensity: 0.6,
          lastUpdateTick: tick,
          lastDecayTick: tick,
          interactionCount: 3,
          positiveCount: 2,
          negativeCount: 1,
          keptCommitments: 1,
          brokenCommitments: 0,
          history: [],
        },
        {
          from: solId,
          to: adaId,
          trust: -0.2,
          familiarity: 0.4,
          respect: 0.1,
          rivalry: 0.62,
          cooperationPropensity: 0.25,
          lastUpdateTick: tick,
          lastDecayTick: tick,
          interactionCount: 3,
          positiveCount: 0,
          negativeCount: 3,
          keptCommitments: 0,
          brokenCommitments: 1,
          history: [],
        },
      ],
      clueProvenanceCount: 1,
    },
    planningByAgent: {
      [adaId]: {
        goalId: config.scenario.objectives[0]!.id,
        steps: [{ actionId: config.actions[0]!.id, targetId: goalObj.id }],
        selected: config.actions[0]!.id,
        status: 'found',
        nodes: 12,
      },
    },
    learningByAgent: {},
    capabilities: {
      hasSocialActions: true,
      hasCoopSwitch: false,
      hasTimedPassage: false,
      hasPuzzleChain: false,
      planningEnabled: true,
      socialEnabled: true,
    },
  }
}

describe('spectator model and knowledge privacy', () => {
  it('places nearby speakers inside the stage without overlapping or pinning offscreen speech', () => {
    const viewport = { width: 320, height: 430, inset: 48 }
    const speaker = { x: 5, y: 64, radius: 10 }
    const first = placeSpeechBubble(speaker, viewport, [])!
    const second = placeSpeechBubble(speaker, viewport, [first])!
    const third = placeSpeechBubble(speaker, viewport, [first, second])!
    expect(first.left).toBeGreaterThanOrEqual(0)
    expect(first.top).toBeGreaterThan(speaker.y)
    expect(second.top).toBeGreaterThanOrEqual(first.top + first.height)
    expect(third.top).toBeGreaterThanOrEqual(second.top + second.height)
    expect(third.top + third.height).toBeLessThanOrEqual(viewport.height - viewport.inset)
    expect(placeSpeechBubble({ ...speaker, x: -50 }, viewport, [])).toBeNull()
    expect(placeSpeechBubble(speaker, { ...viewport, height: 100 }, [])).toBeNull()
  })

  it('derives expressive states, progress, object summary, bubbles, and notifications without leaking unobserved agents', () => {
    const config = OBSTACLE_COURSE_CONFIGURATION
    const adaId = `agent:${config.characters[0]!.id}` as const
    const solId = `agent:${config.characters[1]!.id}` as const
    const snapshot = makeSnapshot(30)
    const telemetry = makeTelemetry(30)
    const actionNames = new Map(config.actions.map((a) => [a.id, a.name]))
    const events: Event[] = [
      { runId: 'run:spectator-test', tick: 25, sequence: 1, type: 'goalCrossed', agentId: adaId, objectiveId: config.scenario.objectives[0]!.id },
    ]

    const states = deriveAgentExpressiveStates({
      snapshot,
      config,
      actionNames,
      telemetry,
      events,
      viewMode: 'spectator',
      selectedAgentId: adaId,
    })
    expect(states).toHaveLength(config.characters.length)
    expect(states.find((s) => s.agentId === solId)?.isLowEnergy).toBe(true)
    expect(states[2]?.mood).toBe('victory')

    const knowledgeStates = deriveAgentExpressiveStates({
      snapshot,
      config,
      actionNames,
      telemetry,
      events,
      viewMode: 'knowledge',
      selectedAgentId: adaId,
    })
    expect(knowledgeStates.map((s) => s.agentId)).toEqual([adaId])

    const allObjects = deriveWorldObjectSummary(snapshot, config, 'spectator', adaId)
    const knowledgeObjects = deriveWorldObjectSummary(snapshot, config, 'knowledge', adaId)
    expect(allObjects.length).toBeGreaterThanOrEqual(knowledgeObjects.length)
    expect(knowledgeObjects.reduce((sum, r) => sum + r.total, 0)).toBe(1)

    const progress = deriveRunProgress({
      tick: 30,
      tickLimit: 1800,
      finishedCount: 1,
      dnfCount: 1,
      activeCount: config.characters.length - 2,
      totalAgents: config.characters.length,
      events,
      config,
    })
    expect(progress.objectivesCrossed).toBe(1)
    expect(progress.completionRatio).toBeCloseTo(1 / config.characters.length)
    expect(progress.timeProgressRatio).toBeCloseTo(30 / 1800)

    const bubbles: DialogueBubble[] = telemetry.activeBubbles.map((b) => ({
      id: b.id,
      speakerId: b.speakerId,
      recipientId: b.recipientId,
      text: b.text,
      speechKind: b.speechKind,
      tone: b.tone,
      tick: b.tick,
      expiresAtTick: b.expiresAtTick,
    }))
    expect(selectDisplayBubbles({ bubbles, snapshot, config, viewMode: 'spectator', selectedAgentId: adaId })).toHaveLength(2)
    expect(selectDisplayBubbles({ bubbles, snapshot, config, viewMode: 'knowledge', selectedAgentId: adaId }).map((b) => b.speakerId))
      .toEqual([adaId])

    // Notifications seed silently on first observation, then emit only new allowed events.
    const tracker = createNotificationTracker()
    expect(extractNewNotifications(tracker, {
      runId: 'run:spectator-test',
      tick: 30,
      events,
      telemetry,
      config,
      viewMode: 'spectator',
      selectedAgentId: adaId,
      nowMs: 1000,
    })).toHaveLength(0)

    const nextEvents: Event[] = [
      ...events,
      { runId: 'run:spectator-test', tick: 35, sequence: 2, type: 'goalCrossed', agentId: solId, objectiveId: config.scenario.objectives[0]!.id },
    ]
    const hiddenInKnowledge = extractNewNotifications(tracker, {
      runId: 'run:spectator-test',
      tick: 35,
      events: nextEvents,
      telemetry,
      config,
      viewMode: 'knowledge',
      selectedAgentId: adaId,
      nowMs: 1500,
    })
    expect(hiddenInKnowledge).toHaveLength(0)

    const merged = mergeNotifications([], [
      { id: 'n1', tick: 1, tone: 'emerald', kind: 'goal', title: '1', detail: '', agentId: null, createdAtMs: 1 },
      { id: 'n2', tick: 2, tone: 'emerald', kind: 'goal', title: '2', detail: '', agentId: null, createdAtMs: 2 },
      { id: 'n3', tick: 3, tone: 'emerald', kind: 'goal', title: '3', detail: '', agentId: null, createdAtMs: 3 },
      { id: 'n4', tick: 4, tone: 'emerald', kind: 'goal', title: '4', detail: '', agentId: null, createdAtMs: 4 },
    ])
    expect(merged).toHaveLength(3)
    expect(merged[0]?.id).toBe('n4')
  })
})

describe('analysis model, pathHistory, and camera director', () => {
  it('renders the recorded trait status and an accessible direction for each relationship', () => {
    const requireWeb = createRequire(new URL('../../../apps/web/package.json', import.meta.url))
    const { createElement } = requireWeb('react')
    const { renderToStaticMarkup } = requireWeb('react-dom/server')
    const input = {
      telemetry: makeTelemetry(40),
      config: OBSTACLE_COURSE_CONFIGURATION,
      viewMode: 'spectator' as const,
      selectedAgentId: null,
    }
    const props: AnalysisPanelProps = {
      viewMode: input.viewMode,
      conflicts: [],
      relationships: deriveDirectionalRelationships(input),
      learningOverview: deriveLearningOverview(input).map((row, i) => ({
        ...row,
        // Equal scores can have different activation states due to hysteresis.
        topEmergent: {
          traitName: i === 0 ? 'Patience' : 'Curiosity',
          status: i === 0 ? 'active' : 'inactive',
          score: 0.7,
          threshold: 0.8,
        },
      })),
      showPaths: true, showConflicts: true, showRelationships: true, showFov: false,
      onTogglePaths: vi.fn(), onToggleConflicts: vi.fn(), onToggleRelationships: vi.fn(),
      onToggleFov: vi.fn(), onSelectAgent: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(AnalysisPanel, props)) as string
    const rows = html.split('<tbody')[1]!.split('</tr>').map(row => row.replace(/<[^>]+>/g, ' '))
    expect(rows[0]).toMatch(/Patience\s+Active\s+0.70\/0.80/)
    expect(rows[1]).toMatch(/Curiosity\s+Inactive\s+0.70\/0.80/)
    expect(html.match(/<span aria-hidden="true" class="text-stone-700">→<\/span><span class="sr-only">to<\/span>/g))
      .toHaveLength(2)
  })

  it('computes factor breakdowns, conflicts, directional relationships, planned targets, and bounded camera cuts', () => {
    const config = OBSTACLE_COURSE_CONFIGURATION
    const adaId = `agent:${config.characters[0]!.id}` as const
    const solId = `agent:${config.characters[1]!.id}` as const
    const snapshot = makeSnapshot(40)
    const telemetry = makeTelemetry(40)
    const actionNames = new Map(config.actions.map((a) => [a.id, a.name]))

    const breakdown = deriveDecisionBreakdown(snapshot.agents[0]!.lastDecision, actionNames)
    expect(breakdown?.margin).toBeCloseTo(0.08)
    expect(breakdown?.isCloseConflict).toBe(true)

    const conflicts = deriveConflicts({
      snapshot,
      telemetry,
      config,
      actionNames,
      viewMode: 'spectator',
      selectedAgentId: adaId,
    })
    expect(conflicts.some((c) => c.kind === 'closeMargin')).toBe(true)
    expect(conflicts.some((c) => c.kind === 'perceptionDiscrepancy')).toBe(true)
    expect(conflicts.some((c) => c.kind === 'brokenCommitment')).toBe(true)
    expect(conflicts.some((c) => c.kind === 'rejectedMessage')).toBe(true)

    const knowledgeRels = deriveDirectionalRelationships({
      telemetry,
      config,
      viewMode: 'knowledge',
      selectedAgentId: adaId,
    })
    expect(knowledgeRels.every((r) => r.from === adaId)).toBe(true)

    const spectatorRels = deriveDirectionalRelationships({
      telemetry,
      config,
      viewMode: 'spectator',
      selectedAgentId: adaId,
    })
    expect(spectatorRels).toHaveLength(2)

    const planned = derivePlannedTargetVectors({
      snapshot,
      telemetry,
      config,
      actionNames,
      viewMode: 'spectator',
      selectedAgentId: adaId,
    })
    expect(planned).toHaveLength(1)
    expect(planned[0]?.agentId).toBe(adaId)
    const knowledgeInput = {
      snapshot, telemetry, config, actionNames, viewMode: 'knowledge' as const, selectedAgentId: adaId,
    }
    const observed = snapshot.agents[0]!.lastDecision!.observations[0]!.position
    expect(derivePlannedTargetVectors(knowledgeInput)[0]).toMatchObject({ toX: observed.x, toY: observed.y })
    expect(derivePlannedTargetVectors({
      ...knowledgeInput,
      snapshot: { ...snapshot, agents: snapshot.agents.map(agent => ({ ...agent, lastDecision: null })) },
    })).toEqual([])

    const bounds = defaultCameraBounds(config.scenario.width, config.scenario.height, DEFAULT_WORLD_SCALE, DEFAULT_WORLD_PADDING_PX)
    const director = createCameraDirectorState()
    expect(computeDirectorCameraTarget({
      mode: 'free',
      directorState: director,
      snapshot,
      telemetry,
      bounds,
      viewportWidth: 960,
      viewportHeight: 540,
      selectedAgentId: adaId,
      viewMode: 'spectator',
      nowMs: 1000,
    })).toBeNull()

    const shot1 = computeDirectorCameraTarget({
      mode: 'broadcast',
      directorState: director,
      snapshot,
      telemetry,
      bounds,
      viewportWidth: 960,
      viewportHeight: 540,
      selectedAgentId: adaId,
      viewMode: 'spectator',
      nowMs: BROADCAST_DWELL_MS + 100,
    })
    expect(shot1?.label).toBe('Director · moment')

    // Inside dwell window, broadcast must not cut prematurely.
    const held = computeDirectorCameraTarget({
      mode: 'broadcast',
      directorState: director,
      snapshot,
      telemetry,
      bounds,
      viewportWidth: 960,
      viewportHeight: 540,
      selectedAgentId: adaId,
      viewMode: 'spectator',
      nowMs: BROADCAST_DWELL_MS + 500,
    })
    expect(held?.label).toBe('Director · moment')

    // Knowledge mode never targets an unselected agent.
    const knowledgeLocked = computeDirectorCameraTarget({
      mode: 'leader',
      directorState: director,
      snapshot,
      telemetry,
      bounds,
      viewportWidth: 960,
      viewportHeight: 540,
      selectedAgentId: solId,
      viewMode: 'knowledge',
      nowMs: 9000,
    })
    expect(knowledgeLocked?.focusAgentId).toBe(solId)

    const history = createPathHistory(8)
    expect(recordSnapshotPaths(history, snapshot)).toBe(true)
    expect(history.pointsByAgent.get(adaId)).toHaveLength(1)
  })
})

describe('silent audio engine and cue cursor', () => {
  it('plays a single cue while warming the sample cache and cuts scheduled output on mute', async () => {
    let prefs = { ...DEFAULT_AUDIO_PREFERENCES, enabled: true, mode: 'samples' as const }
    const disconnect = vi.fn()
    const startSample = vi.fn()
    const startTone = vi.fn()
    const param = { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }
    const context = {
      state: 'running', currentTime: 0, destination: {},
      createGain: () => ({ gain: { ...param }, connect: vi.fn(), disconnect }),
      createOscillator: () => ({ frequency: param, connect: vi.fn(), start: startTone, stop: vi.fn() }),
      createBiquadFilter: () => ({ frequency: param, Q: param, connect: vi.fn() }),
      createBufferSource: () => ({ connect: vi.fn(), start: startSample }),
      decodeAudioData: async () => ({}),
    }
    const fetchBuffer = vi.fn(async () => new ArrayBuffer(0))
    const engine = createAudioEngine({
      getPreferences: () => prefs,
      createAudioContext: () => context as unknown as AudioContext,
      fetchBuffer,
    })
    expect(engine.play('victory')).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(startTone).toHaveBeenCalled()
    expect(startSample).not.toHaveBeenCalled()
    expect(engine.play('victory', { bypassCooldown: true })).toBe(true)
    expect(startSample).toHaveBeenCalledTimes(1)
    expect(fetchBuffer).toHaveBeenCalledTimes(1)
    prefs = { ...prefs, masterVolume: 0 }
    engine.syncPreferences()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(engine.play('goalCrossed')).toBe(false)
    expect(fetchBuffer).toHaveBeenCalledTimes(1)
    engine.dispose()
  })

  it('never allocates AudioContext while silent and seeds cues quietly on first run observation', () => {
    let createdCount = 0
    let prefs = { ...DEFAULT_AUDIO_PREFERENCES }
    const engine = createAudioEngine({
      getPreferences: () => prefs,
      createAudioContext: () => {
        createdCount += 1
        return null
      },
    })
    expect(engine.play('goalCrossed')).toBe(false)
    engine.unlock()
    expect(createdCount).toBe(0)
    expect(engine.getState().contextCreated).toBe(false)
    expect(engine.getState().muted).toBe(true)

    // Decoding/encoding round-trip preserves mute preference cleanly.
    expect(decodeAudioPreferences(encodeAudioPreferences(prefs))?.enabled).toBe(false)
    prefs = { ...prefs, enabled: true }
    expect(engine.getState().muted).toBe(false)
    engine.dispose()

    const cursor = createAudioCueCursor()
    const snapshot = makeSnapshot(10)
    const telemetry = makeTelemetry(10)
    const first = deriveAudioCues(cursor, {
      runId: snapshot.runId,
      events: [{ runId: snapshot.runId, tick: 5, sequence: 1, type: 'goalCrossed', agentId: snapshot.agents[0]!.id, objectiveId: 'finish' }],
      snapshot,
      telemetry,
      isIncompleteEnd: false,
    })
    expect(first).toEqual([])

    const second = deriveAudioCues(cursor, {
      runId: snapshot.runId,
      events: [
        { runId: snapshot.runId, tick: 5, sequence: 1, type: 'goalCrossed', agentId: snapshot.agents[0]!.id, objectiveId: 'finish' },
        { runId: snapshot.runId, tick: 11, sequence: 2, type: 'ended', reason: 'completed' },
      ],
      snapshot: makeSnapshot(11),
      telemetry: makeTelemetry(11),
      isIncompleteEnd: false,
    })
    expect(second).toContain('victory')
  })
})
