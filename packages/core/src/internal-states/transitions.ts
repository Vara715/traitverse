import {
  assertFinite,
  assertUnit,
  clamp,
  clampUnit,
  normalizeZero,
} from '../personality/state'
import {
  assertNonNegativeInt,
  assertPositiveInt,
} from './config'
import {
  INTERNAL_STATE_EVENT_KINDS,
  INTERNAL_STATE_KEYS,
  INTERNAL_STATE_LIMITS,
  INTERNAL_STATE_RANGES,
  INTERNAL_STATE_SOURCES,
  RECOVERY_KINDS,
} from './types'
import type {
  InternalStateConfig,
  InternalStateCooldowns,
  InternalStateDeadlineState,
  InternalStateEvent,
  InternalStateEventKind,
  InternalStateEventSource,
  InternalStateKey,
  InternalStateStreaks,
  InternalStateValues,
  PersonalitySensitivity,
  RecoveryKind,
} from './types'

const EVENT_KIND_SET = new Set<string>(INTERNAL_STATE_EVENT_KINDS)
const SOURCE_SET = new Set<string>(INTERNAL_STATE_SOURCES)
const RECOVERY_KIND_SET = new Set<string>(RECOVERY_KINDS)

function zeroDeltas(): Record<InternalStateKey, number> {
  return {
    confidence: 0,
    morale: 0,
    frustration: 0,
    focus: 0,
    mentalFatigue: 0,
    perceivedUrgency: 0,
    goalCommitment: 0,
  }
}

export function computeStateDeltas(
  before: InternalStateValues,
  after: InternalStateValues,
): InternalStateValues {
  const deltas = zeroDeltas()
  for (const key of INTERNAL_STATE_KEYS) {
    deltas[key] = normalizeZero(after[key] - before[key])
  }
  return Object.freeze(deltas)
}

export function freezeValues(values: Readonly<Record<InternalStateKey, number>>): InternalStateValues {
  return Object.freeze({
    confidence: clampUnit(values.confidence, 'internalStates.confidence'),
    morale: clampUnit(values.morale, 'internalStates.morale'),
    frustration: clampUnit(values.frustration, 'internalStates.frustration'),
    focus: clampUnit(values.focus, 'internalStates.focus'),
    mentalFatigue: clampUnit(values.mentalFatigue, 'internalStates.mentalFatigue'),
    perceivedUrgency: clampUnit(values.perceivedUrgency, 'internalStates.perceivedUrgency'),
    goalCommitment: clampUnit(values.goalCommitment, 'internalStates.goalCommitment'),
  })
}

/**
 * Exponential relaxation toward `target` with exact semigroup composition:
 * relaxing by `a` then `b` matches relaxing by `a + b`.
 */
export function relaxToward(
  current: number,
  target: number,
  elapsedTicks: number,
  halfLifeTicks: number,
): number {
  if (elapsedTicks <= 0 || current === target) return normalizeZero(current)
  const factor = 1 - Math.pow(0.5, elapsedTicks / halfLifeTicks)
  return clampUnit(current + (target - current) * factor, 'relaxToward')
}

export function computeDeadlineProximity(remainingTicks: number, horizonTicks: number): number {
  if (horizonTicks <= 0) return 0
  if (remainingTicks <= 0) return 1
  return clampUnit(1 - Math.min(remainingTicks, horizonTicks) / horizonTicks, 'deadlineProximity')
}

