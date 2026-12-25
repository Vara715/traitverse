import { TICKS_PER_SECOND } from '@traitverse/schema/index'
import type { AgentId, RunId, Snapshot } from '@traitverse/schema/index'
import type {
  InterpolatedAgent,
  InterpolatedFrame,
  PlaybackSpeed,
  PositionSource,
  SetSnapshotOptions,
} from './types'

const MIN_TRANSITION_MS = 16
const MAX_TRANSITION_MS = 250

interface Point {
  readonly x: number
  readonly y: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function cloneSnapshotView(snapshot: Snapshot): Snapshot {
  return {
    runId: snapshot.runId,
    tick: snapshot.tick,
    status: snapshot.status,
    agents: snapshot.agents.map((agent) => ({
      id: agent.id,
      position: { x: agent.position.x, y: agent.position.y },
      radius: agent.radius,
      energy: agent.energy,
      result: agent.result.status === 'finished'
        ? { status: 'finished', finishTick: agent.result.finishTick }
        : { status: agent.result.status },
      lastDecision: agent.lastDecision,
    })),
    objects: snapshot.objects.map((object) => ({
      id: object.id,
      kind: object.kind,
      position: { x: object.position.x, y: object.position.y },
      width: object.width,
      height: object.height,
      active: object.active,
    })),
  }
}

export interface TrailPoint {
  readonly x: number
  readonly y: number
}

/**
 * Pure, read-only snapshot interpolation buffer.
 * - Never mutates input snapshots.
 * - Never extrapolates beyond the latest authoritative snapshot.
 * - Snaps immediately on run change, pause, ended state, or explicit immediate updates.
 */
export class SnapshotInterpolator {
  private current: Snapshot | null = null
  private previousPositions: Map<AgentId, Point> | null = null
  private previousTick: number | null = null
  private transitionStartMs = 0
  private transitionDurationMs = 1000 / TICKS_PER_SECOND
  private paused = true
  private reducedMotion = false
  private speed: PlaybackSpeed = 1
  private lastSampledRunId: RunId | null = null

  private readonly trails = new Map<AgentId, TrailPoint[]>()
  private readonly maxTrailPoints: number

  constructor(maxTrailPoints = 28) {
    this.maxTrailPoints = Math.max(2, maxTrailPoints)
  }

  clear(): void {
    this.current = null
    this.previousPositions = null
    this.previousTick = null
    this.transitionStartMs = 0
    this.lastSampledRunId = null
    this.trails.clear()
  }

  setPlayback(paused: boolean, speed: PlaybackSpeed, nowMs = 0): void {
    this.speed = speed
    const wasPaused = this.paused
    this.paused = paused
    if (paused && this.current) {
      this.previousPositions = null
      this.previousTick = null
      this.transitionStartMs = nowMs
    } else if (!paused && wasPaused) {
      this.transitionStartMs = nowMs
    }
  }

  setReducedMotion(enabled: boolean, nowMs = 0): void {
    this.reducedMotion = enabled
    if (enabled && this.current) {
      this.previousPositions = null
      this.previousTick = null
      this.transitionStartMs = nowMs
    }
  }

  push(snapshot: Snapshot, options?: SetSnapshotOptions): boolean {
    const nowMs = options?.nowMs ?? 0
    if (options?.paused !== undefined) this.paused = options.paused
    if (options?.speed !== undefined) this.speed = options.speed

    const immediate = options?.immediate === true
    const runChanged = this.current !== null && this.current.runId !== snapshot.runId

    if (this.current !== null && !runChanged && !immediate && snapshot.tick < this.current.tick) {
      return false
    }

    const detached = cloneSnapshotView(snapshot)

    if (runChanged || this.current === null) {
      this.trails.clear()
      this.previousPositions = null
      this.previousTick = null
      this.current = detached
      this.lastSampledRunId = detached.runId
      this.transitionStartMs = nowMs
      this.recordTrailPoints(detached)
      return true
    }

    const tickDelta = detached.tick - this.current.tick
    const shouldSnap =
      immediate ||
      this.paused ||
      this.reducedMotion ||
      detached.status === 'ended' ||
      tickDelta <= 0

    if (shouldSnap) {
      this.previousPositions = null
      this.previousTick = null
      this.current = detached
      this.transitionStartMs = nowMs
      if (tickDelta > 0) this.recordTrailPoints(detached)
      return true
    }

    // Start from the previously rendered positions so an early frame arrival
    // never pulls an agent backward, while staying strictly inside the convex
    // hull of committed snapshot positions.
    const priorAlpha = this.computeAlpha(nowMs)
    const startPositions = new Map<AgentId, Point>()
    for (const agent of this.current.agents) {
      const prev = this.previousPositions?.get(agent.id)
      if (prev) {
        startPositions.set(agent.id, {
          x: prev.x + (agent.position.x - prev.x) * priorAlpha,
          y: prev.y + (agent.position.y - prev.y) * priorAlpha,
        })
      } else {
        startPositions.set(agent.id, { x: agent.position.x, y: agent.position.y })
      }
    }

    this.previousPositions = startPositions
    this.previousTick = this.current.tick
    this.current = detached
    this.transitionStartMs = nowMs
    const nominalDuration = (tickDelta * 1000) / (TICKS_PER_SECOND * this.speed)
    this.transitionDurationMs = clamp(nominalDuration, MIN_TRANSITION_MS, MAX_TRANSITION_MS)
    this.recordTrailPoints(detached)
    return true
  }

