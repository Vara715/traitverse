import { describe, expect, it } from 'vitest'
import { deriveChronicle, storyCategoryLabel, STORY_LEGEND } from '../../../apps/web/src/results/chronicle'

const config = {
  seed: 42,
  characters: [
    { id: 'ada', name: 'Ada', color: '#111111', traits: [{ traitId: 'resolve', intensity: 0.3 }] },
    { id: 'sol', name: 'Sol', color: '#222222', traits: [{ traitId: 'curiosity', intensity: 0.5 }] },
  ],
  traits: [
    { id: 'resolve', name: 'Resolve', dimensions: { planning: 1 } },
    { id: 'curiosity', name: 'Curiosity', dimensions: { curiosity: 1 } },
  ],
  actions: [
    { id: 'route', name: 'Find a path' },
    { id: 'social:propose', name: 'Propose alliance' },
    { id: 'gather', name: 'Gather supplies' },
  ],
  scenario: {
    tickLimit: 100,
    objectives: [{ id: 'finish', name: 'Reach the goal' }],
    objects: [],
  },
  runtime: {
    ruleset: { primaryMode: 'objective', teams: [] },
    capabilitiesByCharacterId: { ada: { perception: 0.6 } },
  },
}

const alt = (actionId: string, utility: number, factors: Record<string, number>) => ({
  feasible: true as const,
  actionId,
  utility,
  factors: {
    cost: 0, uncertainty: 0, social: 0, progress: 0, personality: 0,
    learned: 0, information: 0, repeatedFailure: 0, noise: 0, ...factors,
  },
})

