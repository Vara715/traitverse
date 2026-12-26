import { describe, expect, it } from 'vitest'
import type { RendererMetadata } from '@traitverse/renderer/index'
import type { Snapshot } from '@traitverse/schema/index'
import {
  deriveActionOverlay,
  deriveStatusLabel,
  formatBytesCompact,
  formatElapsed,
} from './actionSummary'

const META: RendererMetadata = {
  worldWidth: 120,
  worldHeight: 72,
  scenarioName: 'Obstacle Course',
  characters: [
    { id: 'ada', name: 'Ada', color: '#0072b2' },
    { id: 'sol', name: 'Sol', color: '#d55e00' },
  ],
}

function makeSnapshot(): Snapshot {
  return {
    runId: 'run:summary',
    tick: 60,
    status: 'running',
    agents: [
      {
        id: 'agent:ada',
        position: { x: 40, y: 20 },
        radius: 1.8,
        energy: 0.64,
        result: { status: 'active' },
        lastDecision: {
          tick: 60,
          agentId: 'agent:ada',
          observations: [],
          selected: 'flip_switch',
          alternatives: [
            {
              feasible: true,
              actionId: 'flip_switch',
              utility: 2.35,
              factors: {
                progress: 1.8,
                personality: 0.2,
                learned: 0.1,
                social: 0.4,
                information: 0,
                cost: -0.15,
                uncertainty: 0,
                repeatedFailure: 0,
                noise: 0,
              },
            },
          ],
        },
      },
      {
        id: 'agent:sol',
        position: { x: 88, y: 30 },
        radius: 1.8,
        energy: 0.81,
        result: { status: 'finished', finishTick: 52 },
        lastDecision: null,
      },
    ],
    objects: [],
  }
}

describe('capture actionSummary helpers', () => {
  it('derives readable selected-agent action overlays using resolved action names and top decision factor', () => {
    const names = new Map([['flip_switch', 'Activate gate switch']])
    const overlay = deriveActionOverlay(makeSnapshot(), META, 'agent:ada', names)
    expect(overlay).not.toBeNull()
    expect(overlay?.title).toBe('Ada')
    expect(overlay?.actionLabel).toBe('Activate gate switch')
    expect(overlay?.detail).toContain('progress')
    expect(overlay?.statusTag).toBe('Active')
    expect(overlay?.energy).toBeCloseTo(0.64, 2)
  })

  it('derives finished status and auto active-cluster summary when no agent is selected', () => {
    const finished = deriveActionOverlay(makeSnapshot(), META, 'agent:sol')
    expect(finished?.statusTag).toBe('Finished')
    expect(finished?.actionLabel).toContain('tick 52')

    const auto = deriveActionOverlay(makeSnapshot(), META, null)
    expect(auto?.statusTag).toBe('Auto')
    expect(auto?.title).toContain('Ada')
    expect(auto?.detail).toContain('1 active')
    expect(auto?.detail).toContain('1 finished')
  })

  it('formats status labels, elapsed durations, and byte sizes concisely', () => {
    expect(deriveStatusLabel({ sourceKind: 'live', tick: 60, paused: false })).toBe('LIVE · t=60 · 00:02.0')
    expect(deriveStatusLabel({ sourceKind: 'replay', tick: 30, throughTick: 180, paused: true })).toBe(
      'REPLAY PAUSED · t=30 / 180 · 00:01.0',
    )
    expect(formatElapsed(65_400)).toBe('01:05.4')
    expect(formatBytesCompact(0)).toBe('0 B')
    expect(formatBytesCompact(1536)).toBe('1.5 KB')
    expect(formatBytesCompact(2 * 1024 * 1024)).toBe('2.00 MB')
  })
})