  sample(nowMs: number): InterpolatedFrame | null {
    const current = this.current
    if (!current) return null

    const canInterpolate =
      !this.paused &&
      !this.reducedMotion &&
      current.status === 'running' &&
      this.previousPositions !== null &&
      this.previousTick !== null

    const alpha = canInterpolate ? this.computeAlpha(nowMs) : 1
    const frameSource: PositionSource = canInterpolate && alpha < 1 ? 'interpolated' : 'exact'

    const agents: InterpolatedAgent[] = current.agents.map((agent) => {
      const prev = canInterpolate ? this.previousPositions?.get(agent.id) : undefined
      if (!prev || alpha >= 1) {
        return {
          id: agent.id,
          x: agent.position.x,
          y: agent.position.y,
          authoritativeX: agent.position.x,
          authoritativeY: agent.position.y,
          radius: agent.radius,
          energy: agent.energy,
          result: agent.result.status === 'finished'
            ? { status: 'finished', finishTick: agent.result.finishTick }
            : { status: agent.result.status },
          positionSource: 'exact',
        }
      }
      return {
        id: agent.id,
        x: prev.x + (agent.position.x - prev.x) * alpha,
        y: prev.y + (agent.position.y - prev.y) * alpha,
        authoritativeX: agent.position.x,
        authoritativeY: agent.position.y,
        radius: agent.radius,
        energy: agent.energy,
        result: agent.result.status === 'finished'
          ? { status: 'finished', finishTick: agent.result.finishTick }
          : { status: agent.result.status },
        positionSource: 'interpolated',
      }
    })

    return {
      runId: current.runId,
      tick: current.tick,
      previousTick: canInterpolate ? this.previousTick : null,
      status: current.status,
      alpha,
      positionSource: frameSource,
      isExtrapolating: false,
      agents,
      objects: current.objects,
    }
  }

  getTrail(agentId: AgentId): readonly TrailPoint[] {
    return this.trails.get(agentId) ?? []
  }

  getRunId(): RunId | null {
    return this.lastSampledRunId
  }

  getLatestSnapshot(): Snapshot | null {
    return this.current
  }

  private computeAlpha(nowMs: number): number {
    if (this.transitionDurationMs <= 0) return 1
    return clamp((nowMs - this.transitionStartMs) / this.transitionDurationMs, 0, 1)
  }

  private recordTrailPoints(snapshot: Snapshot): void {
    const activeIds = new Set<AgentId>()
    for (const agent of snapshot.agents) {
      activeIds.add(agent.id)
      const existing = this.trails.get(agent.id)
      const last = existing && existing.length > 0 ? existing[existing.length - 1] : undefined
      if (
        last &&
        Math.hypot(agent.position.x - last.x, agent.position.y - last.y) < 0.35
      ) {
        continue
      }
      const next = existing ? existing : []
      next.push({ x: agent.position.x, y: agent.position.y })
      if (next.length > this.maxTrailPoints) {
        next.splice(0, next.length - this.maxTrailPoints)
      }
      if (!existing) this.trails.set(agent.id, next)
    }
    for (const id of this.trails.keys()) {
      if (!activeIds.has(id)) this.trails.delete(id)
    }
  }
}
