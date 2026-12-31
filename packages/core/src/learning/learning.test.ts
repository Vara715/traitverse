import type { AgentId, RunId, TraitDefinition } from '@traitverse/schema/index'
import { createEpisodicMemory, recordEpisode } from '../memory/episodic/index'
import { createEmptyRuntimeTraitChanges, createPersonalityConfig } from '../personality/index'
import {
  DEFAULT_EMERGENCE_REGISTRY,
  applyPracticeGain,
  buildActionContextKey,
  computeActionUncertainty,
  createActionStatsState,
  createAgentLearningState,
  createAllianceState,
  createEmergenceRuntimeState,
  createPracticeState,
  createTraitDriftState,
  drainLearningEvents,
  evaluateEmergence,
  extendTraitCatalogWithEmergence,
  getActionValueEstimate,
  parseEmergenceRegistry,
  recordLearningEpisode,
  recordTraitEvidence,
  restartAgentLearning,
  restoreAgentLearning,
  serializeAgentLearning,
  snapshotAgentLearning,
  snapshotEmergence,
  stepLearningDecay,
  updateActionContextStats,
  updateAllianceRelation,
  validateEmergenceRegistry,
} from './index'
import type { EmergenceRegistry } from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const registryFixturePath = '../../../../content/emergence/registry.json'
const { describe, expect, it } = await import(testRunner)
const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const shippedRegistryRaw = (await import(registryFixturePath, { with: { type: 'json' } })).default as unknown

const run1: RunId = 'run:learn-1'
const run2: RunId = 'run:learn-2'
const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'

const baseTraits: readonly TraitDefinition[] = [
  {
    id: 'discipline',
    name: 'Discipline',
    description: 'Favors planning and self-control.',
    color: '#0f766e',
    modifiers: [
      { dimension: 'planning', value: 0.8 },
      { dimension: 'selfControl', value: 0.6 },
      { dimension: 'curiosity', value: -0.5 },
      { dimension: 'creativity', value: -0.5 },
    ],
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    description: 'Favors exploration and learning.',
    color: '#0284c7',
    modifiers: [
      { dimension: 'curiosity', value: 0.8 },
      { dimension: 'learningRate', value: 0.4 },
      { dimension: 'planning', value: -0.6 },
      { dimension: 'selfControl', value: -0.6 },
    ],
  },
]

function makeAdaConfig() {
  return createPersonalityConfig({
    template: {
      id: 'ada',
      name: 'Ada',
      color: '#0072b2',
      traits: [
        { traitId: 'discipline', intensity: 0.6 },
        { traitId: 'curiosity', intensity: 0.4 },
      ],
    },
    catalog: baseTraits,
    budgetMode: { mode: 'equal', budget: 1 },
  })
}

