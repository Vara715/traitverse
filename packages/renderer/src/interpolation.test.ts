import type { Snapshot } from '@traitverse/schema/index'
import {
  clampCameraView,
  computeFitCamera,
  defaultCameraBounds,
  zoomAtScreenPoint,
} from './camera'
import { SnapshotInterpolator } from './interpolation'
import { hexColorToNumber } from './color'

// Keep Vitest's Node ambient types out of the ES2022/DOM renderer project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

function makeSnapshot(
  runId: `run:${string}`,
  tick: number,
  adaX: number,
  solX: number,
  status: Snapshot['status'] = 'running',
): Snapshot {
  return {
    runId,
    tick,
    status,
    agents: [
      {
        id: 'agent:ada',
        position: { x: adaX, y: 10 },
        radius: 1.8,
        energy: 0.9,
        result: status === 'ended' ? { status: 'dnf' } : { status: 'active' },
        lastDecision: null,
      },
      {
        id: 'agent:sol',
        position: { x: solX, y: 20 },
        radius: 1.8,
        energy: 0.8,
        result: status === 'ended' ? { status: 'dnf' } : { status: 'active' },
        lastDecision: null,
      },
    ],
    objects: [
      {
        id: 'object:goal_finish',
        kind: 'goal',
        position: { x: 110, y: 2 },
        width: 8,
        height: 68,
        active: true,
      },
    ],
  }
}

describe('SnapshotInterpolator', () => {
  it('interpolates continuously without mutating input snapshots or extrapolating', () => {
    const interpolator = new SnapshotInterpolator()
    const s0 = makeSnapshot('run:a', 0, 10, 10)
    const s1 = makeSnapshot('run:a', 1, 12, 14)

    expect(interpolator.push(s0, { paused: false, speed: 1, nowMs: 100 })).toBe(true)
    expect(interpolator.push(s1, { paused: false, speed: 1, nowMs: 100 })).toBe(true)

    // Mutating caller snapshots after push must not affect buffered state.
    s0.agents[0]!.position.x = 99
    s1.agents[0]!.position.x = 88

    const mid = interpolator.sample(100 + 50 / 3)
    expect(mid).not.toBeNull()
    expect(mid?.positionSource).toBe('interpolated')
    expect(mid?.isExtrapolating).toBe(false)
    expect(mid?.agents[0]?.x).toBeCloseTo(11, 2)
    expect(mid?.agents[1]?.x).toBeCloseTo(12, 2)
    expect(mid?.agents[0]?.authoritativeX).toBe(12)

    // Past nominal duration clamps to exact snapshot (no extrapolation).
    const late = interpolator.sample(500)
    expect(late?.positionSource).toBe('exact')
    expect(late?.alpha).toBe(1)
    expect(late?.agents[0]?.x).toBe(12)
    expect(late?.agents[1]?.x).toBe(14)
  })

  it('snaps immediately on pause, ended runs, and runId changes while clearing trails', () => {
    const interpolator = new SnapshotInterpolator()
    interpolator.push(makeSnapshot('run:a', 0, 10, 10), { paused: false, speed: 1, nowMs: 0 })
    interpolator.push(makeSnapshot('run:a', 1, 16, 18), { paused: false, speed: 1, nowMs: 10 })
    expect(interpolator.getTrail('agent:ada').length).toBeGreaterThanOrEqual(2)

    interpolator.setPlayback(true, 1, 15)
    const pausedFrame = interpolator.sample(15)
    expect(pausedFrame?.positionSource).toBe('exact')
    expect(pausedFrame?.agents[0]?.x).toBe(16)

    // Stale lower tick on same run is rejected unless immediate.
    expect(interpolator.push(makeSnapshot('run:a', 0, 2, 2), { nowMs: 20 })).toBe(false)

    // Ended snapshot snaps to exact authoritative coordinates.
    interpolator.push(makeSnapshot('run:a', 2, 20, 22, 'ended'), { paused: false, speed: 1, nowMs: 30 })
    const endedFrame = interpolator.sample(35)
    expect(endedFrame?.positionSource).toBe('exact')
    expect(endedFrame?.agents[0]?.x).toBe(20)

    // Resetting to a new runId clears trails and snaps.
    interpolator.push(makeSnapshot('run:b', 0, 10, 10), { paused: true, speed: 1, nowMs: 40 })
    expect(interpolator.getRunId()).toBe('run:b')
    expect(interpolator.getTrail('agent:ada')).toHaveLength(1)
  })

  it('snaps immediately without interpolation when reducedMotion is enabled', () => {
    const interpolator = new SnapshotInterpolator()
    interpolator.setReducedMotion(true, 0)
    interpolator.push(makeSnapshot('run:rm', 0, 10, 10), { paused: false, speed: 1, nowMs: 0 })
    interpolator.push(makeSnapshot('run:rm', 1, 20, 30), { paused: false, speed: 1, nowMs: 10 })

    const frame = interpolator.sample(15)
    expect(frame?.positionSource).toBe('exact')
    expect(frame?.alpha).toBe(1)
    expect(frame?.agents[0]?.x).toBe(20)
    expect(frame?.agents[1]?.x).toBe(30)
  })
})

describe('camera math and color parsing', () => {
  it('fits course bounds and keeps pointer world coordinates fixed when zooming', () => {
    const bounds = defaultCameraBounds(120, 72, 12, 40)
    const fit = computeFitCamera(bounds, 800, 500)
    expect(fit.view.centerX).toBe(720)
    expect(fit.view.centerY).toBe(432)
    expect(fit.view.zoom).toBeGreaterThan(0)

    const px = 250
    const py = 180
    const beforeX = fit.view.centerX + (px - 400) / fit.view.zoom
    const beforeY = fit.view.centerY + (py - 250) / fit.view.zoom

    const zoomed = zoomAtScreenPoint(fit.view, fit.view.zoom * 1.5, px, py, 800, 500, bounds, fit.minZoom, fit.maxZoom)
    const afterX = zoomed.centerX + (px - 400) / zoomed.zoom
    const afterY = zoomed.centerY + (py - 250) / zoomed.zoom
    expect(afterX).toBeCloseTo(beforeX, 5)
    expect(afterY).toBeCloseTo(beforeY, 5)

    const clamped = clampCameraView({ centerX: 99_999, centerY: -99_999, zoom: 100 }, bounds, fit.minZoom, fit.maxZoom)
    expect(clamped.zoom).toBe(fit.maxZoom)
    expect(clamped.centerX).toBeLessThan(99_999)
    expect(clamped.centerY).toBeGreaterThan(-99_999)
  })

  it('parses valid #RRGGBB colors and falls back safely for invalid strings', () => {
    expect(hexColorToNumber('#0072b2')).toBe(0x0072b2)
    expect(hexColorToNumber('invalid', 0x123456)).toBe(0x123456)
  })
})