const events = [
  {
    runId: 'run-1', tick: 1, sequence: 1, type: 'decision',
    decision: {
      tick: 1, agentId: 'agent:ada', observations: [], selected: 'route',
      alternatives: [alt('route', 0.4, { uncertainty: 0.12 }), { feasible: false as const, actionId: 'gather', reason: 'cost' }],
    },
  },
  {
    runId: 'run-1', tick: 4, sequence: 2, type: 'decision',
    decision: {
      tick: 4, agentId: 'agent:sol', observations: [], selected: 'gather',
      alternatives: [alt('gather', 0.3, { progress: 0.2 })],
    },
  },
  {
    runId: 'run-1', tick: 5, sequence: 3, type: 'decision',
    decision: {
      tick: 5, agentId: 'agent:ada', observations: [], selected: 'social:propose',
      alternatives: [alt('social:propose', 0.6, { social: 0.5 })],
    },
  },
  { runId: 'run-1', tick: 8, sequence: 4, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' },
  { runId: 'run-1', tick: 9, sequence: 5, type: 'commandApplied', commandSequence: 1 },
  { runId: 'run-1', tick: 10, sequence: 6, type: 'ended', reason: 'completed' },
]

const featureEvents = [
  { runId: 'run-1', tick: 3, sequence: 1, agentId: 'agent:ada', change: { type: 'executionFailed', actionId: 'route', probability: 0.4, draw: 0.2 } },
  { runId: 'run-1', tick: 6, sequence: 2, agentId: 'agent:ada', change: { type: 'traitChanged', traitId: 'resolve', before: 0.3, after: 0.5, cause: 'evidence' } },
  { runId: 'run-1', tick: 6, sequence: 3, agentId: 'agent:ada', change: { type: 'actionLearned', actionId: 'route', reward: 0.4, value: 0.6 } },
  { runId: 'run-1', tick: 7, sequence: 4, agentId: 'agent:sol', change: { type: 'stateChanged', state: 'energy', before: 0.7, after: 0.5 } },
]

const learningAda = {
  originalTemplate: { id: 'ada', name: 'Ada' },
  temporaryState: { energy: 0.4, morale: 0.8 },
  episodicMemory: {
    count: 2, totalRecorded: 3,
    summary: { averageReward: 0.25, totalEvicted: 0, totalDecayed: 1 },
    episodes: [
      {
        id: 'ep-1', tick: 4, sequence: 1, kind: 'discovery', actionId: 'gather', outcome: 'success',
        reward: 0.5, salience: 0.8, tags: [], source: 'sight',
        evidenceRef: { decisionTick: 4, eventSequence: 2, detail: 'saw supplies' },
        detail: 'Found supplies near the east wall',
      },
      {
        id: 'ep-2', tick: 3, sequence: 0, kind: 'setback', actionId: 'route', outcome: 'failure',
        reward: -0.2, salience: 0.7, tags: [], source: 'self', evidenceRef: null, detail: null,
      },
    ],
  },
  actionStats: { aggregates: [{ actionId: 'gather', successCount: 2, failureCount: 1, totalCount: 3, estimatedValue: 0.55, uncertainty: 0.2 }] },
  strategyMemory: {
    successfulCount: 1, unsuccessfulCount: 0, mixedCount: 1, totalInvalidations: 1,
    successful: [{ strategyKey: 'gather', actionId: 'gather', attempts: 3, successCount: 3, failureCount: 0, partialCount: 0, smoothedValue: 0.7, lastTick: 8, failureReasons: [] }],
    unsuccessful: [],
    mixed: [{
      strategyKey: 'route', actionId: 'route', attempts: 2, successCount: 1, failureCount: 1, partialCount: 0,
      smoothedValue: 0.1, lastTick: 3, failureReasons: [{ reason: 'blocked', tick: 3, count: 1 }],
      reconsideration: { status: 'reconsiderReady', lastInvalidationTick: 3, lastInvalidationReason: 'obstacleCleared' },
    }],
  },
  evidenceIngestion: {
    ingestedCount: 3, deduplicatedCount: 1, rejectedCount: 0, invalidatedStrategyCount: 1,
    recentProvenance: [
      { dedupKey: 'k1', tick: 4, source: 'sight', eventType: 'discovery', effectiveConfidence: 0.9, shouldInvalidateFailures: true, invalidationReason: 'obstacleCleared' },
      { dedupKey: 'k2', tick: 6, source: 'report', reporterId: 'agent:sol', eventType: 'contradiction', effectiveConfidence: 0.6, shouldInvalidateFailures: false, invalidationReason: null },
    ],
  },
  alliances: {
    relations: [{ counterpartAgentId: 'agent:sol', trust: 0.8, cooperationCount: 2, conflictCount: 0, allied: true, formedAtTick: 6, brokenAtTick: null }],
  },
  emergence: {
    activeTraitCount: 1, everActivatedTraitCount: 1, totalActivations: 1,
    provenance: [{ traitId: 'resolve', tick: 6, transition: 'activated', delta: 0.2, nextIntensity: 0.5, score: 0.8, threshold: 0.6, ruleId: 'r1', eventSequences: [2] }],
    rules: [{ traitId: 'resolve', ruleId: 'r1', score: 0.8, activationThreshold: 0.6, blockedReasons: [] }],
  },
  traitDrift: { traits: [{ traitId: 'curiosity', netScore: 0.2, driftThreshold: 0.7, driftCount: 1, blockedReasons: ['insufficientEvidence'] }] },
  traitChanges: {
    history: [
      { tick: 7, traitId: 'resolve', delta: 0.1, reason: 'evidence' },
      { tick: 7, traitId: 'curiosity', delta: -0.05, reason: 'evidence' },
    ],
  },
  effectiveTraits: [{ traitId: 'resolve', configuredIntensity: 0.3, runtimeDelta: 0.2, effectiveIntensity: 0.5, source: 'runtime' }],
  practice: {
    capabilities: [{ capability: 'perception', baseValue: 0.6, effectiveValue: 0.72, cumulativeGain: 0.12, practiceCount: 3, lastTick: 9 }],
  },
}

const telemetry = {
  tick: 10,
  rankings: { mode: 'objective', ended: true, rankings: [], teamRankings: [] },
  socialSummary: {
    messagesSent: 2, messagesDelivered: 2, messagesRejected: 0, clueProvenanceCount: 1,
    activeAlliances: [{ id: 'a1', memberIds: ['agent:ada', 'agent:sol'], createdTick: 6 }],
    relationships: [{ from: 'agent:ada', to: 'agent:sol', trust: 0.8, positiveCount: 2, negativeCount: 0, keptCommitments: 1, brokenCommitments: 0, lastUpdateTick: 9 }],
  },
  dialogueHistory: [{ tick: 6, sequence: 9, speakerId: 'agent:ada', recipientId: 'agent:sol', speechKind: 'offer', tone: 'friendly', text: 'Let us team up', provenance: {} }],
  learningByAgent: { 'agent:ada': learningAda },
}

const initialSnapshot = {
  tick: 0, status: 'running', agents: [
    { id: 'agent:ada', energy: 0.9, result: { status: 'active' }, lastDecision: null },
  ],
  v3: { agents: [{ agentId: 'agent:ada', transientStates: { energy: 0.9, morale: 0.7, focus: 0.6, frustration: 0, confidence: 0.5, commitment: 0.4 } }] },
}

const finalSnapshot = {
  tick: 10, status: 'ended', agents: [
    { id: 'agent:ada', energy: 0.4, result: { status: 'finished', finishTick: 8 }, lastDecision: null },
  ],
  v3: {
    history: featureEvents,
    agents: [{
      agentId: 'agent:ada',
      transientStates: { energy: 0.4, morale: 0.8, focus: 0.6, frustration: 0.1, confidence: 0.7, commitment: 0.5 },
      traits: [{ traitId: 'resolve', intensity: 0.5 }],
      learning: [{ actionId: 'gather', value: 0.6, confidence: 0.8, samples: 2 }],
    }],
  },
}

const summary = {
  ended: true, isIncomplete: false, endReason: 'completed', terminalTick: 10, terminalTime: '1.0s',
  finishedCount: 1, dnfCount: 0, activeCount: 1, tiedCount: 0, nonFinalObjectiveCrossings: 0,
  rows: [{ agentId: 'agent:ada', name: 'Ada', rank: 1, tied: false, status: 'finished', finishTick: 8, finishTime: '0.8s', color: '#111111' }],
}

const fullInput = {
  config, events, initialSnapshot, finalSnapshot, telemetry, summary,
  featureEvents,
} as never

const allCategories = [
  'configuration', 'decision', 'opportunity', 'uncertainty', 'strategy',
  'success', 'setback', 'social', 'trait-conflict', 'emergence', 'capability',
  'temporary-state', 'learned-preference', 'milestone', 'run-outcome',
] as const

describe('deriveChronicle', () => {
  it('produces chronological, traceable highlights across every story theme', () => {
    const chronicle = deriveChronicle(fullInput)
    const categories = new Set(chronicle.claims.map(claim => claim.category))
    for (const category of allCategories) {
      expect(categories.has(category), `missing category ${category} (${storyCategoryLabel(category)})`).toBe(true)
    }
    expect(chronicle.claims.length).toBeGreaterThan(15)
    expect(chronicle.highlights.length).toBeLessThanOrEqual(40)
    for (const list of [chronicle.claims, chronicle.highlights]) {
      for (let i = 1; i < list.length; i++) {
        expect(list[i]!.tick).toBeGreaterThanOrEqual(list[i - 1]!.tick)
      }
    }
    for (const claim of chronicle.claims) {
      expect(claim.sources.length).toBeGreaterThan(0)
      expect(claim.seekTick).toBeGreaterThanOrEqual(0)
      expect(claim.seekTick).toBeLessThanOrEqual(chronicle.coverage.throughTick ?? -1)
      for (const source of claim.sources) {
        expect(source.ref.length).toBeGreaterThan(0)
        if (source.tick !== null) expect(source.tick).toBeLessThanOrEqual(claim.tick)
      }
    }
    expect(chronicle.coverage.eventCount).toBe(events.length)
    expect(chronicle.coverage.featureCount).toBe(featureEvents.length)
    expect(chronicle.coverage.hasInitialSnapshot).toBe(true)
    expect(chronicle.coverage.hasFinalSnapshot).toBe(true)
    expect(chronicle.coverage.hasTelemetry).toBe(true)
    expect(chronicle.coverage.hasV3History).toBe(true)
    expect(chronicle.coverage.isLegacy).toBe(false)
    expect(chronicle.coverage.isIncomplete).toBe(false)
  })

  it('distinguishes observed facts from associated sequences and cites every source', () => {
    const chronicle = deriveChronicle(fullInput)
    const switchClaim = chronicle.claims.find(claim =>
      claim.category === 'strategy' && claim.title.includes('changed course'))
    expect(switchClaim).toBeDefined()
    expect(switchClaim!.certainty).toBe('associated')
    expect(switchClaim!.interpretation).toBe(STORY_LEGEND[1]!.text)
    expect(switchClaim!.detail).not.toMatch(/because|caused|led to/i)
    expect(switchClaim!.sources.map(source => source.ref)).toEqual([
      'event:t1#1:decision',
      'event:t5#3:decision',
    ])

    const observed = chronicle.claims.filter(claim => claim.certainty === 'observed')
    expect(observed.length).toBeGreaterThan(10)
    for (const claim of observed) expect(claim.interpretation).toBe(STORY_LEGEND[0]!.text)

    const conflict = chronicle.claims.find(claim => claim.category === 'trait-conflict')
    expect(conflict!.certainty).toBe('associated')
    expect(conflict!.detail).toMatch(/not proven/)
  })

  it('links episode, feature and emergence claims to their exact event/feature refs', () => {
    const chronicle = deriveChronicle(fullInput)
    const refs = chronicle.claims.flatMap(claim => claim.sources.map(source => source.ref))
    expect(refs).toContain('event:t8#4:goalCrossed')
    expect(refs).toContain('event:t9#5:commandApplied')
    expect(refs).toContain('event:t10#6:ended')
    expect(refs).toContain('feature:t3#1:executionFailed')
    expect(refs).toContain('feature:t6#2:traitChanged')
    expect(refs).toContain('feature:t6#3:actionLearned')
    expect(refs).toContain('feature:t7#4:stateChanged')
    expect(refs).toContain('event:t4#2:decision')
    expect(refs).toContain('telemetry:t6:learningByAgent[agent:ada].emergence.provenance[0]')
    expect(refs).toContain('feature:t6#2:traitChanged')

    const discovery = chronicle.claims.find(claim => claim.title.includes('recorded a discovery'))
    expect(discovery!.sources.map(source => source.ref)).toEqual([
      'telemetry:t4:learningByAgent[agent:ada].episodicMemory.episodes[ep-1]',
      'event:t4#2:decision',
    ])
  })

  it('separates initial configuration, temporary state, learned preference, capability and emergent traits', () => {
    const chronicle = deriveChronicle(fullInput)
    const groups = new Set(chronicle.stateFacts.map(fact => fact.category))
    expect([...groups].sort()).toEqual([
      'capability', 'emergent-trait', 'initial-configuration', 'learned-preference', 'temporary-state',
    ])
    for (const fact of chronicle.stateFacts) expect(fact.sources.length).toBeGreaterThan(0)
    expect(chronicle.stateFacts.some(fact => fact.label === 'Starting capabilities' && fact.value.includes('Default equal profile'))).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.label.includes('temporary state') || fact.label.includes('Temporary state'))).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.label.startsWith('Strategy'))).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.label.startsWith('Practiced capability'))).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.label.startsWith('Emergent trait'))).toBe(true)
  })

  it('falls back to recorded setup only for legacy V1 data without inventing a narrative', () => {
    const chronicle = deriveChronicle({ config, events: [], initialSnapshot: null, finalSnapshot: null, telemetry: null, legacyReason: 'Legacy V1 replay.' } as never)
    expect(chronicle.coverage.isLegacy).toBe(true)
    expect(chronicle.coverage.hasV3History).toBe(false)
    expect(chronicle.claims.map(claim => claim.category)).toEqual(['configuration'])
    expect(chronicle.claims[0]!.sources).toEqual([configSourceRef()])
    expect(chronicle.limitations).toContain('Legacy V1 replay.')
    expect(chronicle.limitations.join(' ')).toMatch(/No event history|Learning, social and capability telemetry/)
    expect(chronicle.claims.join(' ')).not.toMatch(/won|victory|triumph|discovered|emerged|alliance/i)
  })

  it('marks incomplete runs and never invents a completed finish narrative', () => {
    const chronicle = deriveChronicle({
      config,
      events: [
        { runId: 'run-1', tick: 3, sequence: 1, type: 'ended', reason: 'stopped' },
      ],
      initialSnapshot: null, finalSnapshot: null, telemetry: null,
      summary: {
        ...summary, ended: true, isIncomplete: true, endReason: 'stopped', terminalTick: 3,
        finishedCount: 0, activeCount: 2, incompleteHeadline: 'Stopped by operator at tick 3.',
        rows: [{ ...summary.rows[0], rank: null, status: 'active', finishTick: null, finishTime: null }],
      },
    } as never)
    expect(chronicle.coverage.isIncomplete).toBe(true)
    expect(chronicle.limitations).toContain('Stopped by operator at tick 3.')
    const outcome = chronicle.claims.find(claim => claim.category === 'run-outcome')
    expect(outcome!.title).toContain('stopped')
    expect(chronicle.claims.some(claim => claim.title.includes('finished'))).toBe(false)
  })

  it('bounds highlights while keeping them in chronological order', () => {
    const chronicle = deriveChronicle({ ...(fullInput as unknown as Record<string, unknown>), maxHighlights: 3 } as never)
    expect(chronicle.highlights.length).toBe(3)
    for (let i = 1; i < chronicle.highlights.length; i++) {
      expect(chronicle.highlights[i]!.tick).toBeGreaterThanOrEqual(chronicle.highlights[i - 1]!.tick)
    }
  })

  it('bounds high-volume event logs while retaining the recorded ending', () => {
    const many: unknown[] = Array.from({ length: 360 }, (_, index) => ({
      runId: 'run-1', tick: index + 1, sequence: index + 1, type: 'decision',
      decision: {
        tick: index + 1, agentId: 'agent:ada', observations: [], selected: 'route',
        alternatives: [alt('route', 0.4, { uncertainty: 0.1 })],
      },
    }))
    many.push({ runId: 'run-1', tick: 400, sequence: 400, type: 'ended', reason: 'completed' })
    const chronicle = deriveChronicle({
      config,
      events: many,
      initialSnapshot: null,
      finalSnapshot: null,
      telemetry: null,
      summary: { ...summary, terminalTick: 400, ended: true, isIncomplete: false, endReason: 'completed' },
    } as never)
    expect(chronicle.claims.length).toBeLessThanOrEqual(320)
    expect(chronicle.claims.length).toBeGreaterThan(0)
    expect(chronicle.claims.at(-1)!.category).toBe('run-outcome')
    expect(chronicle.claims.every(claim => claim.sources.length > 0)).toBe(true)
  })

  it('sorts events before detecting switches, excludes metadata from learned preferences, skips zero unauthored traits and flags ended snapshots without summary as incomplete', () => {
    const unsorted = [
      {
        runId: 'run-1', tick: 5, sequence: 2, type: 'decision',
        decision: { tick: 5, agentId: 'agent:ada', observations: [], selected: 'gather', alternatives: [alt('gather', 0.5, { progress: 0.3 })] },
      },
      {
        runId: 'run-1', tick: 1, sequence: 1, type: 'decision',
        decision: { tick: 1, agentId: 'agent:ada', observations: [], selected: 'route', alternatives: [alt('route', 0.4, { progress: 0.2 })] },
      },
    ]
    const chronicle = deriveChronicle({
      config,
      events: unsorted,
      initialSnapshot: null,
      finalSnapshot: {
        tick: 10,
        status: 'ended',
        agents: [{ id: 'agent:ada', energy: 0.5, result: { status: 'active' }, lastDecision: null }],
        v3: {
          history: [],
          agents: [{ agentId: 'agent:ada', transientStates: {}, traits: [{ traitId: 'curiosity', intensity: 0 }] }],
        },
      },
      telemetry: { tick: 10, socialSummary: { messagesSent: 0, messagesDelivered: 0, messagesRejected: 0, clueProvenanceCount: 0, activeAlliances: [], relationships: [] }, dialogueHistory: [], learningByAgent: {} },
      summary: null,
    } as never)

    const switchClaim = chronicle.claims.find(claim => claim.category === 'strategy' && claim.title.includes('changed course'))
    expect(switchClaim).toBeDefined()
    expect(switchClaim!.sources.map(source => source.ref)).toEqual([
      'event:t1#1:decision',
      'event:t5#2:decision',
    ])
    expect(chronicle.coverage.isIncomplete).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.label === 'Telemetry recorded through')).toBe(false)
    expect(chronicle.stateFacts.some(fact => fact.category === 'emergent-trait')).toBe(false)
  })
})

function configSourceRef() {
  return { kind: 'config', ref: 'config:characters', tick: 0 }
}