describe('validated emergence registry and content parity', () => {
  it('loads content/emergence/registry.json identically to DEFAULT_EMERGENCE_REGISTRY with balanced traits', () => {
    const validation = validateEmergenceRegistry(shippedRegistryRaw)
    expect(validation.ok).toBe(true)
    if (!validation.ok) return
    expect(validation.registry).toEqual(DEFAULT_EMERGENCE_REGISTRY)
    expect(Object.isFrozen(validation.registry)).toBe(true)
    expect(validation.registry.traits.length).toBeGreaterThanOrEqual(4)

    for (const trait of validation.registry.traits) {
      const positives = trait.modifiers.filter((m) => m.value > 0)
      const negatives = trait.modifiers.filter((m) => m.value < 0)
      const sum = trait.modifiers.reduce((acc, m) => acc + m.value, 0)
      expect(positives.length).toBeGreaterThanOrEqual(2)
      expect(negatives.length).toBeGreaterThanOrEqual(2)
      expect(Math.abs(sum)).toBeLessThanOrEqual(1e-9)
    }
  })

  it('rejects invalid emergence registries across counts, hysteresis, unknown refs, and keys', () => {
    const base = cloneJson(shippedRegistryRaw) as Record<string, unknown> & {
      rules: Record<string, unknown>[]
      traits: TraitDefinition[]
    }

    // Unknown property
    expect(validateEmergenceRegistry({ ...base, extra: true }).ok).toBe(false)

    // minEpisodeCount < 2
    const badCount = cloneJson(base)
    badCount.rules[0]!.minEpisodeCount = 1
    expect(validateEmergenceRegistry(badCount).ok).toBe(false)

    // minDistinctTicks < 2
    const badTicks = cloneJson(base)
    badTicks.rules[0]!.minDistinctTicks = 1
    expect(validateEmergenceRegistry(badTicks).ok).toBe(false)

    // Hysteresis violated (deactivationThreshold >= activationThreshold)
    const badHysteresis = cloneJson(base)
    badHysteresis.rules[0]!.deactivationThreshold = badHysteresis.rules[0]!.activationThreshold
    expect(validateEmergenceRegistry(badHysteresis).ok).toBe(false)

    // Unknown trait reference
    const badRef = cloneJson(base)
    badRef.rules[0]!.traitId = 'nonexistent'
    expect(validateEmergenceRegistry(badRef).ok).toBe(false)

    // Excessive stepDelta
    const badDelta = cloneJson(base)
    badDelta.rules[0]!.stepDelta = 0.5
    expect(validateEmergenceRegistry(badDelta).ok).toBe(false)

    // Duplicate rule ID
    const dupRule = cloneJson(base)
    dupRule.rules[1]!.id = dupRule.rules[0]!.id
    expect(validateEmergenceRegistry(dupRule).ok).toBe(false)

    expect(() => parseEmergenceRegistry(badHysteresis)).toThrow(/hysteresis/)
  })

  it('extends unified trait catalogs safely without mutating inputs', () => {
    const config = makeAdaConfig()
    const extended = extendTraitCatalogWithEmergence(config.catalog, DEFAULT_EMERGENCE_REGISTRY)
    expect(extended.length).toBe(config.catalog.length + DEFAULT_EMERGENCE_REGISTRY.traits.length)
    expect(config.catalog.length).toBe(2)

    // Idempotent when identical emergent definitions already exist
    expect(extendTraitCatalogWithEmergence(extended, DEFAULT_EMERGENCE_REGISTRY)).toEqual(extended)

    // Rejects conflicting definition for same emergent trait ID
    const conflicting: TraitDefinition[] = [
      ...config.catalog,
      { ...DEFAULT_EMERGENCE_REGISTRY.traits[0]!, name: 'Tampered' },
    ]
    expect(() => extendTraitCatalogWithEmergence(conflicting, DEFAULT_EMERGENCE_REGISTRY)).toThrow(
      /Conflicting trait definition/,
    )
  })
})