export function validateInternalStateEvent(event: InternalStateEvent, lastUpdateTick: number): {
  readonly eventId: string
  readonly tick: number
  readonly kind: InternalStateEventKind
  readonly source: InternalStateEventSource
  readonly actionId: string | null
  readonly subjectId: string | null
  readonly eventSequence: number | null
  readonly detail: string | null
} {
  if (typeof event.eventId !== 'string') {
    throw new TypeError('Internal state event eventId must be a string')
  }
  const eventId = event.eventId.trim()
  if (eventId.length === 0 || eventId.length > INTERNAL_STATE_LIMITS.maxEventIdLength) {
    throw new RangeError(`eventId must be 1..${INTERNAL_STATE_LIMITS.maxEventIdLength} characters`)
  }
  const tick = assertNonNegativeInt(event.tick, 'event.tick', INTERNAL_STATE_LIMITS.maxTick)
  if (tick < lastUpdateTick) {
    throw new RangeError(`event.tick (${tick}) cannot precede lastUpdateTick (${lastUpdateTick})`)
  }
  if (!EVENT_KIND_SET.has(event.kind)) {
    throw new RangeError(`Unsupported internal state event kind: ${String(event.kind)}`)
  }
  if (!SOURCE_SET.has(event.source)) {
    throw new RangeError(`Unsupported internal state event source: ${String(event.source)}`)
  }

  let actionId: string | null = null
  if (event.actionId !== undefined && event.actionId !== null) {
    if (typeof event.actionId !== 'string' || event.actionId.trim().length === 0 || event.actionId.length > 64) {
      throw new RangeError('event.actionId must be a non-empty string up to 64 characters')
    }
    actionId = event.actionId.trim()
  }

  let subjectId: string | null = null
  if (event.subjectId !== undefined && event.subjectId !== null) {
    if (typeof event.subjectId !== 'string' || event.subjectId.trim().length === 0 || event.subjectId.length > 80) {
      throw new RangeError('event.subjectId must be a non-empty string up to 80 characters')
    }
    subjectId = event.subjectId.trim()
  }

  let eventSequence: number | null = null
  if (event.eventSequence !== undefined && event.eventSequence !== null) {
    eventSequence = assertPositiveInt(event.eventSequence, 'event.eventSequence', INTERNAL_STATE_LIMITS.maxTick)
  }

  let detail: string | null = null
  if (event.detail !== undefined) {
    if (typeof event.detail !== 'string') {
      throw new TypeError('event.detail must be a string')
    }
    const trimmed = event.detail.trim()
    detail = trimmed.length > INTERNAL_STATE_LIMITS.maxDetailLength
      ? trimmed.slice(0, INTERNAL_STATE_LIMITS.maxDetailLength)
      : trimmed
  }

  switch (event.kind) {
    case 'success':
      assertUnit(event.magnitude, 'event.magnitude')
      break
    case 'discovery':
      assertUnit(event.magnitude, 'event.magnitude')
      if (event.novelty !== undefined) assertUnit(event.novelty, 'event.novelty')
      break
    case 'failure':
      assertUnit(event.magnitude, 'event.magnitude')
      if (event.reason !== undefined && (typeof event.reason !== 'string' || event.reason.length > 120)) {
        throw new RangeError('event.reason must be a string up to 120 characters')
      }
      break
    case 'inactivity':
      assertPositiveInt(event.elapsedTicks, 'event.elapsedTicks', INTERNAL_STATE_LIMITS.maxInactivityTicks)
      break
    case 'deadline':
      assertNonNegativeInt(event.remainingTicks, 'event.remainingTicks', INTERNAL_STATE_LIMITS.maxTick)
      if (event.totalWindowTicks !== undefined) {
        assertPositiveInt(event.totalWindowTicks, 'event.totalWindowTicks', INTERNAL_STATE_LIMITS.maxTick)
      }
      break
    case 'recovery':
      if (!RECOVERY_KIND_SET.has(event.recoveryKind as RecoveryKind)) {
        throw new RangeError(`Unsupported recoveryKind: ${String(event.recoveryKind)}`)
      }
      assertUnit(event.magnitude, 'event.magnitude')
      break
  }

  return { eventId, tick, kind: event.kind, source: event.source, actionId, subjectId, eventSequence, detail }
}

export interface DecayStepOutput {
  readonly values: InternalStateValues
  readonly deadline: InternalStateDeadlineState
  readonly cooldowns: InternalStateCooldowns
  readonly changed: boolean
}

