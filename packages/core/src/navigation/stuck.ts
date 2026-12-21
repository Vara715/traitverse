import type { Point } from '../physics/movement'
import type { StuckCheckInput, StuckCheckResult, StuckConfig, StuckSample, StuckState } from './types'

const EPSILON = 1e-9

export function defaultStuckConfig(radius = 0.5, overrides?: Partial<StuckConfig>): StuckConfig {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 0.5
  return {
    windowTicks: 18,
    minExpectedDistance: safeRadius * 2,
    minDisplacement: safeRadius * 0.5,
    minProgressRatio: 0.15,
    requiredStuckWindows: 2,
    cooldownTicks: 6,
    minStepExpectedDistance: safeRadius * 0.02,
    agentRadius: safeRadius,
    ...overrides,
  }
}

export function createStuckState(initialTick = 0): StuckState {
  return {
    samples: [],
    consecutiveStuckCount: 0,
    lastProgressTick: initialTick,
    lastInvalidationTick: null,
    isStuck: false,
  }
}

export function resetStuckState(tick = 0): StuckState {
  return createStuckState(tick)
}

function inferContactPoint(input: StuckCheckInput, agentRadius: number): Point | null {
  let dirX = 0
  let dirY = 0
  if (input.intendedTarget) {
    dirX = input.intendedTarget.x - input.position.x
    dirY = input.intendedTarget.y - input.position.y
  } else if (input.intendedVelocity) {
    dirX = input.intendedVelocity.x
    dirY = input.intendedVelocity.y
  }
  const len = Math.hypot(dirX, dirY)
  if (len <= EPSILON) return null
  const reach = Math.max(agentRadius, 0.25)
  return {
    x: input.position.x + (dirX / len) * reach,
    y: input.position.y + (dirY / len) * reach,
  }
}

/**
 * Pure deterministic stuck detector. Repeated low displacement relative to
 * intended travel triggers route invalidation without inspecting hidden
 * authoritative obstacles.
 */
export function updateStuckDetector(
  state: StuckState,
  input: StuckCheckInput,
  configOverrides?: Partial<StuckConfig>,
): StuckCheckResult {
  const config = defaultStuckConfig(configOverrides?.agentRadius ?? 0.5, configOverrides)
  const expectedStep = Math.max(0, input.expectedDistance)

  // Resting, waiting, or idle agents must never be classified as stuck.
  if (!input.active || expectedStep < config.minStepExpectedDistance) {
    return {
      state: {
        samples: [],
        consecutiveStuckCount: 0,
        lastProgressTick: input.tick,
        lastInvalidationTick: state.lastInvalidationTick,
        isStuck: false,
      },
      stuck: false,
      shouldInvalidate: false,
      displacement: 0,
      expectedDistance: 0,
      progressRatio: 1,
      contactPoint: null,
    }
  }

  const nextSamples: StuckSample[] = [
    ...state.samples,
    {
      tick: input.tick,
      position: { x: input.position.x, y: input.position.y },
      expectedDistance: expectedStep,
    },
  ]

  const oldest = nextSamples[0]
  if (!oldest || nextSamples.length < 2) {
    return {
      state: { ...state, samples: nextSamples },
      stuck: false,
      shouldInvalidate: false,
      displacement: 0,
      expectedDistance: 0,
      progressRatio: 1,
      contactPoint: null,
    }
  }

  const elapsedTicks = input.tick - oldest.tick
  if (elapsedTicks < Math.max(1, config.windowTicks - 1)) {
    return {
      state: { ...state, samples: nextSamples },
      stuck: false,
      shouldInvalidate: false,
      displacement: Math.hypot(input.position.x - oldest.position.x, input.position.y - oldest.position.y),
      expectedDistance: 0,
      progressRatio: 1,
      contactPoint: null,
    }
  }

  // Sum expected step distances over the evaluated window (excluding oldest anchor).
  let totalExpected = 0
  for (let i = 1; i < nextSamples.length; i++) {
    totalExpected += nextSamples[i]?.expectedDistance ?? 0
  }
  const displacement = Math.hypot(input.position.x - oldest.position.x, input.position.y - oldest.position.y)
  const progressRatio = totalExpected > EPSILON ? displacement / totalExpected : 1

  const windowStalled =
    totalExpected >= config.minExpectedDistance &&
    (displacement < config.minDisplacement || progressRatio < config.minProgressRatio)

  if (!windowStalled) {
    const trimmed = nextSamples.slice(1)
    return {
      state: {
        samples: trimmed,
        consecutiveStuckCount: 0,
        lastProgressTick: input.tick,
        lastInvalidationTick: state.lastInvalidationTick,
        isStuck: false,
      },
      stuck: false,
      shouldInvalidate: false,
      displacement,
      expectedDistance: totalExpected,
      progressRatio,
      contactPoint: null,
    }
  }

  // Start a fresh window after counting a stalled window so requiredStuckWindows
  // truly requires repeated lack of movement across distinct windows.
  const nextCount = state.consecutiveStuckCount + 1
  const cooldownElapsed =
    state.lastInvalidationTick === null || input.tick - state.lastInvalidationTick >= config.cooldownTicks
  const shouldInvalidate = nextCount >= Math.max(1, config.requiredStuckWindows) && cooldownElapsed

  return {
    state: {
      samples: [{ tick: input.tick, position: { x: input.position.x, y: input.position.y }, expectedDistance: 0 }],
      consecutiveStuckCount: nextCount,
      lastProgressTick: state.lastProgressTick,
      lastInvalidationTick: shouldInvalidate ? input.tick : state.lastInvalidationTick,
      isStuck: true,
    },
    stuck: true,
    shouldInvalidate,
    displacement,
    expectedDistance: totalExpected,
    progressRatio,
    contactPoint: inferContactPoint(input, config.agentRadius),
  }
}