describe('contextual action statistics, incremental reward update, and uncertainty', () => {
  it('applies bounded incremental reward updates per context with fallback to aggregate and prior', () => {
    const state = createActionStatsState({
      alphaSchedule: 'constant',
      baseAlpha: 0.25,
      alphaMin: 0.05,
      alphaMax: 0.35,
      maxStepDelta: 0.2,
    })

    const ctxLow = buildActionContextKey({ actionId: 'walk', energyBucket: 'low', crowded: true })
    const ctxHigh = buildActionContextKey({ actionId: 'walk', energyBucket: 'high', crowded: false })

    // Unseen prior
    const unseen = getActionValueEstimate(state, 'walk', ctxLow, 1)
    expect(unseen.source).toBe('prior')
    expect(unseen.uncertainty).toBe(1)
    expect(unseen.confidence).toBe(0)

    // Clamped extreme reward (+5 -> +1) and clamped delta (0.25 * 1 = 0.25 -> 0.2)
    const first = updateActionContextStats(state, {
      tick: 10,
      actionId: 'walk',
      contextKey: ctxLow,
      outcome: 'success',
      reward: 5,
      episodeId: 'ep:ada:10:1',
    })
    expect(first.rewardClamped).toBe(true)
    expect(first.clampedReward).toBe(1)
    expect(first.deltaClamped).toBe(true)
    expect(first.delta).toBeCloseTo(0.2, 12)
    expect(first.nextValue).toBeCloseTo(0.2, 12)

    // Separate context gets its own value while aggregate combines both
    updateActionContextStats(state, {
      tick: 20,
      actionId: 'walk',
      contextKey: ctxHigh,
      outcome: 'failure',
      reward: -1,
    })
    const lowEst = getActionValueEstimate(state, 'walk', ctxLow, 20)
    const highEst = getActionValueEstimate(state, 'walk', ctxHigh, 20)
    const fallback = getActionValueEstimate(state, 'walk', 'walk|mode:other', 20)

    expect(lowEst.source).toBe('context')
    expect(highEst.source).toBe('context')
    expect(lowEst.value).toBeCloseTo(0.2, 12)
    expect(highEst.value).toBeCloseTo(-0.2, 12)
    expect(fallback.source).toBe('actionAggregate')
    expect(fallback.value).toBeCloseTo(0, 12)
  })

  it('decreases uncertainty on consistent samples, rises on variance and staleness, and stays bounded', () => {
    const state = createActionStatsState({
      minUncertainty: 0.05,
      stalenessHalfLifeTicks: 200,
    })

    const consistentUncertainties: number[] = []
    for (let i = 1; i <= 10; i += 1) {
      const res = updateActionContextStats(state, {
        tick: i * 10,
        actionId: 'solve_puzzle',
        contextKey: 'consistent',
        outcome: 'success',
        reward: 0.8,
      })
      consistentUncertainties.push(res.nextUncertainty)
    }
    for (let i = 1; i < consistentUncertainties.length; i += 1) {
      expect(consistentUncertainties[i]!).toBeLessThan(consistentUncertainties[i - 1]!)
      expect(consistentUncertainties[i]!).toBeGreaterThanOrEqual(0.05)
      expect(consistentUncertainties[i]!).toBeLessThanOrEqual(1)
    }

    // Alternating rewards inflate variance and uncertainty compared to consistent rewards
    let noisyUncertainty = 1
    for (let i = 1; i <= 10; i += 1) {
      const res = updateActionContextStats(state, {
        tick: i * 10,
        actionId: 'solve_puzzle',
        contextKey: 'noisy',
        outcome: i % 2 === 0 ? 'success' : 'failure',
        reward: i % 2 === 0 ? 1 : -1,
      })
      noisyUncertainty = res.nextUncertainty
    }
    expect(noisyUncertainty).toBeGreaterThan(consistentUncertainties.at(-1)!)
    expect(noisyUncertainty).toBeLessThanOrEqual(1)

    // Staleness increases uncertainty monotonically without exceeding 1
    const fresh = computeActionUncertainty(10, 0, 0, state.config)
    const stale = computeActionUncertainty(10, 0, 400, state.config)
    expect(stale).toBeGreaterThan(fresh)
    expect(stale).toBeLessThanOrEqual(1)
  })

  it('evicts least-sampled oldest contexts deterministically when capacity is reached', () => {
    const state = createActionStatsState({ maxActionContexts: 2 })
    updateActionContextStats(state, { tick: 1, actionId: 'a', contextKey: 'c1', outcome: 'success', reward: 0.5 })
    updateActionContextStats(state, { tick: 2, actionId: 'a', contextKey: 'c1', outcome: 'success', reward: 0.5 })
    updateActionContextStats(state, { tick: 3, actionId: 'b', contextKey: 'c2', outcome: 'success', reward: 0.5 })
    const third = updateActionContextStats(state, { tick: 4, actionId: 'c', contextKey: 'c3', outcome: 'success', reward: 0.5 })
    expect(third.evictedKey).toBe('b::c2')
    expect(state.evictedContexts).toBe(1)
    expect(state.contexts.size).toBe(2)
  })
})