/**
 * Pure exponential decay step advancing `values` from `lastUpdateTick` to `tick`.
 * Modulated smoothly by personality without ever overshooting baseline or stalling recovery.
 */
export function computeDecayStep(
  values: InternalStateValues,
  lastUpdateTick: number,
  tick: number,
  sensitivity: PersonalitySensitivity,
  config: InternalStateConfig,
  deadline: InternalStateDeadlineState,
  cooldowns: InternalStateCooldowns,
): DecayStepOutput {
  const elapsed = tick - lastUpdateTick
  if (elapsed < 0) {
    throw new RangeError(`decay tick (${tick}) cannot precede lastUpdateTick (${lastUpdateTick})`)
  }
  if (elapsed === 0) {
    return { values, deadline, cooldowns, changed: false }
  }

  const next = { ...values }
  const halfLives = config.decayHalfLives

  next.confidence = relaxToward(values.confidence, INTERNAL_STATE_RANGES.confidence.baseline, elapsed, halfLives.confidence)
  next.morale = relaxToward(values.morale, INTERNAL_STATE_RANGES.morale.baseline, elapsed, halfLives.morale)
  // High emotionalStability / selfControl / adaptability release frustration faster.
  const frustHalfLife = halfLives.frustration / sensitivity.frustrationDecay
  next.frustration = relaxToward(values.frustration, INTERNAL_STATE_RANGES.frustration.baseline, elapsed, frustHalfLife)
  // Focus recovers toward neutral faster when focusRetention is high.
  const focusHalfLife = halfLives.focus / Math.sqrt(sensitivity.focusRetention)
  next.focus = relaxToward(values.focus, INTERNAL_STATE_RANGES.focus.baseline, elapsed, focusHalfLife)
  // Mental fatigue eases slightly faster with strong recovery traits.
  const fatigueHalfLife = halfLives.mentalFatigue / Math.sqrt(sensitivity.recoveryGain)
  next.mentalFatigue = relaxToward(
    values.mentalFatigue,
    INTERNAL_STATE_RANGES.mentalFatigue.baseline,
    elapsed,
    fatigueHalfLife,
  )
  // Commitment settles slowly toward baseline; persistent agents retain commitment longer.
  const commitmentHalfLife = halfLives.goalCommitment * Math.sqrt(sensitivity.commitmentResilience)
  next.goalCommitment = relaxToward(
    values.goalCommitment,
    INTERNAL_STATE_RANGES.goalCommitment.baseline,
    elapsed,
    commitmentHalfLife,
  )

  let nextDeadline = deadline
  let urgencyTarget = INTERNAL_STATE_RANGES.perceivedUrgency.baseline
  if (deadline.targetTick !== null) {
    if (tick <= deadline.targetTick) {
      const remaining = deadline.targetTick - tick
      const horizon = deadline.totalWindowTicks ?? config.deadlineHorizonTicks
      const proximity = computeDeadlineProximity(remaining, horizon)
      urgencyTarget = clampUnit(proximity * sensitivity.deadlineSensitivity, 'urgencyTarget')
      // Escalate smoothly as the deadline draws near; relax faster when moving toward pressure.
      const urgencyHalfLife = urgencyTarget > values.perceivedUrgency
        ? Math.max(6, halfLives.perceivedUrgency * 0.5)
        : halfLives.perceivedUrgency
      next.perceivedUrgency = relaxToward(values.perceivedUrgency, urgencyTarget, elapsed, urgencyHalfLife)
    } else {
      // Deadline elapsed: release urgency toward baseline rather than locking at 1.0 forever.
      next.perceivedUrgency = relaxToward(values.perceivedUrgency, 0, elapsed, halfLives.perceivedUrgency)
      nextDeadline = Object.freeze({
        targetTick: null,
        totalWindowTicks: null,
        subjectId: null,
        lastObservedTick: deadline.lastObservedTick,
      })
    }
  } else {
    next.perceivedUrgency = relaxToward(values.perceivedUrgency, 0, elapsed, halfLives.perceivedUrgency)
  }

  let nextCooldowns = cooldowns
  const resetBurst = cooldowns.failureBurstCount > 0 && tick >= cooldowns.failureBurstUntilTick
  const resetRecoveryRepeat = cooldowns.recoveryRepeatCount > 0 && tick >= cooldowns.recoveryReadyAtTick
  if (resetBurst || resetRecoveryRepeat) {
    nextCooldowns = Object.freeze({
      ...cooldowns,
      failureBurstCount: resetBurst ? 0 : cooldowns.failureBurstCount,
      failureBurstUntilTick: resetBurst ? 0 : cooldowns.failureBurstUntilTick,
      recoveryRepeatCount: resetRecoveryRepeat ? 0 : cooldowns.recoveryRepeatCount,
    })
  }

  const frozen = freezeValues(next)
  const changed = INTERNAL_STATE_KEYS.some((key) => frozen[key] !== values[key])
  return { values: frozen, deadline: nextDeadline, cooldowns: nextCooldowns, changed }
}

