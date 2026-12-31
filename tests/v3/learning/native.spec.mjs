import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Resolve extensionless relative TypeScript imports and provide minimal schema
// validators strictly for testing dependency-free core logic under Node v26
// without installed node_modules (zod). Full Zod contract checks run in Vitest.
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const stubSchemaUrl = 'data:text/javascript,' + encodeURIComponent(`
  const contentId = /^[a-z][a-z0-9_-]*$/
  const agentId = /^agent:[a-z][a-z0-9_-]{0,47}$/
  const runId = /^run:[a-zA-Z0-9_-]{1,64}$/
  const objectId = /^object:[a-z][a-z0-9_-]{0,47}$/
  const makeSchema = (re, name) => ({
    parse(v) {
      if (typeof v !== 'string' || !re.test(v)) throw new Error('Invalid ' + name + ': ' + String(v))
      return v
    },
    safeParse(v) {
      return typeof v === 'string' && re.test(v) ? { success: true, data: v } : { success: false }
    },
  })
  export const LIMITS = Object.freeze({
    configBytes: 256 * 1024, replayBytes: 4 * 1024 * 1024, messageBytes: 5 * 1024 * 1024,
    commands: 8192, checkpoints: 128, replayTicks: 108000,
    agents: 10, objects: 256, actions: 64, traits: 64, objectives: 16,
    observations: 64, frameEvents: 256, worldExtent: 16384, tick: 2147483647,
  })
  export const ContentIdSchema = makeSchema(contentId, 'ContentId')
  export const AgentIdSchema = makeSchema(agentId, 'AgentId')
  export const RunIdSchema = makeSchema(runId, 'RunId')
  export const ObjectIdSchema = makeSchema(objectId, 'ObjectId')
  export const CharacterTemplateSchema = { parse: (v) => Object.freeze(JSON.parse(JSON.stringify(v))) }
  export const TraitDefinitionSchema = {
    parse(v) {
      if (!v || typeof v !== 'object' || !contentId.test(v.id)) throw new Error('Invalid TraitDefinition')
      return Object.freeze(JSON.parse(JSON.stringify(v)))
    },
    safeParse(v) {
      if (!v || typeof v !== 'object' || !contentId.test(v.id)) return { success: false, error: { issues: [{ path: [], message: 'Invalid trait' }] } }
      return { success: true, data: Object.freeze(JSON.parse(JSON.stringify(v))) }
    },
  }
`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@traitverse/schema/index') {
      return { url: stubSchemaUrl, shortCircuit: true }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentDir = dirname(fileURLToPath(context.parentURL))
      const base = resolve(parentDir, specifier)
      if (!existsSync(base) && existsSync(base + '.ts')) {
        return { url: pathToFileURL(base + '.ts').href, shortCircuit: true }
      }
      if (existsSync(resolve(base, 'index.ts'))) {
        return { url: pathToFileURL(resolve(base, 'index.ts')).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})

const evolution = await import('../../../packages/core/src/evolution/index.ts')
const strategy = await import('../../../packages/core/src/learning/strategy-memory.ts')
const ingestion = await import('../../../packages/core/src/learning/evidence-ingestion.ts')
const actionStats = await import('../../../packages/core/src/learning/action-stats.ts')
const practiceAndDrift = await import('../../../packages/core/src/learning/practice-and-drift.ts')
const emergenceRuntime = await import('../../../packages/core/src/learning/emergence-runtime.ts')
const episodic = await import('../../../packages/core/src/memory/episodic/store.ts')
const personality = await import('../../../packages/core/src/personality/index.ts')
const policyInterface = await import('../../../packages/core/src/learning/policies/interface.ts')
const policyTabularQ = await import('../../../packages/core/src/learning/policies/tabular-q.ts')
const policyMetadata = await import('../../../packages/core/src/learning/policies/metadata.ts')
const learningStore = await import('../../../packages/core/src/learning/store.ts')
const policyEncoding = await import('../../../packages/core/src/learning/policies/encoding.ts')
const policyTypes = await import('../../../packages/core/src/learning/policies/types.ts')

const shippedRegistry = JSON.parse(
  readFileSync(resolve(rootDir, 'content/emergence/registry.json'), 'utf8'),
)

const adaTemplate = {
  id: 'ada',
  name: 'Ada',
  color: '#0072b2',
  traits: [
    { traitId: 'discipline', intensity: 0.6 },
    { traitId: 'curiosity', intensity: 0.4 },
  ],
}
const baseTraits = [
  {
    id: 'discipline',
    name: 'Discipline',
    description: 'Planning focus',
    color: '#0f766e',
    modifiers: [
      { dimension: 'planning', value: 0.8 },
      { dimension: 'curiosity', value: -0.5 },
    ],
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    description: 'Exploration focus',
    color: '#0284c7',
    modifiers: [
      { dimension: 'curiosity', value: 0.8 },
      { dimension: 'planning', value: -0.5 },
    ],
  },
]

function makeRuntimeConfig() {
  const base = personality.createPersonalityConfig({
    template: adaTemplate,
    catalog: baseTraits,
    budgetMode: { mode: 'unrestricted' },
  })
  const extendedCatalog = [...base.catalog, ...shippedRegistry.traits]
  const runtime = personality.createPersonalityConfig({
    template: adaTemplate,
    catalog: extendedCatalog,
    budgetMode: { mode: 'unrestricted' },
  })
  return { base, runtime }
}

function runPacingScenario(mode, totalTicks, emitAtTick) {
  const { runtime } = makeRuntimeConfig()
  const profile = evolution.getEvolutionPacingProfile(mode)
  const memory = episodic.createEpisodicMemory('agent:ada', 'run:pace-test')
  const state = emergenceRuntime.createEmergenceRuntimeState(shippedRegistry, { pacing: profile })
  let traitChanges = personality.createEmptyRuntimeTraitChanges()
  const transitions = []
  let firstActivationTick = null

  for (let tick = 1; tick <= totalTicks; tick++) {
    episodic.decayEpisodicMemory(memory, tick)
    const batch = emitAtTick(tick)
    for (const input of batch) {
      episodic.recordEpisode(memory, { tick, ...input })
    }
    const evaluated = emergenceRuntime.evaluateEmergence(state, memory, tick, runtime, traitChanges)
    traitChanges = evaluated.nextTraitChanges
    for (const prov of evaluated.transitions) {
      if (firstActivationTick === null && prov.transition === 'activated') {
        firstActivationTick = tick
      }
      transitions.push(prov)
    }
  }
  return {
    mode,
    firstActivationTick,
    transitions,
    activeIntensity: emergenceRuntime.snapshotEmergence(state, totalTicks).rules
      .find((r) => r.ruleId === 'emerge-pathfinder')?.activeIntensity ?? 0,
    totalActivations: state.totalActivations,
    totalIntensityDelta: state.totalIntensityDelta,
    everActivated: [...state.everActivatedTraits],
    traitChanges,
    state,
    memory,
  }
}

test('evolution pacing enforces disabled=0 and documented slow < standard < accelerated rates', () => {
  const summary = evolution.computePacingRelativeRateSummary()
  assert.deepEqual(summary.map((s) => s.mode), ['disabled', 'slow', 'standard', 'accelerated'])
  assert.deepEqual(summary.map((s) => s.relativeRate), [0, 0.5, 1, 1.5])
  assert.throws(() => evolution.resolveEvolutionPacingConfig('turbo'), RangeError)
  assert.throws(() => evolution.resolveEvolutionPacingConfig({ mode: 'standard', minElapsedTick: -1 }), RangeError)
  assert.throws(() => evolution.resolveEvolutionPacingConfig({ mode: 'accelerated', requireMeaningfulEvidence: false }), RangeError)
  assert.throws(() => evolution.resolveEvolutionPacingConfig({ mode: 'standard', requireMeaningfulEvidence: false }), RangeError)
  assert.throws(() => evolution.resolveEvolutionPacingConfig({ mode: 'slow', requireMeaningfulEvidence: false }), RangeError)
  for (const mode of evolution.EVOLUTION_PACING_MODES) {
    assert.equal(evolution.getEvolutionPacingProfile(mode).requireMeaningfulEvidence, true)
  }

  const meaningfulDiscovery = (tick) =>
    tick % 60 === 10
      ? [{
          kind: 'discovery',
          outcome: 'success',
          actionId: 'explore',
          reward: 0.85,
          salience: 0.8,
          confidence: 1,
          tags: ['exploration', 'shortcut'],
          evidenceRef: { eventSequence: tick },
        }]
      : []

  const disabled = runPacingScenario('disabled', 2400, meaningfulDiscovery)
  const slow = runPacingScenario('slow', 2400, meaningfulDiscovery)
  const standard = runPacingScenario('standard', 2400, meaningfulDiscovery)
  const accelerated = runPacingScenario('accelerated', 2400, meaningfulDiscovery)

  assert.equal(disabled.totalActivations, 0)
  assert.equal(disabled.totalIntensityDelta, 0)
  assert.deepEqual(disabled.everActivated, [])

  assert.ok(accelerated.firstActivationTick !== null && accelerated.firstActivationTick < standard.firstActivationTick)
  assert.ok(standard.firstActivationTick !== null && standard.firstActivationTick < slow.firstActivationTick)
  assert.ok(slow.firstActivationTick >= 900, `slow activated too early: ${slow.firstActivationTick}`)
  assert.ok(standard.firstActivationTick >= 360, `standard activated too early: ${standard.firstActivationTick}`)
  assert.ok(accelerated.firstActivationTick >= 60, `accelerated activated too early: ${accelerated.firstActivationTick}`)
  assert.ok(slow.transitions[0].delta < standard.transitions[0].delta)
  assert.ok(standard.transitions[0].delta < accelerated.transitions[0].delta)
  assert.ok(slow.activeIntensity <= 0.24 + 1e-12)
  assert.ok(standard.activeIntensity <= 0.32 + 1e-12)
  assert.ok(accelerated.activeIntensity <= 0.32 + 1e-12)
  console.info('Pacing comparison (2400t meaningful discovery/60t):', {
    disabled: { firstActivationTick: disabled.firstActivationTick, activations: disabled.totalActivations, intensity: disabled.activeIntensity },
    slow: { firstActivationTick: slow.firstActivationTick, activations: slow.totalActivations, intensity: slow.activeIntensity },
    standard: { firstActivationTick: standard.firstActivationTick, activations: standard.totalActivations, intensity: standard.activeIntensity },
    accelerated: { firstActivationTick: accelerated.firstActivationTick, activations: accelerated.totalActivations, intensity: accelerated.activeIntensity },
  })
})

test('all enabled pacing modes suppress routine short-run walk and rest loops while baseline unpaced reproduced rapid evolution', () => {
  const routineWalk = (tick) =>
    (tick - 1) % 6 === 0
      ? [{
          kind: 'actionOutcome',
          outcome: 'success',
          actionId: 'walk',
          reward: 0.2,
          salience: 0.5,
          confidence: 1,
          tags: ['route', 'solo'],
          evidenceRef: { eventSequence: tick },
        }]
      : []
  const routineRest = (tick) =>
    (tick - 1) % 12 === 0
      ? [{
          kind: 'rest',
          outcome: 'success',
          actionId: 'rest',
          reward: 0.3,
          salience: 0.5,
          confidence: 1,
          tags: ['rest', 'recovery', 'caution'],
          evidenceRef: { eventSequence: tick },
        }]
      : []

  // Re-run unpaced directly via null pacing to reproduce baseline rapid evolution
  const { runtime } = makeRuntimeConfig()
  const mem = episodic.createEpisodicMemory('agent:ada', 'run:baseline')
  const rt = emergenceRuntime.createEmergenceRuntimeState(shippedRegistry, { pacing: null })
  let tc = personality.createEmptyRuntimeTraitChanges()
  let baselineFirstTick = null
  for (let tick = 1; tick <= 390; tick++) {
    episodic.decayEpisodicMemory(mem, tick)
    for (const input of routineWalk(tick)) episodic.recordEpisode(mem, { tick, ...input })
    const res = emergenceRuntime.evaluateEmergence(rt, mem, tick, runtime, tc)
    tc = res.nextTraitChanges
    if (baselineFirstTick === null && res.transitions.length > 0) baselineFirstTick = tick
  }
  assert.equal(baselineFirstTick, 61)
  assert.equal(rt.everActivatedTraits.size, 2)
  assert.equal(rt.totalActivations, 5)
  assert.ok(Math.abs(rt.totalIntensityDelta - 0.4) < 1e-9)

  // Verify disabled, slow, standard, and accelerated all block routine walk-only and rest-only loops over 1800 ticks
  for (const mode of evolution.EVOLUTION_PACING_MODES) {
    const walkRes = runPacingScenario(mode, 1800, routineWalk)
    const restRes = runPacingScenario(mode, 1800, routineRest)
    assert.equal(walkRes.totalActivations, 0, `${mode} should block routine walk-only evolution`)
    assert.equal(restRes.totalActivations, 0, `${mode} should block routine rest-only evolution`)
  }
})

test('emergence prevents consumed episode re-activation, bounds consumed IDs, and distinguishes layers on restart', () => {
  const { base, runtime } = makeRuntimeConfig()
  const mem = episodic.createEpisodicMemory('agent:ada', 'run:reentry')
  const rt = emergenceRuntime.createEmergenceRuntimeState(shippedRegistry, {
    pacing: evolution.getEvolutionPacingProfile('accelerated'),
    maxConsumedEpisodeIds: 4,
  })
  let tc = personality.createEmptyRuntimeTraitChanges()
  for (const tick of [10, 25, 40, 55, 70]) {
    episodic.recordEpisode(mem, {
      tick,
      kind: 'discovery',
      outcome: 'success',
      actionId: 'explore',
      reward: 0.9,
      salience: 0.9,
      confidence: 1,
      tags: ['exploration'],
      evidenceRef: { eventSequence: tick },
    })
  }
  const first = emergenceRuntime.evaluateEmergence(rt, mem, 70, runtime, tc)
  tc = first.nextTraitChanges
  assert.equal(first.transitions.length, 1)
  assert.equal(rt.rules.get('emerge-pathfinder').consumedEpisodeIds.size, 4)

  // Even a provenance limit smaller than the threshold cannot make old
  // entries fresh. This must hold on re-evaluation and after a JSON restore.
  const copy = emergenceRuntime.restoreEmergenceRuntimeState(
    JSON.parse(JSON.stringify(emergenceRuntime.serializeEmergenceRuntimeState(rt))), shippedRegistry,
  )
  assert.equal(copy.maxConsumedEpisodeIds, 4)
  assert.equal(copy.pacing.mode, 'accelerated')
  emergenceRuntime.evaluateEmergence(copy, mem, 71, runtime, tc)
  assert.equal(copy.rules.get('emerge-pathfinder').latestProgress.freshEpisodeCount, 0)

  // Deactivate after decay falls strictly below deactivationThreshold (1.2)
  const dec = emergenceRuntime.evaluateEmergence(rt, mem, 400, runtime, tc)
  tc = dec.nextTraitChanges
  assert.ok(dec.transitions.some((t) => t.transition === 'deactivated'))

  // Consumed IDs inside evidenceWindowTicks (480) cannot re-activate without fresh evidence
  const replayCheck = emergenceRuntime.evaluateEmergence(rt, mem, 460, runtime, tc)
  assert.equal(replayCheck.transitions.length, 0)

  // Verify base authored config untouched
  assert.equal(base.assignments.find((a) => a.traitId === 'discipline').intensity, 0.6)
  assert.equal(base.catalog.length, 2)
})

test('contextual action values support similarity transfer and family transfer without mixing opposite contexts', () => {
  const state = actionStats.createActionStatsState({
    alphaSchedule: 'constant',
    baseAlpha: 0.3,
    maxStepDelta: 0.3,
  })
  for (let t = 1; t <= 5; t++) {
    actionStats.updateActionContextStats(state, {
      tick: t * 10,
      actionId: 'solve_north_puzzle',
      contextKey: 'solve_north_puzzle|target:puzzle|energy:high|crowded:0',
      outcome: 'success',
      reward: 0.9,
    })
    actionStats.updateActionContextStats(state, {
      tick: t * 10,
      actionId: 'walk',
      contextKey: 'walk|clear',
      outcome: 'success',
      reward: 0.8,
    })
    actionStats.updateActionContextStats(state, {
      tick: t * 10,
      actionId: 'walk',
      contextKey: 'walk|blocked',
      outcome: 'failure',
      reward: -0.8,
    })
  }

  // Opposite contexts stay distinct
  const clearSim = actionStats.computeContextSimilarity('walk', 'walk|clear', 'walk', 'walk|blocked')
  assert.equal(clearSim, 0)
  assert.ok(actionStats.getActionValueEstimate(state, 'walk', 'walk|clear', 60).value > 0)
  assert.ok(actionStats.getActionValueEstimate(state, 'walk', 'walk|blocked', 60).value < 0)

  // Similar context transfers positively with discount
  const simEst = actionStats.getContextualActionValueEstimate(
    state,
    'solve_north_puzzle',
    'solve_north_puzzle|target:puzzle|energy:medium|crowded:0',
    60,
  )
  assert.equal(simEst.source, 'similarContext')
  assert.ok(simEst.value > 0 && simEst.value < actionStats.getActionValueEstimate(state, 'solve_north_puzzle', 'solve_north_puzzle|target:puzzle|energy:high|crowded:0', 60).value)

  // Unseen related action in same family transfers attenuated knowledge across both key formats
  const famEst = actionStats.getContextualActionValueEstimate(
    state,
    'solve_south_puzzle',
    'solve_south_puzzle|target:puzzle|energy:high|crowded:0',
    60,
  )
  assert.equal(famEst.source, 'familyTransfer')
  assert.ok(famEst.value > 0)
  const posEst = actionStats.getContextualActionValueEstimate(
    state,
    'solve_west_puzzle',
    'solve_west_puzzle|puzzle|high',
    60,
  )
  assert.equal(posEst.source, 'familyTransfer')
  assert.ok(posEst.value > 0)

  // Contextual aggregate fallback must not bleed opposing blockage state into unseen context
  const blockedOnly = actionStats.createActionStatsState({
    alphaSchedule: 'constant',
    baseAlpha: 0.3,
    maxStepDelta: 0.3,
  })
  actionStats.updateActionContextStats(blockedOnly, {
    tick: 10,
    actionId: 'walk',
    contextKey: 'walk|blocked',
    outcome: 'failure',
    reward: -0.9,
  })
  const clearFromBlockedOnly = actionStats.getContextualActionValueEstimate(
    blockedOnly,
    'walk',
    'walk|clear',
    15,
  )
  assert.equal(clearFromBlockedOnly.source, 'prior')
  assert.equal(clearFromBlockedOnly.value, 0)
})

test('strategy memory separates successful/unsuccessful buckets, enforces deterministic eviction, transfers, and reconsiders after failures', () => {
  const mem = strategy.createStrategyMemoryState({
    maxSuccessfulStrategies: 2,
    maxUnsuccessfulStrategies: 2,
    maxTotalStrategies: 4,
    baseBackoffTicks: 20,
    maxBackoffTicks: 100,
    persistentFailureThreshold: 3,
    failureStaleTicks: 200,
  })

  // Record 3 successful strategies -> evicts lowest/oldest deterministically while preserving unsuccessful bucket
  strategy.recordStrategyOutcome(mem, {
    tick: 10, actionId: 'solve_a', contextKey: 'solve_a|target:puzzle|energy:high',
    outcome: 'success', reward: 0.9, episodeId: 'ep:1', tags: ['puzzle', 'planning'],
  })
  strategy.recordStrategyOutcome(mem, {
    tick: 20, actionId: 'solve_b', contextKey: 'solve_b|target:puzzle|energy:high',
    outcome: 'success', reward: 0.9, episodeId: 'ep:2', tags: ['puzzle', 'planning'],
  })
  const failRes = strategy.recordStrategyOutcome(mem, {
    tick: 25, actionId: 'solve_bad', contextKey: 'solve_bad|target:puzzle|energy:low|blocked:1',
    outcome: 'failure', reward: -0.8, episodeId: 'ep:3', subjectId: 'object:gate_a',
    failureReason: 'stuck', tags: ['puzzle'],
  })
  assert.equal(failRes.reconsiderationStatus, 'backoff')

  const third = strategy.recordStrategyOutcome(mem, {
    tick: 30, actionId: 'solve_c', contextKey: 'solve_c|target:puzzle|energy:high',
    outcome: 'success', reward: 0.9, episodeId: 'ep:4', tags: ['puzzle', 'planning'],
  })
  assert.equal(third.evictedKeys.length, 1)
  assert.equal(third.evictedKeys[0], 'solve_a::solve_a|target:puzzle|energy:high')

  // Unsuccessful strategy must survive successful-bucket churn
  const snap = strategy.snapshotStrategyMemory(mem, 30)
  assert.equal(snap.successfulCount, 2)
  assert.equal(snap.unsuccessfulCount, 1)

  // Transient failure backoff lifts on expiry or context change or new evidence
  const hold = strategy.evaluateReconsideration(mem, failRes.record.strategyKey, 28)
  assert.equal(hold.status, 'backoff')
  assert.equal(hold.allowRetry, false)
  const changedCtx = strategy.evaluateReconsideration(
    mem,
    failRes.record.strategyKey,
    28,
    strategy.extractProblemSignature({ actionId: 'solve_bad', contextKey: 'solve_bad|target:puzzle|energy:high|blocked:0' }),
  )
  assert.equal(changedCtx.status, 'reconsiderReady')
  assert.equal(changedCtx.reason, 'contextChanged')

  // Unrelated subject sharing a generic tag must not invalidate gate_a's failure hold
  const otherGate = strategy.invalidateFailedStrategiesForEvidence(mem, {
    tick: 28,
    reason: 'obstacleCleared',
    subjectId: 'object:gate_other',
    tags: ['puzzle'],
  })
  assert.deepEqual(otherGate, [])
  assert.equal(strategy.evaluateReconsideration(mem, failRes.record.strategyKey, 28).allowRetry, false)

  const invalidated = strategy.invalidateFailedStrategiesForEvidence(mem, {
    tick: 29,
    reason: 'obstacleCleared',
    subjectId: 'object:gate_a',
  })
  assert.deepEqual(invalidated, [failRes.record.strategyKey])
  assert.equal(strategy.evaluateReconsideration(mem, failRes.record.strategyKey, 29).allowRetry, true)

  // Cross-problem transfer recommends successful and warns against unsuccessful
  const target = strategy.extractProblemSignature({
    actionId: 'solve_d', contextKey: 'solve_d|target:puzzle|energy:high', tags: ['puzzle'],
  })
  const suggestions = strategy.suggestTransferredStrategies(mem, target, 35)
  assert.ok(suggestions.recommended.length >= 1)
  assert.ok(suggestions.avoid.length >= 1)
  assert.equal(suggestions.avoid[0].failureReasons[0], 'stuck')

  // Serialize / restore round-trip and tamper rejection
  const serialized = strategy.serializeStrategyMemory(mem)
  const restored = strategy.restoreStrategyMemory(JSON.parse(JSON.stringify(serialized)))
  assert.deepEqual(strategy.snapshotStrategyMemory(restored, 35), strategy.snapshotStrategyMemory(mem, 35))
  assert.throws(() => strategy.restoreStrategyMemory({ ...serialized, evictedStrategies: null }), RangeError)
  assert.throws(() => strategy.restoreStrategyMemory({ ...serialized, config: 'bad' }), RangeError)
  assert.throws(() => strategy.restoreStrategyMemory({
    ...serialized,
    strategies: serialized.strategies.map((item, i) =>
      i === 0 ? { ...item, reconsideration: { ...item.reconsideration, lastInvalidationReason: 'bogus' } } : item,
    ),
  }), RangeError)
  assert.throws(() => strategy.restoreStrategyMemory({
    ...serialized,
    strategies: serialized.strategies.map((item, i) =>
      i === 0 ? { ...item, signature: { ...item.signature, energyBucket: 'ultra' } } : item,
    ),
  }), RangeError)
  assert.throws(() => strategy.restoreStrategyMemory({
    ...serialized,
    strategies: serialized.strategies.map((item, i) =>
      i === 0 ? { ...item, evidenceEpisodeIds: [123] } : item,
    ),
  }), RangeError)
  assert.throws(() => strategy.restoreStrategyMemory(JSON.parse('{"__proto__":{"x":1}}')))
})

test('observed evidence ingestion rejects invalid/self/future/duplicate evidence and weights hops/trust', () => {
  const state = ingestion.createEvidenceIngestionState({
    maxDedupKeys: 2,
    maxProvenanceEntries: 2,
    maxAgeTicks: 100,
    maxHops: 2,
  })
  assert.equal(ingestion.ingestEvidence(state, {
    tick: 10, observedTick: 12, source: 'sight', eventType: 'observation', selfAgentId: 'agent:ada', rawConfidence: 1,
  }).rejectionReason, 'futureTick')
  assert.equal(ingestion.ingestEvidence(state, {
    tick: 10, observedTick: 9, source: 'report', reporterId: 'agent:ada', eventType: 'observation', selfAgentId: 'agent:ada', rawConfidence: 1,
  }).rejectionReason, 'selfReport')
  assert.equal(ingestion.ingestEvidence(state, {
    tick: 10, observedTick: 9, source: 'report', reporterId: 'agent:sol', eventType: 'observation', selfAgentId: 'agent:ada', rawConfidence: 1, hops: 3,
  }).rejectionReason, 'maxHopsExceeded')

  const ok = ingestion.ingestEvidence(state, {
    tick: 20, observedTick: 18, source: 'report', reporterId: 'agent:sol', subjectId: 'object:gate',
    eventType: 'obstacleCleared', selfAgentId: 'agent:ada', rawConfidence: 1, trust: 0.8, hops: 1,
  })
  assert.equal(ok.accepted, true)
  assert.equal(ok.record.shouldInvalidateFailures, true)
  assert.ok(Math.abs(ok.record.effectiveConfidence - (1 * 0.8 * 0.8 * 0.85)) < 1e-12)

  // Duplicate rejected
  const dup = ingestion.ingestEvidence(state, {
    tick: 21, observedTick: 18, source: 'report', reporterId: 'agent:sol', subjectId: 'object:gate',
    eventType: 'obstacleCleared', selfAgentId: 'agent:ada', rawConfidence: 1, trust: 0.8, hops: 1,
  })
  assert.equal(dup.deduplicated, true)

  // Bounded dedup ring evicts oldest FIFO
  ingestion.ingestEvidence(state, {
    tick: 22, observedTick: 22, source: 'sight', subjectId: 'object:a', eventType: 'discovery', selfAgentId: 'agent:ada', rawConfidence: 0.9,
  })
  ingestion.ingestEvidence(state, {
    tick: 23, observedTick: 23, source: 'sight', subjectId: 'object:b', eventType: 'discovery', selfAgentId: 'agent:ada', rawConfidence: 0.9,
  })
  assert.equal(state.dedupKeys.length, 2)
  assert.equal(state.provenance.length, 2)

  const ser = ingestion.serializeEvidenceIngestion(state)
  const rest = ingestion.restoreEvidenceIngestion(JSON.parse(JSON.stringify(ser)))
  assert.deepEqual(ingestion.snapshotEvidenceIngestion(rest, 23), ingestion.snapshotEvidenceIngestion(state, 23))
  assert.throws(() => ingestion.restoreEvidenceIngestion({ ...ser, config: 'bad' }), RangeError)
  assert.throws(() => ingestion.restoreEvidenceIngestion({ ...ser, dedupKeys: [42] }), RangeError)
  assert.throws(() => ingestion.restoreEvidenceIngestion({
    ...ser,
    provenance: ser.provenance.map((item, i) => i === 0 ? { ...item, invalidationReason: 'bogus' } : item),
  }), RangeError)
})

test('practice and trait drift enforce pacing modes and prevent cross-cycle duplicate episode inflation', () => {
  const { base, runtime } = makeRuntimeConfig()
  const baseCapCopy = JSON.parse(JSON.stringify(base.capabilities))

  const pDisabled = practiceAndDrift.createPracticeState({}, evolution.getEvolutionPacingProfile('disabled'))
  const pSlow = practiceAndDrift.createPracticeState({}, evolution.getEvolutionPacingProfile('slow'))
  const pStd = practiceAndDrift.createPracticeState({}, evolution.getEvolutionPacingProfile('standard'))
  const pAcc = practiceAndDrift.createPracticeState({}, evolution.getEvolutionPacingProfile('accelerated'))

  const dRes = practiceAndDrift.applyPracticeGain(pDisabled, base.capabilities, { tick: 10, capability: 'moveSpeed', outcome: 'success' })
  assert.equal(dRes.applied, false)
  assert.equal(dRes.blockedReason, 'disabled')
  const sRes = practiceAndDrift.applyPracticeGain(pSlow, base.capabilities, { tick: 10, capability: 'moveSpeed', outcome: 'success' })
  const mRes = practiceAndDrift.applyPracticeGain(pStd, base.capabilities, { tick: 10, capability: 'moveSpeed', outcome: 'success' })
  const aRes = practiceAndDrift.applyPracticeGain(pAcc, base.capabilities, { tick: 10, capability: 'moveSpeed', outcome: 'success' })
  assert.ok(sRes.delta > 0 && sRes.delta < mRes.delta && mRes.delta < aRes.delta)
  assert.deepEqual(base.capabilities, baseCapCopy)

  // Trait drift duplicate episode ID cannot be re-submitted after buffer clears
  const drift = practiceAndDrift.createTraitDriftState({
    minEvidenceCount: 2, minDistinctTicks: 2, minSpanTicks: 10, driftThreshold: 0.5, cooldownTicks: 0,
  })
  let tc = personality.createEmptyRuntimeTraitChanges()
  const e1 = practiceAndDrift.recordTraitEvidence(drift, { traitId: 'curiosity', tick: 10, signedStrength: 0.5, episodeId: 'ep:1', reason: 'r' }, runtime, tc)
  tc = e1.nextTraitChanges
  const e2 = practiceAndDrift.recordTraitEvidence(drift, { traitId: 'curiosity', tick: 30, signedStrength: 0.5, episodeId: 'ep:2', reason: 'r' }, runtime, tc)
  tc = e2.nextTraitChanges
  assert.equal(e2.applied, true)
  const replay = practiceAndDrift.recordTraitEvidence(drift, { traitId: 'curiosity', tick: 50, signedStrength: 0.5, episodeId: 'ep:1', reason: 'dup' }, runtime, tc)
  assert.equal(replay.applied, false)
  assert.equal(drift.traits.get('curiosity').buffer.length, 0)
})

test('bounded policy history and shared policy registry preserve offline heuristic default', () => {
  const history = policyInterface.createBoundedPolicyHistory(2)
  history.record({
    tick: 1, agentId: 'agent:ada', policyId: 'heuristic-utility', policyVersion: '1.0.0',
    stateKey: null, selectedActionId: 'walk', selectedActionClass: null,
    usedPolicy: false, usedFallback: false, stateSeen: false,
  })
  history.record({
    tick: 2, agentId: 'agent:ada', policyId: 'heuristic-utility', policyVersion: '1.0.0',
    stateKey: null, selectedActionId: 'wait', selectedActionClass: null,
    usedPolicy: false, usedFallback: false, stateSeen: false,
  })
  history.record({
    tick: 3, agentId: 'agent:ada', policyId: 'heuristic-utility', policyVersion: '1.0.0',
    stateKey: null, selectedActionId: 'explore', selectedActionClass: null,
    usedPolicy: false, usedFallback: false, stateSeen: false,
  })
  const snap = history.snapshot()
  assert.equal(snap.count, 2)
  assert.equal(snap.totalRecorded, 3)
  assert.equal(snap.evictedEntries, 1)
  assert.deepEqual(snap.entries.map((e) => e.sequence), [2, 3])
  assert.throws(() => policyInterface.createBoundedPolicyHistory(0), RangeError)
  assert.throws(() => policyInterface.createBoundedPolicyHistory(1000), RangeError)

  const registry = policyInterface.createPolicyRegistry({ maxPolicies: 2 })
  const fallback = registry.resolve('missing@1.0.0')
  assert.equal(fallback.isHeuristicDefault, true)
  assert.equal(fallback.toHook(), undefined)

  // Seed disjointness check via metadata module
  assert.equal(policyMetadata.checkSeedDisjointness([1, 2], [3, 4]).disjoint, true)
  assert.throws(() => policyMetadata.assertDisjointSeedSets([1, 2], [2, 3]), /disjoint/i)
  assert.equal(policyTabularQ.hashSeedSet([1, 2]).length, 8)
})

test('AgentLearningState end-to-end: pacing, evidence invalidation, transfer, continuation vs restart, and legacy V1 restore', () => {
  const { base } = makeRuntimeConfig()
  const originalTemplateCopy = JSON.parse(JSON.stringify(base.template))
  const originalCapsCopy = JSON.parse(JSON.stringify(base.capabilities))

  const state = learningStore.createAgentLearningState(base, 'run:store-1', {
    config: { evolutionPacing: 'standard' },
  })
  for (let tick = 10; tick <= 550; tick += 60) {
    learningStore.recordLearningEpisode(state, {
      tick,
      kind: 'discovery',
      outcome: 'success',
      actionId: 'explore',
      contextKey: 'explore|target:goal|energy:high',
      reward: 0.85,
      salience: 0.85,
      confidence: 1,
      tags: ['exploration', 'shortcut'],
      evidenceRef: { decisionTick: tick, eventSequence: tick },
    })
  }
  learningStore.recordLearningEpisode(state, {
    tick: 560,
    kind: 'setback',
    outcome: 'failure',
    actionId: 'pass_north_gate',
    contextKey: 'pass_north_gate|target:gate|energy:high|blocked:1',
    subjectId: 'object:gate_north',
    reward: -0.75,
    salience: 0.8,
    failureReason: 'stuck',
    tags: ['gate'],
  })

  const tempState = personality.createTemporaryState({ energy: 0.2, frustration: 0.75 })
  const snap = learningStore.snapshotAgentLearning(state, tempState, 560)
  assert.equal(snap.evolutionPacing, 'standard')
  assert.deepEqual(snap.originalTemplate, originalTemplateCopy)
  assert.deepEqual(snap.temporaryState, tempState)
  assert.ok(snap.practice.totalGain > 0)
  assert.deepEqual(snap.practice.baseCapabilities, originalCapsCopy)
  assert.ok(snap.emergence.activeTraitCount >= 1)
  assert.ok(snap.strategyMemory.successfulCount >= 1)
  assert.ok(snap.strategyMemory.unsuccessfulCount >= 1)

  const before = learningStore.getActionRecommendation(state, {
    actionId: 'pass_north_gate',
    contextKey: 'pass_north_gate|target:gate|energy:high|blocked:1',
    tick: 565,
  })
  assert.equal(before.reconsideration.allowRetry, false)

  const ingested = learningStore.ingestObservedEvidence(state, {
    tick: 566,
    observedTick: 565,
    source: 'report',
    reporterId: 'agent:sol',
    subjectId: 'object:gate_north',
    eventType: 'obstacleCleared',
    rawConfidence: 0.9,
    trust: 0.8,
    hops: 1,
    recordEpisode: true,
    tags: ['gate'],
  })
  assert.equal(ingested.ingestion.accepted, true)
  assert.deepEqual(ingested.invalidatedStrategyKeys, ['pass_north_gate::pass_north_gate|target:gate|energy:high|blocked:1'])
  const after = learningStore.getActionRecommendation(state, {
    actionId: 'pass_north_gate',
    contextKey: 'pass_north_gate|target:gate|energy:high|blocked:1',
    tick: 566,
  })
  assert.equal(after.reconsideration.allowRetry, true)

  // Full JSON continuation retains every accumulated subsystem and pacing mode
  const serialized = JSON.parse(JSON.stringify(learningStore.serializeAgentLearning(state)))
  const restored = learningStore.restoreAgentLearning(serialized, base)
  assert.deepEqual(
    learningStore.snapshotAgentLearning(restored, tempState, 566),
    learningStore.snapshotAgentLearning(state, tempState, 566),
  )

  // Legacy V1 serialized payload (without V3 optional fields) restores cleanly
  const legacyPayload = { ...serialized }
  delete legacyPayload.evolutionPacing
  delete legacyPayload.strategyMemory
  delete legacyPayload.evidenceIngestion
  delete legacyPayload.emergence.pacingMode
  legacyPayload.traitDrift = {
    ...legacyPayload.traitDrift,
    traits: legacyPayload.traitDrift.traits.map(({ consumedEpisodeIds: _c, ...rest }) => rest),
  }
  const legacyRestored = learningStore.restoreAgentLearning(legacyPayload, base)
  assert.equal(legacyRestored.evolutionPacing, null)
  assert.equal(legacyRestored.strategyMemory.strategies.size, 0)
  assert.equal(legacyRestored.evidenceIngestion.ingestedCount, 0)

  // Explicit null evolutionPacing in serialized payload is preserved even when caller supplies a mode override
  const explicitLegacyPayload = { ...legacyPayload, evolutionPacing: null }
  const explicitLegacyRestored = learningStore.restoreAgentLearning(explicitLegacyPayload, base, {
    config: { evolutionPacing: 'standard' },
  })
  assert.equal(explicitLegacyRestored.evolutionPacing, null)
  assert.equal(explicitLegacyRestored.config.evolutionPacing, undefined)
  assert.equal(explicitLegacyRestored.emergence.pacing, null)
  assert.equal(explicitLegacyRestored.practice.pacing, null)
  assert.equal(explicitLegacyRestored.traitDrift.pacing, null)

  // Routine low-value rest with traitEvidence is gated out under accelerated pacing
  const accRoutine = learningStore.createAgentLearningState(base, 'run:acc-routine', {
    config: { evolutionPacing: 'accelerated' },
  })
  for (let tick = 10; tick <= 600; tick += 20) {
    learningStore.recordLearningEpisode(accRoutine, {
      tick,
      kind: 'rest',
      outcome: 'success',
      actionId: 'rest',
      reward: 0.3,
      salience: 0.5,
      confidence: 1,
      tags: ['rest', 'recovery', 'caution'],
      traitEvidence: [{ traitId: 'discipline', signedStrength: 0.5, reason: 'routine-rest' }],
    })
  }
  const accRoutineSnap = learningStore.snapshotAgentLearning(accRoutine, undefined, 600)
  assert.equal(accRoutineSnap.emergence.totalActivations, 0)
  assert.equal(accRoutineSnap.traitDrift.totalChanges, 0)
  assert.equal(accRoutineSnap.traitDrift.traits.length, 0)

  // Independent restart resets all accumulated state while preserving baseConfig identity
  assert.throws(() => learningStore.restartAgentLearning(restored, 'run:store-1'), /fresh run ID/)
  const fresh = learningStore.restartAgentLearning(restored, 'run:store-2')
  assert.equal(fresh.baseConfig, base)
  assert.equal(fresh.evolutionPacing.mode, 'standard')
  const freshSnap = learningStore.snapshotAgentLearning(fresh)
  assert.equal(freshSnap.episodicMemory.count, 0)
  assert.equal(freshSnap.actionStats.contextCount, 0)
  assert.equal(freshSnap.strategyMemory.totalStrategies, 0)
  assert.equal(freshSnap.evidenceIngestion.ingestedCount, 0)
  assert.equal(freshSnap.practice.totalGain, 0)
  assert.equal(freshSnap.emergence.activeTraitCount, 0)
  assert.equal(freshSnap.traitChanges.appliedCount, 0)
  assert.deepEqual(base.template, originalTemplateCopy)
  assert.deepEqual(base.capabilities, originalCapsCopy)
  assert.equal(learningStore.drainLearningEvents(fresh)[0].type, 'learningReset')

  // Disabled pacing via store prevents all progression
  const disabled = learningStore.createAgentLearningState(base, 'run:disabled', {
    config: { evolutionPacing: 'disabled' },
  })
  for (let tick = 10; tick <= 1200; tick += 60) {
    learningStore.recordLearningEpisode(disabled, {
      tick, kind: 'discovery', outcome: 'success', actionId: 'explore',
      reward: 0.9, salience: 0.9, confidence: 1, tags: ['exploration'],
    })
  }
  const dSnap = learningStore.snapshotAgentLearning(disabled)
  assert.equal(dSnap.evolutionPacing, 'disabled')
  assert.equal(dSnap.emergence.totalActivations, 0)
  assert.equal(dSnap.practice.totalGain, 0)
})

test('shared DecisionPolicy interface executes learned tabular-q policy with bounded history and heuristic fallback', () => {
  const zeroFactors = {
    progress: 0, personality: 0, learned: 0, social: 0,
    information: 0, cost: 0, uncertainty: 0, repeatedFailure: 0, noise: 0,
  }
  const seenRecord = {
    tick: 12, agentId: 'agent:ada', observations: [], selected: 'walk',
    alternatives: [
      { feasible: true, actionId: 'walk', utility: 0.7, factors: zeroFactors },
      { feasible: true, actionId: 'explore', utility: 0.3, factors: zeroFactors },
    ],
  }
  const seenEvidence = {
    tick: 12, agentId: 'agent:ada', position: { x: 10, y: 10 }, radius: 1.8,
    stats: { energy: 0.8, morale: 0.5, focus: 0.5, confidence: 0.5 },
    incumbent: 'walk', remainingTicks: 0, proposed: 'walk', lastFailure: null,
    knownObjects: [{ id: 'goal_finish', kind: 'goal', position: { x: 20, y: 10 }, width: 4, height: 4, active: true, actionIds: ['walk'] }],
    options: [
      { id: 'walk', targetId: 'goal_finish', destination: { x: 20, y: 10 }, cooldownUntil: 0, continuing: false, inputs: { kind: 'navigate' } },
      { id: 'explore', targetId: null, destination: { x: 40, y: 20 }, cooldownUntil: 0, continuing: false, inputs: { kind: 'explore' } },
    ],
  }
  const stateKey = policyEncoding.serializeObservationKey(policyEncoding.encodeObservation(seenRecord, seenEvidence))
  const artifact = policyTabularQ.buildSignedPolicyArtifact({
    kind: 'policyArtifact', schemaVersion: 1, algorithm: 'tabular-q-learning',
    policy: { id: policyTypes.TABULAR_Q_POLICY_ID, version: '1.0.0-native', kind: 'tabular-q' },
    observationSchemaVersion: '1.0.0', actionSchemaVersion: '1.0.0', rewardSchemaVersion: '1.0.0',
    rewardConfig: policyTypes.DEFAULT_REWARD_CONFIG,
    hyperparameters: policyTabularQ.createTabularQHyperparameters({ maxStates: 4 }),
    training: {
      trainingSeeds: [1, 2], trainingSeedHash: policyTabularQ.hashSeedSet([1, 2]), rotations: [0],
      scenarioId: 'test', scenarioName: 'Test', episodesPlanned: 2, episodesCompleted: 2, episodesIncomplete: 0,
      totalTicks: 20, maxTicksPerEpisode: 10, maxDecisionUpdates: 10, decisionUpdatesApplied: 2,
      statesDiscovered: 1, stateUpdatesDropped: 0, statesEvicted: 1, evictionPolicy: 'leastVisitedOldest',
      budgetSummary: {
        maxEpisodes: 2, maxTicksPerEpisode: 10, maxDecisionUpdates: 10, maxStates: 4,
        episodesExecuted: 2, ticksExecuted: 20, decisionUpdatesApplied: 2, totalUpdatesBudgetUsed: 0.2,
      },
      convergence: { firstEpisodeMeanReward: 0, lastEpisodeMeanReward: 0.5, finalAbsTdErrorMean: 0.1, rewardHistory: [0, 0.5] },
    },
    qTable: [{ stateKey, actions: [{ action: 'explore', value: 0.9, visits: 2 }], totalVisits: 2 }],
    disclaimer: policyTypes.POLICY_NON_SCIENTIFIC_DISCLAIMER,
  })
  const parsed = policyTabularQ.parsePolicyArtifact(artifact)
  assert.equal(parsed.training.evictionPolicy, 'leastVisitedOldest')
  assert.equal(parsed.training.statesEvicted, 1)

  const learned = policyInterface.createLearnedPolicy(parsed, { maxHistoryEntries: 2 })
  const unseenEvidence = { ...seenEvidence, knownObjects: [], stats: { ...seenEvidence.stats, energy: 0.2 } }
  assert.equal(learned.select(seenRecord, seenEvidence), 'explore')
  assert.equal(learned.select(seenRecord, unseenEvidence), 'walk')
  assert.equal(learned.select(seenRecord, seenEvidence), 'explore')

  const direct = policyTabularQ.createTabularQLearningHook(parsed, { maxHistoryEntries: 1 })
  direct.hook(seenRecord, seenEvidence)
  direct.hook(seenRecord, unseenEvidence)
  assert.deepEqual(direct.history.snapshot().entries.map(entry => entry.sequence), [2])
  assert.equal(direct.history.snapshot().evictedEntries, 1)

  const hSnap = learned.getHistory()
  assert.equal(hSnap.count, 2)
  assert.equal(hSnap.totalRecorded, 3)
  assert.equal(hSnap.evictedEntries, 1)
  assert.deepEqual(hSnap.entries.map((e) => [e.sequence, e.selectedActionId, e.usedPolicy, e.usedFallback]), [
    [2, 'walk', false, true],
    [3, 'explore', true, false],
  ])
  assert.equal(learned.getStats().rngDraws, 0)

  const reg = policyInterface.createPolicyRegistry({ maxPolicies: 2 })
  reg.register(learned)
  assert.equal(reg.resolve('tabular-q-learning@1.0.0-native').isHeuristicDefault, false)
  assert.equal(reg.resolve(null).isHeuristicDefault, true)
  const { checksum: _oldChecksum, ...parsedBody } = parsed
  void _oldChecksum
  const dummy2 = policyInterface.createLearnedPolicy(
    policyTabularQ.buildSignedPolicyArtifact({ ...parsedBody, policy: { ...parsed.policy, version: '2.0.0-native' } }),
  )
  const evRes = reg.register(dummy2)
  assert.equal(evRes.evicted, 'tabular-q-learning@1.0.0-native')
  assert.equal(reg.evictedCount(), 1)
  // Default heuristic is never evicted
  assert.equal(reg.resolve(null).isHeuristicDefault, true)

  // maxPolicies: 1 strictly preserves the bound and rejects registering over the default heuristic
  const defaultOnlyReg = policyInterface.createPolicyRegistry({ maxPolicies: 1 })
  assert.throws(() => defaultOnlyReg.register(dummy2), RangeError)
  assert.equal(defaultOnlyReg.list().length, 1)
  assert.equal(defaultOnlyReg.resolve(null).isHeuristicDefault, true)
})