describe('bounded practice gains, slow trait drift, and alliances', () => {
  it('bounds practice gains by cooldown, step cap, per-capability cap, and total cap without mutating base capabilities', () => {
    const config = makeAdaConfig()
    const baseSnapshot = cloneJson(config.capabilities)
    const practice = createPracticeState({
      baseRate: 0.04,
      maxStepGain: 0.01,
      maxRunGainPerCapability: 0.03,
      maxTotalRunGain: 0.04,
      minIntervalTicks: 6,
    })

    const first = applyPracticeGain(practice, config.capabilities, {
      tick: 10,
      capability: 'puzzleProficiency',
      outcome: 'success',
      episodeId: 'ep:ada:10:1',
    })
    expect(first.applied).toBe(true)
    expect(first.delta).toBeLessThanOrEqual(0.01)

    // Blocked by cooldown
    const tooSoon = applyPracticeGain(practice, config.capabilities, {
      tick: 12,
      capability: 'puzzleProficiency',
      outcome: 'success',
    })
    expect(tooSoon.applied).toBe(false)
    expect(tooSoon.blockedReason).toBe('cooldown')

    // Repeated practice saturates at maxRunGainPerCapability (0.03)
    for (let t = 20; t <= 400; t += 10) {
      applyPracticeGain(practice, config.capabilities, {
        tick: t,
        capability: 'puzzleProficiency',
        outcome: 'success',
      })
    }
    expect(practice.deltas.puzzleProficiency ?? 0).toBeLessThanOrEqual(0.03 + 1e-12)

    // Second capability hits maxTotalRunGain (0.04)
    for (let t = 500; t <= 900; t += 10) {
      applyPracticeGain(practice, config.capabilities, {
        tick: t,
        capability: 'moveSpeed',
        outcome: 'success',
      })
    }
    expect(practice.totalGain).toBeLessThanOrEqual(0.04 + 1e-12)
    expect(config.capabilities).toEqual(baseSnapshot)
  })

  it('requires repeated multi-event evidence across ticks for slow bounded trait drift', () => {
    const config = makeAdaConfig()
    const drift = createTraitDriftState({
      minEvidenceCount: 4,
      minDistinctTicks: 3,
      minSpanTicks: 60,
      driftThreshold: 1.2,
      maxStepDelta: 0.02,
      maxDeltaPerTraitPerRun: 0.03,
      cooldownTicks: 100,
    })
    let changes = createEmptyRuntimeTraitChanges()

    // Same-tick burst or insufficient count cannot drift
    for (let i = 1; i <= 4; i += 1) {
      const res = recordTraitEvidence(
        drift,
        { traitId: 'curiosity', tick: 10, signedStrength: 0.6, episodeId: `ep:burst:${i}`, reason: 'burst' },
        config,
        changes,
      )
      expect(res.applied).toBe(false)
      changes = res.nextTraitChanges
    }
    // Duplicate episodeId is ignored
    const dup = recordTraitEvidence(
      drift,
      { traitId: 'curiosity', tick: 100, signedStrength: 0.9, episodeId: 'ep:burst:1', reason: 'dup' },
      config,
      changes,
    )
    expect(dup.applied).toBe(false)

    // Add distinct ticks meeting span -> triggers one bounded step (<= 0.02)
    const r1 = recordTraitEvidence(
      drift,
      { traitId: 'curiosity', tick: 40, signedStrength: 0.5, episodeId: 'ep:ok:5', eventSequence: 15, reason: 'explore' },
      config,
      changes,
    )
    expect(r1.applied).toBe(false)
    expect(r1.blockedReasons).toContain('insufficientSpan')

    const r2 = recordTraitEvidence(
      drift,
      { traitId: 'curiosity', tick: 80, signedStrength: 0.5, episodeId: 'ep:ok:6', eventSequence: 22, reason: 'explore' },
      config,
      r1.nextTraitChanges,
    )
    expect(r2.applied).toBe(true)
    expect(r2.delta).toBeCloseTo(0.02, 12)
    expect(r2.evidenceEpisodeIds.length).toBeGreaterThanOrEqual(4)
    expect(r2.eventSequences).toEqual([15, 22])
    changes = r2.nextTraitChanges

    // Cooldown prevents immediate second drift
    for (let i = 1; i <= 4; i += 1) {
      const tick = 90 + i * 20
      const res = recordTraitEvidence(
        drift,
        { traitId: 'curiosity', tick, signedStrength: 0.6, episodeId: `ep:cd:${i}`, reason: 'more' },
        config,
        changes,
      )
      changes = res.nextTraitChanges
      if (tick < 180) expect(res.applied).toBe(false)
    }
    expect(Math.abs(changes.intensityDeltas.curiosity ?? 0)).toBeLessThanOrEqual(0.03 + 1e-12)
    expect(config.assignments.find((a) => a.traitId === 'curiosity')?.intensity).toBe(0.4)
  })

  it('tracks alliances with hysteresis, cooldown, bounds, and rejects self-alliance', () => {
    const alliances = createAllianceState({
      formThreshold: 0.45,
      breakThreshold: 0.15,
      trustAlpha: 0.35,
      maxTrustStepDelta: 0.25,
      cooldownTicks: 30,
    })

    expect(() =>
      updateAllianceRelation(alliances, adaId, {
        tick: 1,
        counterpartAgentId: adaId,
        kind: 'cooperation',
        reward: 1,
        episodeId: 'ep:self',
      }),
    ).toThrow(RangeError)

    const a = updateAllianceRelation(alliances, adaId, {
      tick: 10,
      counterpartAgentId: solId,
      kind: 'cooperation',
      reward: 1,
      episodeId: 'ep:1',
    })
    expect(a.transition).toBeNull()
    const b = updateAllianceRelation(alliances, adaId, {
      tick: 20,
      counterpartAgentId: solId,
      kind: 'cooperation',
      reward: 1,
      episodeId: 'ep:2',
    })
    expect(b.transition).toBe('formed')
    expect(b.relation.allied).toBe(true)

    // Small drop into hysteresis band [0.15, 0.45) stays allied
    const band = updateAllianceRelation(alliances, adaId, {
      tick: 60,
      counterpartAgentId: solId,
      kind: 'conflict',
      reward: -0.4,
      episodeId: 'ep:3',
    })
    expect(band.relation.trust).toBeGreaterThanOrEqual(0.15)
    expect(band.relation.trust).toBeLessThan(0.45)
    expect(band.relation.allied).toBe(true)
    expect(band.transition).toBeNull()

    // Stronger conflict after cooldown breaks alliance cleanly
    const broken = updateAllianceRelation(alliances, adaId, {
      tick: 100,
      counterpartAgentId: solId,
      kind: 'conflict',
      reward: -1,
      episodeId: 'ep:4',
    })
    expect(broken.relation.trust).toBeLessThan(0.15)
    expect(broken.transition).toBe('broken')
    expect(broken.relation.allied).toBe(false)
  })
})