function applySoftBoundedDelta(
  key: InternalStateKey,
  current: number,
  rawDelta: number,
  config: InternalStateConfig,
  overrideOrganicCap?: number | undefined,
): { readonly next: number; readonly clamped: boolean } {
  const finite = assertFinite(rawDelta, `delta.${key}`)
  const capped = clamp(finite, -config.maxStepDelta, config.maxStepDelta, `delta.${key}`)
  let effective = capped

  const soft = config.softFloors
  if (capped < 0) {
    // Protect readiness states from irreversible collapse via organic failure/inactivity erosion.
    const floor =
      key === 'confidence' ? soft.confidence
        : key === 'morale' ? soft.morale
          : key === 'focus' ? soft.focus
            : key === 'goalCommitment' ? soft.goalCommitment
              : 0
    if (floor > 0) {
      if (current <= floor) {
        effective = 0
      } else {
        const taper = Math.min(1, (current - floor) / 0.3)
        effective = Math.max(floor - current, capped * taper)
      }
    }
  } else if (capped > 0 && (key === 'frustration' || key === 'mentalFatigue')) {
    const cap = key === 'frustration'
      ? (overrideOrganicCap ?? soft.maxOrganicFrustration)
      : soft.maxOrganicFatigue
    if (current >= cap) {
      effective = 0
    } else {
      const taper = Math.min(1, (cap - current) / 0.3)
      effective = Math.min(cap - current, capped * taper)
    }
  }

  const unclampedNext = normalizeZero(current + effective)
  const next = clampUnit(unclampedNext, `internalStates.${key}`)
  const clamped =
    capped !== finite ||
    (effective !== capped && Math.abs(effective - capped) > 1e-12) ||
    next !== unclampedNext
  return { next, clamped }
}

export interface EventTransitionOutput {
  readonly values: InternalStateValues
  readonly clampedKeys: readonly InternalStateKey[]
  readonly cooldowns: InternalStateCooldowns
  readonly cooldownAttenuated: boolean
  readonly cooldownActivated: boolean
  readonly dampingFactor: number
  readonly deadline: InternalStateDeadlineState
  readonly streaks: InternalStateStreaks
}

/**
 * Pure event-driven transition across all seven transient states.
 * Enforces personality sensitivity, per-event burst damping, guaranteed recovery headroom,
 * soft floors against irreversible collapse, and uniform `±maxStepDelta` bounds.
 */
