import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '../../../packages/content/src/catalog/index'
import { createSimulation } from '../../../packages/core/src/index'
import { deriveRunSummaryFromParts } from '../../../apps/web/src/arena/deriveViewModel'
import { deriveChronicle } from '../../../apps/web/src/results/chronicle'
import type { Event } from '../../../packages/schema/src/index'

describe('live simulation chronicle', () => {
  it('derives evidence-traceable claims from recorded events and snapshots', () => {
    const simulation = createSimulation(course, 'run:story-live')
    const initialSnapshot = simulation.snapshot()
    const events: Event[] = []
    for (let tick = 0; tick < 25; tick++) {
      simulation.step()
      events.push(...simulation.events().filter(event => event.type !== 'commandRejected'))
    }
    const finalSnapshot = simulation.snapshot()
    const telemetry = simulation.telemetry()
    const summary = deriveRunSummaryFromParts(
      'run:story-live', finalSnapshot.tick, finalSnapshot, events, course,
    )
    const chronicle = deriveChronicle({
      config: course,
      events,
      initialSnapshot,
      finalSnapshot,
      telemetry,
      summary,
    })

    expect(chronicle.coverage.eventCount).toBe(events.length)
    expect(chronicle.coverage.hasInitialSnapshot).toBe(true)
    expect(chronicle.coverage.hasFinalSnapshot).toBe(true)
    expect(chronicle.coverage.hasTelemetry).toBe(true)
    expect(chronicle.coverage.hasV3History).toBe(false)
    expect(chronicle.claims.some(claim => claim.category === 'configuration')).toBe(true)
    expect(chronicle.claims.some(claim => claim.category === 'decision'
      || claim.category === 'strategy' || claim.category === 'social')).toBe(true)
    expect(chronicle.claims.some(claim => claim.sources.some(source => source.kind === 'event'))).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.category === 'initial-configuration')).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.category === 'temporary-state')).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.sources.some(source => source.kind === 'snapshot' && source.ref.includes('.traits')))).toBe(false)
    expect(chronicle.limitations.join(' ')).toContain('Legacy V1 record')

    for (const claim of chronicle.claims) {
      expect(claim.sources.length).toBeGreaterThan(0)
      expect(claim.seekTick).toBeGreaterThanOrEqual(0)
      expect(claim.seekTick).toBeLessThanOrEqual(chronicle.coverage.throughTick ?? 0)
      for (const source of claim.sources) {
        expect(source.ref.length).toBeGreaterThan(0)
        if (source.tick !== null) expect(source.tick).toBeLessThanOrEqual(claim.tick)
      }
    }
  })
})