describe('emergence runtime hysteresis, cooldowns, caps, and provenance', () => {
  it('enforces multi-event distinct ticks, hysteresis band, fresh evidence reinforcement, cooldown, and deactivation', () => {
    const baseConfig = makeAdaConfig()
    const runtimeConfig = createPersonalityConfig({
      template: baseConfig.template,
      catalog: extendTraitCatalogWithEmergence(baseConfig.catalog, DEFAULT_EMERGENCE_REGISTRY),
      budgetMode: baseConfig.budgetMode,
    })
    const memory = createEpisodicMemory(adaId, run1)
    const runtime = createEmergenceRuntimeState(DEFAULT_EMERGENCE_REGISTRY)
    let changes = createEmptyRuntimeTraitChanges()

    // 5 matching episodes all on tick 10 cannot activate pathfinder (single-tick burst)
    for (let i = 0; i < 5; i += 1) {
      recordEpisode(memory, {
        tick: 10,
        kind: 'discovery',
        outcome: 'success',
        reward: 0.8,
        salience: 0.8,
        confidence: 1,
        tags: ['exploration'],
        evidenceRef: { eventSequence: i + 1 },
      })
    }
    const burst = evaluateEmergence(runtime, memory, 10, runtimeConfig, changes)
    expect(burst.transitions).toEqual([])
    const burstProgress = snapshotEmergence(runtime, 10).rules.find((r) => r.ruleId === 'emerge-pathfinder')!
    expect(burstProgress.blockedReasons).toContain('insufficientDistinctTicks')
    expect(burstProgress.blockedReasons).toContain('insufficientSpan')

    // Add episodes at distinct ticks spanning >= 60 ticks -> activates pathfinder with full provenance
    const extraTicks = [40, 80, 80]
    for (let i = 0; i < extraTicks.length; i += 1) {
      recordEpisode(memory, {
        tick: extraTicks[i]!,
        kind: 'discovery',
        outcome: 'success',
        reward: 0.8,
        salience: 0.8,
        confidence: 1,
        tags: ['exploration'],
        evidenceRef: { eventSequence: 100 + i },
      })
    }
    const activated = evaluateEmergence(runtime, memory, 80, runtimeConfig, changes)
    changes = activated.nextTraitChanges
    expect(activated.transitions).toHaveLength(1)
    const prov = activated.transitions[0]!
    expect(prov.traitId).toBe('pathfinder')
    expect(prov.transition).toBe('activated')
    expect(prov.delta).toBeCloseTo(0.08, 12)
    expect(prov.episodeIds.length).toBeGreaterThanOrEqual(5)
    expect(prov.distinctTicks).toBe(3)
    expect(prov.spanTicks).toBe(70)
    expect(prov.eventSequences).toContain(100)
    expect(prov.eventSequences).toContain(101)

    // Tick 205 is AFTER the 120-tick cooldown (205 - 80 = 125 >= 120) and strictly inside
    // the hysteresis band [1.2, 2.5) (decayed score ~1.25): neither reinforces nor deactivates.
    const midTick = 205
    const midEval = evaluateEmergence(runtime, memory, midTick, runtimeConfig, changes)
    const midProgress = snapshotEmergence(runtime, midTick).rules.find((r) => r.ruleId === 'emerge-pathfinder')!
    expect(midProgress.cooldownRemainingTicks).toBe(0)
    expect(midProgress.score).toBeGreaterThanOrEqual(1.2)
    expect(midProgress.score).toBeLessThan(2.5)
    expect(midProgress.inHysteresisBand).toBe(true)
    expect(midEval.transitions).toEqual([])
    expect(midProgress.status).toBe('active')

    // At tick 260 decayed score falls strictly below deactivationThreshold (1.2) -> deactivates cleanly
    const decayed = evaluateEmergence(runtime, memory, 260, runtimeConfig, changes)
    expect(decayed.transitions.some((t) => t.ruleId === 'emerge-pathfinder' && t.transition === 'deactivated')).toBe(true)
    const endProgress = snapshotEmergence(runtime, 260).rules.find((r) => r.ruleId === 'emerge-pathfinder')!
    expect(endProgress.status).toBe('inactive')
    expect(endProgress.activeIntensity).toBe(0)
  })

  it('enforces maxEmergentTraitsPerRun across the registry', () => {
    const rawTight = cloneJson(shippedRegistryRaw) as Record<string, unknown> & {
      rules: Record<string, unknown>[]
    }
    const tightRegistry: EmergenceRegistry = parseEmergenceRegistry({
      ...rawTight,
      limits: {
        maxEmergentTraitsPerRun: 1,
        maxActivationsPerTraitPerRun: 2,
        maxTotalActivationsPerRun: 2,
        maxTotalIntensityDeltaPerRun: 0.2,
        maxEvidenceRefsPerRule: 32,
      },
      rules: rawTight.rules.map((r) => ({ ...r, maxActivationsPerRun: 2 })),
    })
    const baseConfig = makeAdaConfig()
    const runtimeConfig = createPersonalityConfig({
      template: baseConfig.template,
      catalog: extendTraitCatalogWithEmergence(baseConfig.catalog, tightRegistry),
      budgetMode: baseConfig.budgetMode,
    })
    const memory = createEpisodicMemory(adaId, run1)
    const runtime = createEmergenceRuntimeState(tightRegistry)

    for (const [offset, tick] of [10, 40, 70, 100, 130].entries()) {
      recordEpisode(memory, {
        tick,
        kind: 'discovery',
        outcome: 'success',
        reward: 0.9,
        salience: 0.9,
        tags: ['exploration'],
        evidenceRef: { eventSequence: offset + 1 },
      })
      recordEpisode(memory, {
        tick,
        kind: 'interaction',
        outcome: 'success',
        reward: 0.9,
        salience: 0.9,
        tags: ['puzzle'],
        evidenceRef: { eventSequence: 50 + offset },
      })
    }
    const result = evaluateEmergence(runtime, memory, 130, runtimeConfig, createEmptyRuntimeTraitChanges())
    expect(result.transitions).toHaveLength(1)
    const snap = snapshotEmergence(runtime, 130)
    expect(snap.everActivatedTraitCount).toBe(1)
    const blocked = snap.rules.find((r) => r.traitId !== result.transitions[0]!.traitId && r.score >= r.activationThreshold)
    expect(blocked?.blockedReasons).toContain('runTraitLimitReached')
  })
})