export function computeEventTransition(
  values: InternalStateValues,
  event: InternalStateEvent,
  sensitivity: PersonalitySensitivity,
  config: InternalStateConfig,
  cooldowns: InternalStateCooldowns,
  deadline: InternalStateDeadlineState,
  streaks: InternalStateStreaks,
): EventTransitionOutput {
  const tick = event.tick
  const raw = zeroDeltas()
  let organicFrustrationCap: number | undefined
  let cooldownAttenuated = false
  let cooldownActivated = false
  let dampingFactor = 1

  let nextCooldowns = cooldowns
  let nextDeadline = deadline
  let nextStreaks = streaks

  switch (event.kind) {
    case 'success': {
      const mag = event.magnitude
      const milestoneBoost = event.isMilestone ? 1.35 : 1
      const coopBoost = event.isCooperative ? sensitivity.socialSupportGain : 1
      const gain = mag * milestoneBoost * sensitivity.successGain
      raw.confidence = 0.095 * gain
      raw.morale = 0.085 * gain * Math.sqrt(coopBoost)
      raw.frustration = -0.075 * mag * milestoneBoost * Math.sqrt(sensitivity.frustrationDecay)
      raw.focus = 0.04 * mag * Math.sqrt(sensitivity.focusRetention)
      raw.mentalFatigue = -0.02 * mag * (event.isMilestone ? 1.25 : 1)
      raw.goalCommitment = 0.06 * mag * milestoneBoost * Math.sqrt(sensitivity.commitmentResilience)

      const consecutiveSuccesses = Math.min(INTERNAL_STATE_LIMITS.maxStreakCount, streaks.consecutiveSuccesses + 1)
      nextStreaks = Object.freeze({
        consecutiveSuccesses,
        consecutiveFailures: 0,
        consecutiveDiscoveries: streaks.consecutiveDiscoveries,
        peakFailureStreak: streaks.peakFailureStreak,
        peakSuccessStreak: Math.max(streaks.peakSuccessStreak, consecutiveSuccesses),
      })
      // A meaningful success eases burst failure pressure so comeback momentum stays responsive.
      if (cooldowns.failureBurstCount > 0) {
        nextCooldowns = Object.freeze({
          ...cooldowns,
          failureBurstCount: Math.max(0, cooldowns.failureBurstCount - 1),
        })
      }
      break
    }

    case 'discovery': {
      const mag = event.magnitude
      const novelty = event.novelty ?? 1
      const effective = mag * (0.4 + 0.6 * novelty)
      const disc = effective * sensitivity.discoveryGain
      raw.confidence = 0.055 * disc
      raw.morale = 0.07 * disc
      raw.frustration = -0.045 * effective * Math.sqrt(sensitivity.replanRelief)
      raw.focus = 0.065 * disc
      raw.mentalFatigue = 0.015 * effective * sensitivity.fatigueBuildup
      raw.goalCommitment = 0.045 * effective * Math.sqrt(sensitivity.commitmentResilience)

      const consecutiveDiscoveries = Math.min(INTERNAL_STATE_LIMITS.maxStreakCount, streaks.consecutiveDiscoveries + 1)
      nextStreaks = Object.freeze({
        ...streaks,
        consecutiveDiscoveries,
      })
      break
    }

    case 'failure': {
      const mag = event.magnitude
      const inBurstWindow = cooldowns.failureBurstCount > 0 && tick < cooldowns.failureBurstUntilTick
      const prevBurstCount = inBurstWindow ? cooldowns.failureBurstCount : 0
      if (prevBurstCount > 0) {
        dampingFactor = Math.max(
          config.cooldowns.failureMinMultiplier,
          1 / (1 + prevBurstCount * config.cooldowns.failureBurstDampingStep),
        )
        cooldownAttenuated = true
      } else if (config.cooldowns.failureBurstWindowTicks > 0) {
        cooldownActivated = true
      }

      // Additional attenuation when already highly strained prevents rapid irreversible loops.
      if (values.frustration >= 0.72 || values.mentalFatigue >= 0.72) {
        dampingFactor = Math.max(config.cooldowns.failureMinMultiplier, dampingFactor * 0.75)
        cooldownAttenuated = true
      }

      const impact = mag * sensitivity.failureImpact * dampingFactor
      const frustImpact = mag * sensitivity.frustrationGain * dampingFactor
      const commitmentHit = mag * dampingFactor / sensitivity.commitmentResilience

      raw.confidence = -0.095 * impact
      raw.morale = -0.08 * impact
      raw.frustration = 0.125 * frustImpact
      raw.focus = -0.055 * (mag * dampingFactor / sensitivity.focusRetention)
      raw.mentalFatigue = 0.05 * mag * sensitivity.fatigueBuildup * dampingFactor
      raw.goalCommitment = -0.045 * commitmentHit

      const consecutiveFailures = Math.min(INTERNAL_STATE_LIMITS.maxStreakCount, streaks.consecutiveFailures + 1)
      nextStreaks = Object.freeze({
        consecutiveSuccesses: 0,
        consecutiveFailures,
        consecutiveDiscoveries: 0,
        peakFailureStreak: Math.max(streaks.peakFailureStreak, consecutiveFailures),
        peakSuccessStreak: streaks.peakSuccessStreak,
      })
      nextCooldowns = Object.freeze({
        ...cooldowns,
        failureBurstCount: Math.min(INTERNAL_STATE_LIMITS.maxStreakCount, prevBurstCount + 1),
        failureBurstUntilTick: tick + config.cooldowns.failureBurstWindowTicks,
      })
      break
    }

    case 'inactivity': {
      const unitScale = clampUnit(event.elapsedTicks / 30, 'inactivityScale')
      if (event.intentional) {
        // Intentional waiting/pacing gently relieves cognitive load rather than building friction.
        raw.mentalFatigue = -0.035 * unitScale * Math.sqrt(sensitivity.recoveryGain)
        raw.frustration = -0.02 * unitScale * Math.sqrt(sensitivity.frustrationDecay)
        raw.focus = -0.01 * unitScale / sensitivity.focusRetention
      } else {
        const friction = unitScale * sensitivity.inactivityFriction
        organicFrustrationCap = config.softFloors.maxInactivityFrustration
        raw.frustration = 0.05 * friction
        raw.focus = -0.065 * (unitScale / sensitivity.focusRetention)
        raw.morale = -0.03 * friction
        raw.goalCommitment = -0.035 * (unitScale / sensitivity.commitmentResilience)
        // Passive idleness eases exertion slightly without matching intentional recovery.
        raw.mentalFatigue = -0.012 * unitScale
        raw.confidence = -0.015 * friction
      }
      break
    }

    case 'deadline': {
      if (event.cleared) {
        nextDeadline = Object.freeze({
          targetTick: null,
          totalWindowTicks: null,
          subjectId: null,
          lastObservedTick: tick,
        })
        raw.perceivedUrgency = -Math.min(config.maxStepDelta, values.perceivedUrgency)
        raw.mentalFatigue = -0.025 * Math.sqrt(sensitivity.recoveryGain)
        raw.frustration = -0.02 * Math.sqrt(sensitivity.frustrationDecay)
      } else {
        const horizon = Math.max(1, event.totalWindowTicks ?? config.deadlineHorizonTicks)
        const targetTick = Math.min(INTERNAL_STATE_LIMITS.maxTick, tick + event.remainingTicks)
        const proximity = computeDeadlineProximity(event.remainingTicks, horizon)
        const targetUrgency = clampUnit(proximity * sensitivity.deadlineSensitivity, 'targetUrgency')
        nextDeadline = Object.freeze({
          targetTick,
          totalWindowTicks: horizon,
          subjectId: event.subjectId ?? null,
          lastObservedTick: tick,
        })
        raw.perceivedUrgency = normalizeZero(targetUrgency - values.perceivedUrgency)
        // Approaching deadlines sharpen focus and commitment within bounds; high pressure adds fatigue.
        const pressure = proximity * sensitivity.deadlineSensitivity
        raw.focus = 0.045 * pressure * Math.sqrt(sensitivity.focusRetention)
        raw.goalCommitment = 0.055 * pressure * Math.sqrt(sensitivity.commitmentResilience)
        if (pressure >= 0.55) {
          raw.mentalFatigue = 0.035 * (pressure - 0.55) * 2 * sensitivity.fatigueBuildup
        }
      }
      break
    }

    case 'recovery': {
      const mag = event.magnitude
      const inRecoveryCooldown = tick < cooldowns.recoveryReadyAtTick
      const repeatCount = inRecoveryCooldown ? cooldowns.recoveryRepeatCount : 0
      if (inRecoveryCooldown) {
        // Spamming recovery during cooldown still works softly but cannot instantly full-reset state.
        dampingFactor = Math.max(0.15, config.cooldowns.recoveryMinEffectiveness * 0.4)
        cooldownAttenuated = true
      } else {
        // Guarantee a positive recovery effectiveness floor even after severe setbacks or fatigue.
        dampingFactor = Math.max(config.cooldowns.recoveryMinEffectiveness, sensitivity.recoveryGain)
        if (config.cooldowns.recoveryCooldownTicks > 0) {
          cooldownActivated = true
        }
      }

      const base = mag * dampingFactor
      switch (event.recoveryKind) {
        case 'rest':
          raw.mentalFatigue = -0.15 * base
          raw.frustration = -0.08 * base
          raw.focus = 0.075 * base
          raw.morale = 0.055 * base
          raw.confidence = 0.03 * base
          raw.goalCommitment = 0.035 * base
          break
        case 'relief':
          raw.mentalFatigue = -0.1 * base
          raw.frustration = -0.12 * base
          raw.morale = 0.08 * base
          raw.confidence = 0.055 * base
          raw.focus = 0.055 * base
          raw.goalCommitment = 0.045 * base
          break
        case 'replan': {
          if (!inRecoveryCooldown) {
            dampingFactor = Math.max(config.cooldowns.recoveryMinEffectiveness, sensitivity.replanRelief)
          }
          const replanScale = mag * dampingFactor
          raw.frustration = -0.11 * replanScale
          raw.focus = 0.085 * replanScale
          raw.confidence = 0.05 * replanScale
          raw.morale = 0.04 * replanScale
          raw.goalCommitment = 0.065 * replanScale
          raw.mentalFatigue = -0.04 * replanScale
          break
        }
        case 'socialSupport': {
          if (!inRecoveryCooldown) {
            dampingFactor = Math.max(config.cooldowns.recoveryMinEffectiveness, sensitivity.socialSupportGain)
          }
          const socialScale = mag * dampingFactor
          raw.morale = 0.11 * socialScale
          raw.confidence = 0.075 * socialScale
          raw.frustration = -0.095 * socialScale
          raw.goalCommitment = 0.07 * socialScale
          raw.mentalFatigue = -0.055 * socialScale
          raw.focus = 0.04 * socialScale
          break
        }
      }

      // Meaningful recovery breaks active failure streak pressure so agents can rebound cleanly.
      const failureStreakAfter = Math.max(0, streaks.consecutiveFailures - 1)
      nextStreaks = Object.freeze({
        ...streaks,
        consecutiveFailures: failureStreakAfter,
      })
      nextCooldowns = Object.freeze({
        ...cooldowns,
        recoveryReadyAtTick: tick + config.cooldowns.recoveryCooldownTicks,
        recoveryRepeatCount: Math.min(INTERNAL_STATE_LIMITS.maxStreakCount, repeatCount + 1),
        // Recovery also relieves the active failure burst counter.
        failureBurstCount: Math.max(0, cooldowns.failureBurstCount - 1),
      })
      break
    }
  }

  const next = {} as Record<InternalStateKey, number>
  const clampedKeys: InternalStateKey[] = []
  for (const key of INTERNAL_STATE_KEYS) {
    const applied = applySoftBoundedDelta(key, values[key], raw[key], config, organicFrustrationCap)
    next[key] = applied.next
    if (applied.clamped) clampedKeys.push(key)
  }

  return {
    values: Object.freeze(next),
    clampedKeys: Object.freeze(clampedKeys),
    cooldowns: nextCooldowns,
    cooldownAttenuated,
    cooldownActivated,
    dampingFactor: normalizeZero(dampingFactor),
    deadline: nextDeadline,
    streaks: nextStreaks,
  }
}
