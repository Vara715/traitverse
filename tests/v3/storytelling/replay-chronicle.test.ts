import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '../../../packages/content/src/catalog/index'
import { recordReplay } from '../../../packages/core/src/replay/index'
import { deriveChronicle } from '../../../apps/web/src/results/chronicle'
import { createReplayPlayer } from '../../../apps/web/src/replays/player'
import { hasReplaySeekListener, registerReplaySeek, requestReplaySeek } from '../../../apps/web/src/replays/seekBridge'

describe('replay storytelling integration', () => {
  const replay = recordReplay(course, { runId: 'run:story', throughTick: 10, checkpointInterval: 5 })

  it('reconstructs full exact recording and derives event-traceable chronicle claims', () => {
    const player = createReplayPlayer(replay)
    const recording = player.getFullRecording()
    expect(recording).not.toBeNull()
    expect(recording!.mode).toBe('exact')
    expect(recording!.config).toEqual(replay.initialConfig)
    expect(recording!.initialSnapshot?.tick).toBe(0)
    expect(recording!.finalSnapshot?.tick).toBe(replay.throughTick)
    expect(recording!.events.length).toBeGreaterThan(0)
    expect(recording!.eventsUnavailableReason).toBeNull()
    expect(player.getFullRecording()).toBe(recording)

    const chronicle = deriveChronicle({
      ...recording!,
      telemetry: null,
      summary: null,
      legacyReason: recording!.eventsUnavailableReason,
    })
    expect(chronicle.coverage.eventCount).toBe(recording!.events.length)
    expect(chronicle.coverage.hasV3History).toBe(false)
    expect(chronicle.coverage.isLegacy).toBe(true)
    expect(chronicle.limitations.join(' ')).toMatch(/Learning, social and capability telemetry/)
    expect(chronicle.claims.every(claim => claim.sources.length > 0)).toBe(true)
    expect(chronicle.claims.some(claim => claim.category === 'configuration')).toBe(true)
    expect(chronicle.claims.some(claim => claim.category === 'run-outcome')).toBe(false)
    for (const claim of chronicle.claims) {
      expect(player.seek(claim.seekTick)).toBe(true)
      expect(player.getState().tick).toBe(claim.seekTick)
    }
    player.dispose()
  })

  it('uses honest snapshot-only fallback without inventing events, telemetry or traits', () => {
    const player = createReplayPlayer({ ...replay, engineVersion: '0.8.0' })
    expect(player.getState().mode).toBe('snapshot-only')
    const recording = player.getFullRecording()
    expect(recording!.mode).toBe('snapshot-only')
    expect(recording!.events).toEqual([])
    expect(recording!.config).toBeNull()
    expect(recording!.eventsUnavailableReason).toMatch(/Events are not stored in V1 replays/)
    expect(recording!.initialSnapshot).not.toBeNull()
    expect(recording!.finalSnapshot).not.toBeNull()

    const chronicle = deriveChronicle({ ...recording!, telemetry: null, summary: null, legacyReason: recording!.eventsUnavailableReason })
    expect(chronicle.coverage.isLegacy).toBe(true)
    expect(chronicle.coverage.hasV3History).toBe(false)
    expect(chronicle.limitations.join(' ')).toMatch(/No event history|Legacy V1 record/)
    expect(chronicle.claims.every(claim => claim.sources.length > 0)).toBe(true)
    expect(chronicle.stateFacts.some(fact => fact.category === 'emergent-trait')).toBe(false)
    expect(chronicle.stateFacts.some(fact => fact.category === 'capability')).toBe(false)
    player.dispose()
  })

  it('routes seek requests to registered replay players', () => {
    const player = createReplayPlayer(replay)
    expect(hasReplaySeekListener()).toBe(false)
    const unregister = registerReplaySeek(tick => player.seek(tick))
    expect(hasReplaySeekListener()).toBe(true)
    expect(requestReplaySeek(7)).toBe(true)
    expect(player.getState().tick).toBe(7)
    unregister()
    expect(hasReplaySeekListener()).toBe(false)
    expect(requestReplaySeek(2)).toBe(false)
    player.dispose()
  })
})