describe('unified AgentLearningState lifecycle, snapshots, serialization, and restart isolation', () => {
  it('exposes provenance, progress, and runtime changes, preserves original template, round-trips JSON, and clears completely on restart', () => {
    const baseConfig = makeAdaConfig()
    const originalTemplateCopy = cloneJson(baseConfig.template)
    const originalCapabilitiesCopy = cloneJson(baseConfig.capabilities)

    // Exercise the full lifecycle in this short (220 tick) fixture.
    const learning = createAgentLearningState(baseConfig, run1, { config: { evolutionPacing: 'accelerated' } })
    const ticks = [10, 35, 65, 95, 125]
    for (let i = 0; i < ticks.length; i += 1) {
      recordLearningEpisode(learning, {
        tick: ticks[i]!,
        kind: 'discovery',
        outcome: 'success',
        actionId: 'explore',
        contextKey: 'explore|energy:high',
        reward: 0.85,
        salience: 0.8,
        confidence: 1,
        tags: ['exploration', 'shortcut'],
        evidenceRef: { decisionTick: ticks[i]!, eventSequence: 10 + i, detail: `route-${i}` },
        traitEvidence: [{ traitId: 'curiosity', signedStrength: 0.45, reason: 'repeated-discovery' }],
      })
    }
    for (let i = 0; i < 4; i += 1) {
      recordLearningEpisode(learning, {
        tick: 130 + i * 30,
        kind: 'social',
        outcome: 'success',
        counterpartAgentId: solId,
        reward: 0.9,
        salience: 0.8,
        tags: ['cooperative', 'alliance'],
        allianceInteraction: 'cooperation',
        evidenceRef: { eventSequence: 40 + i },
      })
    }

    const snap = snapshotAgentLearning(learning)
    expect(snap.originalTemplate).toEqual(originalTemplateCopy)
    expect(snap.episodicMemory.count).toBe(9)
    expect(snap.actionStats.contextCount).toBe(1)
    expect(snap.practice.totalGain).toBeGreaterThan(0)
    expect(snap.alliances.activeAllyCount).toBe(1)
    expect(snap.emergence.activeTraitCount).toBe(2)
    expect(snap.emergence.provenance[0]?.episodeIds.length).toBeGreaterThanOrEqual(5)
    expect(snap.traitChanges.appliedCount).toBeGreaterThanOrEqual(2)
    expect(snap.effectiveTraits.some((t) => t.source === 'runtime' && t.traitId === 'pathfinder')).toBe(true)

    const events = drainLearningEvents(learning)
    expect(events.some((e) => e.type === 'episodeRecorded')).toBe(true)
    expect(events.some((e) => e.type === 'actionStatsUpdated')).toBe(true)
    expect(events.some((e) => e.type === 'practiceGainApplied')).toBe(true)
    expect(events.some((e) => e.type === 'allianceChanged' && e.transition === 'formed')).toBe(true)
    expect(events.some((e) => e.type === 'traitDrifted')).toBe(true)
    expect(events.some((e) => e.type === 'emergenceTransition' && e.episodeIds.length >= 5)).toBe(true)

    // Serialize/restore round-trip preserves full snapshot
    const serialized = serializeAgentLearning(learning)
    const restored = restoreAgentLearning(JSON.parse(JSON.stringify(serialized)), baseConfig)
    expect(snapshotAgentLearning(restored)).toEqual(snap)

    // Tampered serialized emergence and runtime trait changes are rejected
    expect(() =>
      restoreAgentLearning(
        {
          ...serialized,
          emergence: { ...serialized.emergence, totalIntensityDelta: Number.NaN },
        },
        baseConfig,
      ),
    ).toThrow(RangeError)
    expect(() =>
      restoreAgentLearning(
        {
          ...serialized,
          emergence: { ...serialized.emergence, totalActivations: serialized.emergence.totalActivations + 1 },
        },
        baseConfig,
      ),
    ).toThrow(RangeError)
    expect(() =>
      restoreAgentLearning(
        {
          ...serialized,
          emergence: {
            ...serialized.emergence,
            rules: serialized.emergence.rules.map((r, i) =>
              i === 0 ? { ...r, status: 'invalid' as 'active' } : r,
            ),
          },
        },
        baseConfig,
      ),
    ).toThrow(RangeError)
    expect(() =>
      restoreAgentLearning(
        {
          ...serialized,
          traitChanges: {
            ...serialized.traitChanges,
            intensityDeltas: { ...serialized.traitChanges.intensityDeltas, curiosity: 2 },
          },
        },
        baseConfig,
      ),
    ).toThrow(RangeError)

    // Decay advances cleanly and preserves untouched base template
    stepLearningDecay(learning, 600)
    expect(baseConfig.template).toEqual(originalTemplateCopy)
    expect(baseConfig.capabilities).toEqual(originalCapabilitiesCopy)

    // Restart with same run ID is rejected
    expect(() => restartAgentLearning(learning, run1)).toThrow(/fresh run ID/)

    // Restart with new run ID clears ALL learned values, memories, alliances, practice gains, drift, and emergent traits
    const restarted = restartAgentLearning(learning, run2)
    const resetSnap = snapshotAgentLearning(restarted)
    expect(resetSnap.runId).toBe(run2)
    expect(resetSnap.originalTemplate).toEqual(originalTemplateCopy)
    expect(restarted.baseConfig).toBe(baseConfig)
    expect(resetSnap.episodicMemory.count).toBe(0)
    expect(resetSnap.episodicMemory.totalRecorded).toBe(0)
    expect(resetSnap.actionStats.contextCount).toBe(0)
    expect(resetSnap.actionStats.totalUpdates).toBe(0)
    expect(resetSnap.practice.totalGain).toBe(0)
    expect(resetSnap.practice.effectiveCapabilities).toEqual(originalCapabilitiesCopy)
    expect(resetSnap.alliances.relationCount).toBe(0)
    expect(resetSnap.alliances.activeAllyCount).toBe(0)
    expect(resetSnap.traitChanges.appliedCount).toBe(0)
    expect(resetSnap.traitChanges.intensityDeltas).toEqual({})
    expect(resetSnap.traitDrift.totalChanges).toBe(0)
    expect(resetSnap.emergence.activeTraitCount).toBe(0)
    expect(resetSnap.emergence.everActivatedTraitCount).toBe(0)
    expect(resetSnap.emergence.provenance).toEqual([])
    expect(resetSnap.effectiveTraits.every((t) => t.source === 'configured' && t.runtimeDelta === 0)).toBe(true)

    const resetEvents = drainLearningEvents(restarted)
    expect(resetEvents).toHaveLength(1)
    expect(resetEvents[0]?.type).toBe('learningReset')
  })
})
