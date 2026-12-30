import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, extname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Resolve extensionless relative TypeScript imports inside packages/core/src/
// when running dependency-free under Node's built-in type stripping.
const coreSrcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/core/src')
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(pathToFileURL(coreSrcRoot).href) &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      extname(specifier) === ''
    ) {
      const parentPath = fileURLToPath(context.parentURL)
      const tsCandidate = resolve(dirname(parentPath), `${specifier}.ts`)
      if (existsSync(tsCandidate)) {
        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true }
      }
      const indexCandidate = resolve(dirname(parentPath), specifier, 'index.ts')
      if (existsSync(indexCandidate)) {
        return { url: pathToFileURL(indexCandidate).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEFAULT_INTERNAL_STATE_CONFIG,
  DEFAULT_INTERNAL_STATE_VALUES,
  INTERNAL_STATE_KEYS,
  INTERNAL_STATE_RANGES,
  NEUTRAL_DIMENSIONS,
  applyInternalStateEvent,
  buildInternalStateReport,
  classifyBand,
  computeInternalStateDecisionContribution,
  createInternalStateRuntime,
  deriveInternalStateContextDeltas,
  drainInternalStateSignals,
  evaluateCandidateDecisionContributions,
  fromTemporaryState,
  resetInternalStateRuntime,
  resolvePersonalitySensitivity,
  restoreInternalStates,
  serializeInternalStates,
  snapshotInternalStates,
  stepInternalStateDecay,
  toFeatureStateChange,
  toTemporaryState,
  toTransientState,
} = await import('../../../packages/core/src/internal-states/index.ts')

const runId = 'run:internal-states-native'
const agentId = 'agent:mara'

function assertAllUnit(values) {
  for (const key of INTERNAL_STATE_KEYS) {
    const v = values[key]
    assert.equal(typeof v, 'number', `${key} must be a number`)
    assert.ok(Number.isFinite(v), `${key} must be finite`)
    assert.ok(v >= INTERNAL_STATE_RANGES[key].min && v <= INTERNAL_STATE_RANGES[key].max, `${key}=${v} out of [0,1]`)
    assert.ok(!Object.is(v, -0), `${key} must not be -0`)
  }
}

test('all seven states evolve from attributable events within documented [0, 1] ranges', () => {
  let rt = createInternalStateRuntime({ runId, agentId, characterId: 'mara' })
  assert.deepEqual(rt.values, DEFAULT_INTERNAL_STATE_VALUES)
  assert.equal(INTERNAL_STATE_KEYS.length, 7)

  const events = [
    { kind: 'success', eventId: 'ev-1', tick: 6, source: 'objective', actionId: 'collect', subjectId: 'object:supply', eventSequence: 1, magnitude: 0.8, isMilestone: true },
    { kind: 'discovery', eventId: 'ev-2', tick: 12, source: 'observation', actionId: 'explore', subjectId: 'object:clue', magnitude: 0.9, novelty: 1 },
    { kind: 'failure', eventId: 'ev-3', tick: 18, source: 'self', actionId: 'solve_puzzle', subjectId: 'object:puzzle', eventSequence: 2, magnitude: 0.85, reason: 'precondition' },
    { kind: 'inactivity', eventId: 'ev-4', tick: 30, source: 'timer', elapsedTicks: 30, intentional: false },
    { kind: 'deadline', eventId: 'ev-5', tick: 36, source: 'timer', subjectId: 'finish', remainingTicks: 60, totalWindowTicks: 120 },
    { kind: 'recovery', eventId: 'ev-6', tick: 42, source: 'self', recoveryKind: 'rest', actionId: 'rest', subjectId: 'object:bench', magnitude: 0.9 },
  ]

  for (const event of events) {
    const out = applyInternalStateEvent(rt, event)
    assert.equal(out.result.duplicate, false)
    assert.equal(out.result.eventId, event.eventId)
    assert.equal(out.result.cause, event.kind)
    assertAllUnit(out.result.after)
    for (const key of INTERNAL_STATE_KEYS) {
      assert.ok(
        Math.abs(out.result.deltas[key]) <= DEFAULT_INTERNAL_STATE_CONFIG.maxStepDelta + 1e-12,
        `event ${event.kind} shifted ${key} by ${out.result.deltas[key]} > maxStepDelta`,
      )
    }
    rt = out.runtime
  }

  // Duplicate event ID is strictly ignored without double-counting.
  const beforeDup = rt.values
  const dup = applyInternalStateEvent(rt, {
    kind: 'failure', eventId: 'ev-3', tick: 48, source: 'self', actionId: 'solve_puzzle', magnitude: 1,
  })
  assert.equal(dup.result.duplicate, true)
  assert.equal(dup.result.applied, false)
  assert.deepEqual(dup.runtime.values, beforeDup)
  assert.equal(dup.runtime.stats.duplicatesIgnored, 1)

  const report = buildInternalStateReport(dup.runtime)
  assert.equal(report.stats.causeCounts.success, 1)
  assert.equal(report.stats.causeCounts.discovery, 1)
  assert.equal(report.stats.causeCounts.failure, 1)
  assert.equal(report.stats.causeCounts.inactivity, 1)
  assert.equal(report.stats.causeCounts.deadline, 1)
  assert.equal(report.stats.causeCounts.recovery, 1)
  assert.ok(report.recentSignals.every((s) => s.runId === runId && s.agentId === agentId))

  // Non-monotonic tick and invalid magnitudes throw.
  assert.throws(() => applyInternalStateEvent(dup.runtime, {
    kind: 'success', eventId: 'ev-bad-tick', tick: 5, source: 'self', magnitude: 0.5,
  }), RangeError)
  assert.throws(() => applyInternalStateEvent(dup.runtime, {
    kind: 'success', eventId: 'ev-bad-mag', tick: 50, source: 'self', magnitude: Number.NaN,
  }), RangeError)
  assert.throws(() => applyInternalStateEvent(dup.runtime, {
    kind: 'failure', eventId: 'ev-oob', tick: 50, source: 'self', magnitude: 1.2,
  }), RangeError)
})

test('personality shapes response and recovery without mutating original dimensions', () => {
  const neutralSens = resolvePersonalitySensitivity(NEUTRAL_DIMENSIONS)
  for (const val of Object.values(neutralSens)) {
    assert.equal(val, 1)
  }

  const steadyDims = Object.freeze({
    ...NEUTRAL_DIMENSIONS,
    emotionalStability: 0.9,
    selfControl: 0.85,
    persistence: 0.8,
    resourceEfficiency: 0.8,
    adaptability: 0.7,
    cooperation: 0.8,
  })
  const volatileDims = Object.freeze({
    ...NEUTRAL_DIMENSIONS,
    emotionalStability: -0.9,
    selfControl: -0.8,
    persistence: -0.7,
    resourceEfficiency: -0.7,
    adaptability: -0.6,
    competitiveness: 0.8,
    curiosity: 0.9,
  })
  const steadyCopy = structuredClone(steadyDims)
  const volatileCopy = structuredClone(volatileDims)

  let steady = createInternalStateRuntime({ runId, agentId: 'agent:steady', dimensions: steadyDims })
  let volatile = createInternalStateRuntime({ runId, agentId: 'agent:volatile', dimensions: volatileDims })

  // Apply identical failure sequence.
  for (let i = 1; i <= 3; i += 1) {
    const ev = { kind: 'failure', eventId: `f-${i}`, tick: i * 6, source: 'self', actionId: 'attempt', magnitude: 0.9 }
    steady = applyInternalStateEvent(steady, ev).runtime
    volatile = applyInternalStateEvent(volatile, ev).runtime
  }
  assert.ok(volatile.values.frustration > steady.values.frustration)
  assert.ok(volatile.values.confidence < steady.values.confidence)
  assert.ok(volatile.values.mentalFatigue > steady.values.mentalFatigue)
  assert.ok(steady.values.goalCommitment > volatile.values.goalCommitment)

  // Recovery works better for steady profile, yet volatile profile still recovers substantially.
  const steadyRec = applyInternalStateEvent(steady, {
    kind: 'recovery', eventId: 'rec-1', tick: 24, source: 'social', recoveryKind: 'socialSupport', magnitude: 1,
  })
  const volatileRec = applyInternalStateEvent(volatile, {
    kind: 'recovery', eventId: 'rec-1', tick: 24, source: 'social', recoveryKind: 'socialSupport', magnitude: 1,
  })
  assert.ok(steadyRec.result.deltas.morale > volatileRec.result.deltas.morale)
  assert.ok(volatileRec.result.deltas.morale > 0.04)
  assert.ok(volatileRec.result.deltas.frustration < -0.04)

  // Curious profile reacts more strongly to discoveries.
  const curDisc = applyInternalStateEvent(
    createInternalStateRuntime({ runId, agentId: 'agent:curious', dimensions: volatileDims }),
    { kind: 'discovery', eventId: 'd-1', tick: 6, source: 'observation', magnitude: 1, novelty: 1 },
  )
  const calmDisc = applyInternalStateEvent(
    createInternalStateRuntime({ runId, agentId: 'agent:calm', dimensions: steadyDims }),
    { kind: 'discovery', eventId: 'd-1', tick: 6, source: 'observation', magnitude: 1, novelty: 1 },
  )
  assert.ok(curDisc.result.deltas.focus > calmDisc.result.deltas.focus)

  // Source dimension configs remain completely unmutated.
  assert.deepEqual(steadyDims, steadyCopy)
  assert.deepEqual(volatileDims, volatileCopy)
})

test('repeated setbacks use damping and soft floors and permit full comeback recovery', () => {
  const volatileDims = Object.freeze({
    ...NEUTRAL_DIMENSIONS,
    emotionalStability: -1,
    selfControl: -1,
    persistence: -1,
    resourceEfficiency: -1,
    competitiveness: 1,
  })
  let rt = createInternalStateRuntime({ runId, agentId, dimensions: volatileDims })

  // Burst failure damping triggers immediately on the second failure in the window.
  const firstFail = applyInternalStateEvent(rt, {
    kind: 'failure', eventId: 'burst-1', tick: 10, source: 'self', magnitude: 1,
  })
  const secondFail = applyInternalStateEvent(firstFail.runtime, {
    kind: 'failure', eventId: 'burst-2', tick: 12, source: 'self', magnitude: 1,
  })
  assert.equal(secondFail.result.cooldownAttenuated, true)
  assert.ok(secondFail.result.dampingFactor < 1)
  assert.ok(firstFail.result.signals.some((s) => s.kind === 'cooldownActivated'))

  // Hammer with 50 severe setbacks.
  rt = secondFail.runtime
  for (let i = 3; i <= 50; i += 1) {
    rt = applyInternalStateEvent(rt, {
      kind: 'failure', eventId: `hammer-${i}`, tick: 12 + i * 2, source: 'self', magnitude: 1,
    }).runtime
    assertAllUnit(rt.values)
  }

  // Soft floors and organic ceilings avoid irreversible zero/one lockouts.
  assert.ok(rt.values.confidence >= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.confidence)
  assert.ok(rt.values.morale >= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.morale)
  assert.ok(rt.values.focus >= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.focus)
  assert.ok(rt.values.goalCommitment >= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.goalCommitment)
  assert.ok(rt.values.frustration <= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.maxOrganicFrustration)
  assert.ok(rt.values.mentalFatigue <= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.maxOrganicFatigue)

  // Recovery cooldown attenuates immediate spam, then full recovery works after cooldown elapses.
  const tStart = rt.lastUpdateTick + 10
  const recA = applyInternalStateEvent(rt, {
    kind: 'recovery', eventId: 'rec-a', tick: tStart, source: 'self', recoveryKind: 'rest', magnitude: 1,
  })
  const recSpam = applyInternalStateEvent(recA.runtime, {
    kind: 'recovery', eventId: 'rec-spam', tick: tStart + 1, source: 'self', recoveryKind: 'rest', magnitude: 1,
  })
  assert.equal(recA.result.cooldownAttenuated, false)
  assert.equal(recSpam.result.cooldownAttenuated, true)
  assert.ok(Math.abs(recSpam.result.deltas.mentalFatigue) < Math.abs(recA.result.deltas.mentalFatigue))

  // Spaced recovery + decay + success reliably rebounds all states.
  rt = recSpam.runtime
  let tick = tStart + 12
  for (let i = 0; i < 12; i += 1) {
    rt = applyInternalStateEvent(rt, {
      kind: 'recovery',
      eventId: `comeback-rec-${i}`,
      tick,
      source: i % 2 === 0 ? 'self' : 'social',
      recoveryKind: i % 2 === 0 ? 'relief' : 'socialSupport',
      magnitude: 1,
    }).runtime
    tick += 12
  }
  rt = applyInternalStateEvent(rt, {
    kind: 'success', eventId: 'comeback-win', tick, source: 'objective', magnitude: 1, isMilestone: true,
  }).runtime
  rt = stepInternalStateDecay(rt, tick + 60).runtime

  assert.ok(rt.values.frustration < 0.25, `expected frustration recovery, got ${rt.values.frustration}`)
  assert.ok(rt.values.mentalFatigue < 0.25, `expected fatigue recovery, got ${rt.values.mentalFatigue}`)
  assert.ok(rt.values.confidence > 0.45, `expected confidence recovery, got ${rt.values.confidence}`)
  assert.ok(rt.values.morale > 0.5, `expected morale recovery, got ${rt.values.morale}`)
  assert.ok(rt.values.focus > 0.45, `expected focus recovery, got ${rt.values.focus}`)
  assert.ok(rt.values.goalCommitment > 0.45, `expected commitment recovery, got ${rt.values.goalCommitment}`)
})

test('passive inactivity is capped separately from intentional waiting and decay is compositional', () => {
  let passive = createInternalStateRuntime({ runId, agentId })
  for (let i = 1; i <= 30; i += 1) {
    passive = applyInternalStateEvent(passive, {
      kind: 'inactivity', eventId: `idle-${i}`, tick: i * 15, source: 'timer', elapsedTicks: 30, intentional: false,
    }).runtime
  }
  assert.ok(passive.values.frustration <= DEFAULT_INTERNAL_STATE_CONFIG.softFloors.maxInactivityFrustration + 1e-12)
  assert.ok(passive.values.focus < 0.5)

  const strained = createInternalStateRuntime({
    runId,
    agentId,
    initialValues: { frustration: 0.7, mentalFatigue: 0.6, confidence: 0.85, morale: 0.2, focus: 0.8, goalCommitment: 0.9 },
  })
  const intentional = applyInternalStateEvent(strained, {
    kind: 'inactivity', eventId: 'pace-1', tick: 1, source: 'self', elapsedTicks: 30, intentional: true,
  })
  assert.ok(intentional.result.deltas.mentalFatigue < 0)
  assert.ok(intentional.result.deltas.frustration < 0)

  // Exponential decay semigroup property: 10 + 14 ticks === 24 ticks.
  const split = stepInternalStateDecay(stepInternalStateDecay(strained, 10).runtime, 24).runtime
  const direct = stepInternalStateDecay(strained, 24).runtime
  for (const key of INTERNAL_STATE_KEYS) {
    assert.ok(Math.abs(split.values[key] - direct.values[key]) < 1e-12, `decay mismatch for ${key}`)
  }
})

test('deadline pressure escalates smoothly, emits deadlineEscalation, and clears after expiry or cancellation', () => {
  let rt = createInternalStateRuntime({ runId, agentId })
  rt = applyInternalStateEvent(rt, {
    kind: 'deadline', eventId: 'dl-1', tick: 10, source: 'timer', subjectId: 'finish', remainingTicks: 90, totalWindowTicks: 100,
  }).runtime
  const initialUrg = rt.values.perceivedUrgency
  assert.ok(initialUrg > 0)

  rt = stepInternalStateDecay(rt, 70).runtime
  rt = stepInternalStateDecay(rt, 95).runtime
  assert.ok(rt.values.perceivedUrgency > initialUrg)
  assert.ok(rt.signalHistory.some((s) => s.kind === 'deadlineEscalation' && s.state === 'perceivedUrgency'))

  // Clearing releases deadline and reduces urgency.
  const cleared = applyInternalStateEvent(rt, {
    kind: 'deadline', eventId: 'dl-clear', tick: 96, source: 'objective', subjectId: 'finish', remainingTicks: 0, cleared: true,
  })
  assert.equal(cleared.runtime.deadline.targetTick, null)
  assert.ok(cleared.result.deltas.perceivedUrgency < 0)

  // Expiry also releases urgency smoothly instead of pinning at 1.
  let expiring = applyInternalStateEvent(
    createInternalStateRuntime({ runId, agentId }),
    { kind: 'deadline', eventId: 'dl-exp', tick: 0, source: 'timer', remainingTicks: 10, totalWindowTicks: 60 },
  ).runtime
  expiring = stepInternalStateDecay(expiring, 10).runtime
  const atDeadline = expiring.values.perceivedUrgency
  expiring = stepInternalStateDecay(expiring, 250).runtime
  assert.equal(expiring.deadline.targetTick, null)
  assert.ok(expiring.values.perceivedUrgency < atDeadline)
})

test('decision contributions and context deltas are exact zero at baseline and bounded under strain', () => {
  const actions = ['explore', 'navigate', 'inspect', 'collect', 'rest', 'wait', 'replan']
  for (const actionKind of actions) {
    const contrib = computeInternalStateDecisionContribution(DEFAULT_INTERNAL_STATE_VALUES, {
      actionKind, actionId: actionKind, hasActiveDeadline: true, isContinuing: true, isCooperative: true,
    })
    assert.equal(contrib.total, 0)
    assert.equal(contrib.rawTotal, 0)
    assert.equal(contrib.clamped, false)
    assert.equal(contrib.rationale, 'neutral')
  }
  const neutralContext = deriveInternalStateContextDeltas(DEFAULT_INTERNAL_STATE_VALUES)
  for (const val of Object.values(neutralContext)) assert.equal(val, 0)

  const exhausted = {
    confidence: 0.2,
    morale: 0.2,
    frustration: 0.85,
    focus: 0.25,
    mentalFatigue: 0.9,
    perceivedUrgency: 0.1,
    goalCommitment: 0.4,
  }
  const rankedExhausted = evaluateCandidateDecisionContributions(exhausted, [
    { actionId: 'explore', context: { actionKind: 'explore' } },
    { actionId: 'rest', context: { actionKind: 'rest', targetKind: 'rest', energy: 0.3 } },
    { actionId: 'replan', context: { actionKind: 'replan', consecutiveFailures: 3 } },
    { actionId: 'inspect', context: { actionKind: 'inspect', targetKind: 'puzzle', consecutiveFailures: 3 } },
  ])
  assert.equal(rankedExhausted[0].actionId, 'rest')
  assert.ok(rankedExhausted[1].actionId === 'replan')
  assert.ok(rankedExhausted.every((c) => c.total >= -0.2 && c.total <= 0.2))

  const urgent = {
    confidence: 0.7,
    morale: 0.65,
    frustration: 0.05,
    focus: 0.75,
    mentalFatigue: 0.1,
    perceivedUrgency: 0.95,
    goalCommitment: 0.9,
  }
  const rankedUrgent = evaluateCandidateDecisionContributions(urgent, [
    { actionId: 'wait', context: { actionKind: 'wait', hasActiveDeadline: true } },
    { actionId: 'explore', context: { actionKind: 'explore', hasActiveDeadline: true } },
    { actionId: 'go_finish', context: { actionKind: 'navigate', targetKind: 'goal', hasActiveDeadline: true } },
  ])
  assert.equal(rankedUrgent[0].actionId, 'go_finish')
  assert.ok(rankedUrgent[0].total > rankedUrgent.at(-1).total)

  const extremeContext = deriveInternalStateContextDeltas({
    confidence: 1, morale: 1, frustration: 1, focus: 0, mentalFatigue: 1, perceivedUrgency: 1, goalCommitment: 1,
  })
  for (const val of Object.values(extremeContext)) {
    assert.ok(val >= -0.25 && val <= 0.25)
  }
})

test('signal hysteresis, cooldown suppression, monotonic sequence, and V3 projection stay clean', () => {
  const cfg = DEFAULT_INTERNAL_STATE_CONFIG.bands.frustration
  assert.equal(classifyBand('frustration', 0.73, cfg, 'elevated'), 'high')
  assert.equal(classifyBand('frustration', 0.65, cfg, 'high'), 'high')
  assert.equal(classifyBand('frustration', 0.60, cfg, 'high'), 'elevated')

  let rt = createInternalStateRuntime({
    runId,
    agentId,
    config: { maxSignalHistory: 4, maxPendingSignals: 4, cooldowns: { signalCooldownTicks: 10 } },
  })
  for (let i = 1; i <= 8; i += 1) {
    rt = applyInternalStateEvent(rt, {
      kind: 'failure', eventId: `sig-${i}`, tick: i * 2, source: 'self', magnitude: 0.6,
    }).runtime
  }
  assert.ok(rt.signalHistory.length <= 4)
  assert.ok(rt.pendingSignals.length <= 4)
  assert.ok(rt.signalSequence > rt.signalHistory.length)
  assert.ok(rt.stats.suppressedSignals > 0)

  const drained = drainInternalStateSignals(rt)
  assert.equal(drained.runtime.pendingSignals.length, 0)
  assert.equal(drained.runtime.signalSequence, rt.signalSequence)
  assert.equal(drained.runtime.signalHistory.length, rt.signalHistory.length)

  // V3 projections preserve exact key mapping.
  const temp = toTemporaryState(rt.values, 0.7)
  assert.equal(temp.kind, 'temporaryState')
  assert.equal(temp.commitment, rt.values.goalCommitment)
  assert.equal(temp.energy, 0.7)
  const v3 = toTransientState(rt.values, 0.7)
  assert.deepEqual(Object.keys(v3).sort(), ['commitment', 'confidence', 'energy', 'focus', 'frustration', 'morale'])
  assert.deepEqual(fromTemporaryState(temp, { mentalFatigue: 0.3, perceivedUrgency: 0.2 }), {
    confidence: rt.values.confidence,
    morale: rt.values.morale,
    frustration: rt.values.frustration,
    focus: rt.values.focus,
    mentalFatigue: 0.3,
    perceivedUrgency: 0.2,
    goalCommitment: rt.values.goalCommitment,
  })

  // FeatureChange maps goalCommitment -> commitment and omits mentalFatigue / perceivedUrgency.
  const sampleSignal = {
    runId, agentId, sequence: 1, tick: 1, kind: 'stateShift', state: 'goalCommitment',
    severity: 'info', direction: 'up', before: 0.5, after: 0.6, delta: 0.1, band: 'neutral',
    cause: 'success', eventId: 'e1', eventSequence: null, actionId: null, subjectId: null, summary: 'ok',
  }
  assert.deepEqual(toFeatureStateChange(sampleSignal), {
    type: 'stateChanged', state: 'commitment', before: 0.5, after: 0.6,
  })
  assert.equal(toFeatureStateChange({ ...sampleSignal, state: 'mentalFatigue' }), null)
  assert.equal(toFeatureStateChange({ ...sampleSignal, state: 'perceivedUrgency' }), null)
})

test('independent simulations reset transient state without leaking cooldowns, streaks, or signals', () => {
  const a = createInternalStateRuntime({ runId: 'run:a', agentId })
  const b = createInternalStateRuntime({ runId: 'run:b', agentId })
  const aAfter = applyInternalStateEvent(a, {
    kind: 'failure', eventId: 'shared-id', tick: 10, source: 'self', magnitude: 1,
  }).runtime
  // Independent simulation B is unaffected by A.
  assert.deepEqual(b.values, DEFAULT_INTERNAL_STATE_VALUES)
  assert.equal(b.recentEventIds.length, 0)
  assert.equal(b.streaks.consecutiveFailures, 0)
  assert.equal(b.signalSequence, 0)

  // Reset requires a fresh run ID.
  assert.throws(() => resetInternalStateRuntime(aAfter, 'run:a'))
  const reset = resetInternalStateRuntime(aAfter, 'run:a-2')
  assert.deepEqual(reset.values, DEFAULT_INTERNAL_STATE_VALUES)
  assert.equal(reset.lastUpdateTick, 0)
  assert.equal(reset.streaks.consecutiveFailures, 0)
  assert.equal(reset.cooldowns.failureBurstCount, 0)
  assert.equal(reset.recentEventIds.length, 0)
  assert.equal(reset.signalSequence, 0)
  assert.equal(reset.signalHistory.length, 0)
  assert.equal(reset.pendingSignals.length, 0)

  // Same eventId is accepted fresh after reset.
  const reused = applyInternalStateEvent(reset, {
    kind: 'failure', eventId: 'shared-id', tick: 10, source: 'self', magnitude: 0.5,
  })
  assert.equal(reused.result.duplicate, false)

  // Optional emitResetSignal emits one stateReset signal per state.
  const withSignals = resetInternalStateRuntime(aAfter, 'run:a-3', { emitResetSignal: true })
  assert.equal(withSignals.pendingSignals.length, 7)
  assert.ok(withSignals.pendingSignals.every((s) => s.kind === 'stateReset' && s.runId === 'run:a-3'))
})

test('serialization and restoration preserve subsequent transitions, cooldowns, dedup, and emitted signals', () => {
  const dims = Object.freeze({
    ...NEUTRAL_DIMENSIONS,
    emotionalStability: -0.4,
    persistence: 0.6,
    planning: 0.5,
    curiosity: 0.7,
    cooperation: 0.4,
  })
  let live = createInternalStateRuntime({ runId, agentId, characterId: 'mara', dimensions: dims })
  live = applyInternalStateEvent(live, {
    kind: 'failure', eventId: 'pre-1', tick: 6, source: 'self', actionId: 'walk', subjectId: 'object:gate', magnitude: 0.8,
  }).runtime
  live = applyInternalStateEvent(live, {
    kind: 'deadline', eventId: 'pre-2', tick: 9, source: 'timer', subjectId: 'finish', remainingTicks: 40, totalWindowTicks: 80,
  }).runtime
  live = applyInternalStateEvent(live, {
    kind: 'recovery', eventId: 'pre-3', tick: 12, source: 'self', recoveryKind: 'replan', actionId: 'replan', magnitude: 0.6,
  }).runtime

  // Serialize mid-run with active cooldowns, deadline, non-empty pendingSignals, and signalHistory.
  const wire = JSON.parse(JSON.stringify(serializeInternalStates(live)))
  let restored = restoreInternalStates(wire)

  // Mutating the parsed wire object after restore cannot affect the restored runtime.
  wire.values.frustration = 0.99
  wire.recentEventIds.push('tampered')
  assert.notEqual(restored.values.frustration, 0.99)
  assert.ok(!restored.recentEventIds.includes('tampered'))

  // Continue both live and restored through identical events including duplicate ID, cooldown hit, decay, and drain.
  const followUp = [
    { kind: 'failure', eventId: 'pre-1', tick: 13, source: 'self', magnitude: 1 }, // duplicate after restore
    { kind: 'recovery', eventId: 'post-1', tick: 14, source: 'self', recoveryKind: 'rest', magnitude: 0.9 }, // recovery cooldown
    { kind: 'failure', eventId: 'post-2', tick: 16, source: 'self', actionId: 'solve', magnitude: 0.7 }, // burst cooldown
    { kind: 'discovery', eventId: 'post-3', tick: 32, source: 'observation', subjectId: 'object:clue', magnitude: 0.8, novelty: 0.9 },
    { kind: 'success', eventId: 'post-4', tick: 60, source: 'objective', subjectId: 'finish', eventSequence: 9, magnitude: 1, isMilestone: true },
  ]
  for (const event of followUp) {
    const outA = applyInternalStateEvent(live, event)
    const outB = applyInternalStateEvent(restored, event)
    assert.deepEqual(outB.result, outA.result)
    live = outA.runtime
    restored = outB.runtime
  }

  const drainedA = drainInternalStateSignals(live)
  const drainedB = drainInternalStateSignals(restored)
  assert.deepEqual(drainedB.signals, drainedA.signals)
  assert.deepEqual(snapshotInternalStates(drainedB.runtime), snapshotInternalStates(drainedA.runtime))
  assert.deepEqual(serializeInternalStates(drainedB.runtime), serializeInternalStates(drainedA.runtime))

  // Reject invalid serialized payloads strictly.
  const valid = JSON.parse(JSON.stringify(serializeInternalStates(live)))
  for (const bad of [
    null,
    { ...valid, version: 2 },
    { ...valid, kind: 'other' },
    { ...valid, extra: true },
    { ...valid, runId: 'invalid' },
    { ...valid, values: { ...valid.values, confidence: 1.5 } },
    { ...valid, values: { ...valid.values, morale: -0.1 } },
    { ...valid, recentEventIds: ['dup', 'dup'] },
    { ...valid, cooldowns: { ...valid.cooldowns, signalReadyAtTick: { '__proto__:stateShift': 10 } } },
    { ...valid, config: { ...valid.config, unexpected: 1 } },
    { ...valid, signalHistory: [valid.signalHistory[0], valid.signalHistory[0]] },
    { ...valid, stats: { ...valid.stats, minValues: { ...valid.stats.minValues, focus: 1 } } },
    { ...valid, streaks: { ...valid.streaks, peakFailureStreak: 0, consecutiveFailures: 2 } },
  ]) {
    assert.throws(() => restoreInternalStates(bad))
  }
})
