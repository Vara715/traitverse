import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import {
  EPISODIC_MEMORY_LIMITS,
  clearEpisodicMemory,
  createEpisodicMemory,
  decayEpisodicMemory,
  drainEpisodicEvents,
  getEpisodeById,
  queryEpisodes,
  recordEpisode,
  resolveEpisodeCapacity,
  restoreEpisodicMemory,
  serializeEpisodicMemory,
  snapshotEpisodicMemory,
  summarizeEpisodicMemory,
} from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const runA: RunId = 'run:ep-a'
const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'
const goalId: ObjectId = 'object:exit'

describe('bounded episodic memory', () => {
  it('scales episode capacity cleanly with memoryCapacity and enforces hard caps', () => {
    const low = createEpisodicMemory(adaId, runA, { memoryCapacity: 0 })
    const mid = createEpisodicMemory(adaId, runA, { memoryCapacity: 0.5 })
    const high = createEpisodicMemory(adaId, runA, { memoryCapacity: 1 })
    const fixed = createEpisodicMemory(adaId, runA, {
      memoryCapacity: 1,
      config: { scaleByCapability: false, baseCapacity: 24 },
    })

    expect(low.capacity).toBe(EPISODIC_MEMORY_LIMITS.minCapacity)
    expect(mid.capacity).toBe(EPISODIC_MEMORY_LIMITS.defaultBaseCapacity)
    expect(high.capacity).toBe(EPISODIC_MEMORY_LIMITS.maxCapacity)
    expect(fixed.capacity).toBe(24)
    expect(resolveEpisodeCapacity(low.config, 0)).toBe(16)
    expect(resolveEpisodeCapacity(low.config, 0.5)).toBe(64)
    expect(resolveEpisodeCapacity(low.config, 1)).toBe(112)
    expect(() =>
      createEpisodicMemory(adaId, runA, { config: { maxCapacity: EPISODIC_MEMORY_LIMITS.hardMaxEpisodes + 1 } }),
    ).toThrow(RangeError)
  })

  it('clamps reward, salience, and confidence while rejecting invalid inputs', () => {
    const memory = createEpisodicMemory(adaId, runA)
    const res = recordEpisode(memory, {
      tick: 5,
      kind: 'milestone',
      outcome: 'success',
      reward: 3.5,
      salience: 2,
      confidence: -0.25,
      actionId: 'walk',
      subjectId: goalId,
      tags: ['Shortcut', 'exploration', 'shortcut'],
      evidenceRef: { decisionTick: 5, eventSequence: 12, detail: 'crossed goal' },
    })

    expect(res.rewardClamped).toBe(true)
    expect(res.salienceClamped).toBe(true)
    expect(res.confidenceClamped).toBe(true)
    expect(res.episode.reward).toBe(1)
    expect(res.episode.salience).toBe(1)
    expect(res.episode.confidence).toBe(0)
    expect(res.episode.tags).toEqual(['exploration', 'shortcut'])
    expect(Object.isFrozen(res.episode)).toBe(true)
    expect(Object.isFrozen(res.episode.tags)).toBe(true)
    expect(res.episode.evidenceRef).toEqual({ decisionTick: 5, eventSequence: 12, detail: 'crossed goal' })

    expect(() =>
      recordEpisode(memory, { tick: 6, kind: 'actionOutcome', outcome: 'success', reward: Number.NaN }),
    ).toThrow(RangeError)
    expect(() =>
      recordEpisode(memory, { tick: 6, kind: 'actionOutcome', outcome: 'success', reward: 0, actionId: 'BAD ID' }),
    ).toThrow()
    expect(() =>
      recordEpisode(memory, {
        tick: 6,
        kind: 'actionOutcome',
        outcome: 'success',
        reward: 0,
        tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
      }),
    ).toThrow(RangeError)
  })

  it('evicts deterministically by salienceRecency and fifo policies while tracking counts', () => {
    const salienceMem = createEpisodicMemory(adaId, runA, {
      config: { scaleByCapability: false, baseCapacity: 3, evictionPolicy: 'salienceRecency' },
    })
    const milestone = recordEpisode(salienceMem, {
      tick: 1,
      kind: 'milestone',
      outcome: 'success',
      reward: 1,
      salience: 1,
      confidence: 1,
      tags: ['milestone'],
    }).episode
    recordEpisode(salienceMem, { tick: 2, kind: 'observation', outcome: 'neutral', reward: 0, salience: 0.1 })
    recordEpisode(salienceMem, { tick: 3, kind: 'observation', outcome: 'neutral', reward: 0, salience: 0.2 })
    const fourth = recordEpisode(salienceMem, { tick: 4, kind: 'discovery', outcome: 'success', reward: 0.5, salience: 0.6 })

    expect(fourth.evicted).toHaveLength(1)
    expect(fourth.evicted[0]?.tick).toBe(2)
    expect(getEpisodeById(salienceMem, milestone.id)).not.toBeNull()
    expect(salienceMem.totalRecorded).toBe(4)
    expect(salienceMem.totalEvicted).toBe(1)

    const fifoMem = createEpisodicMemory(adaId, runA, {
      config: { scaleByCapability: false, baseCapacity: 2, evictionPolicy: 'fifo' },
    })
    const first = recordEpisode(fifoMem, { tick: 1, kind: 'milestone', outcome: 'success', reward: 1, salience: 1 }).episode
    recordEpisode(fifoMem, { tick: 2, kind: 'observation', outcome: 'neutral', reward: 0, salience: 0.1 })
    const third = recordEpisode(fifoMem, { tick: 3, kind: 'observation', outcome: 'neutral', reward: 0, salience: 0.1 })

    expect(third.evicted.map((e) => e.id)).toEqual([first.id])
  })

  it('decays confidence idempotently in exponential mode and forgets below threshold', () => {
    const a = createEpisodicMemory(adaId, runA, {
      config: { halfLifeTicks: 100, forgetThreshold: 0.1 },
    })
    const b = createEpisodicMemory(adaId, runA, {
      config: { halfLifeTicks: 100, forgetThreshold: 0.1 },
    })
    const epA = recordEpisode(a, { tick: 0, kind: 'discovery', outcome: 'success', reward: 0.4, confidence: 0.8 }).episode
    const epB = recordEpisode(b, { tick: 0, kind: 'discovery', outcome: 'success', reward: 0.4, confidence: 0.8 }).episode

    decayEpisodicMemory(a, 50)
    decayEpisodicMemory(a, 150)
    decayEpisodicMemory(b, 150)

    const gotA = getEpisodeById(a, epA.id)
    const gotB = getEpisodeById(b, epB.id)
    expect(gotA?.confidence).toBeCloseTo(gotB?.confidence ?? 0, 12)
    expect(gotA?.confidence).toBeCloseTo(0.8 * Math.pow(0.5, 1.5), 12)

    const forgotten = decayEpisodicMemory(a, 400)
    expect(forgotten).toHaveLength(1)
    expect(a.entries).toHaveLength(0)
    expect(a.totalDecayed).toBe(1)

    const linear = createEpisodicMemory(adaId, runA, {
      config: { decayMode: 'linear', linearDecayPerTick: 0.01, forgetThreshold: 0.25 },
    })
    recordEpisode(linear, { tick: 10, kind: 'rest', outcome: 'success', reward: 0.2, confidence: 0.8 })
    decayEpisodicMemory(linear, 50)
    expect(linear.entries[0]?.confidence).toBeCloseTo(0.4, 12)
    decayEpisodicMemory(linear, 70)
    expect(linear.entries).toHaveLength(0)
  })

  it('filters queries, emits bounded detached events, round-trips serialization, and clears cleanly', () => {
    const memory = createEpisodicMemory(adaId, runA, {
      config: { maxEventBuffer: 3 },
    })
    recordEpisode(memory, {
      tick: 1,
      kind: 'social',
      outcome: 'success',
      reward: 0.6,
      salience: 0.7,
      counterpartAgentId: solId,
      tags: ['cooperative', 'alliance'],
    })
    recordEpisode(memory, {
      tick: 5,
      kind: 'actionOutcome',
      outcome: 'failure',
      reward: -0.5,
      salience: 0.9,
      actionId: 'solve_puzzle',
      contextKey: 'solve_puzzle|energy:low',
      tags: ['puzzle', 'setback'],
    })
    recordEpisode(memory, {
      tick: 10,
      kind: 'discovery',
      outcome: 'success',
      reward: 0.8,
      salience: 0.5,
      actionId: 'explore',
      tags: ['exploration'],
    })
    recordEpisode(memory, {
      tick: 15,
      kind: 'social',
      outcome: 'partial',
      reward: 0.2,
      salience: 0.4,
      counterpartAgentId: solId,
      tags: ['cooperative'],
    })

    const social = queryEpisodes(memory, { counterpartAgentId: solId, allTags: ['cooperative'], order: 'chronological' })
    expect(social.map((e) => e.tick)).toEqual([1, 15])
    const bySalience = queryEpisodes(memory, { order: 'salience', limit: 2 })
    expect(bySalience.map((e) => e.tick)).toEqual([5, 1])

    const summary = summarizeEpisodicMemory(memory)
    expect(summary.count).toBe(4)
    expect(summary.countsByKind.social).toBe(2)
    expect(summary.countsByTag.cooperative).toBe(2)

    const snapshot = snapshotEpisodicMemory(memory)
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.episodes)).toBe(true)
    expect(snapshot.summary.totalRecorded).toBe(4)

    const events = drainEpisodicEvents(memory)
    expect(events).toHaveLength(3)
    expect(events.map((e) => e.sequence)).toEqual([2, 3, 4])
    expect(drainEpisodicEvents(memory)).toEqual([])

    const serialized = serializeEpisodicMemory(memory)
    const restored = restoreEpisodicMemory(JSON.parse(JSON.stringify(serialized)))
    expect(snapshotEpisodicMemory(restored)).toEqual(snapshot)

    expect(() =>
      restoreEpisodicMemory({
        ...serialized,
        entries: [{ ...serialized.entries[0]!, reward: 9 }],
      }),
    ).toThrow(RangeError)

    const cleared = clearEpisodicMemory(memory)
    expect(cleared).toBe(4)
    expect(memory.entries).toHaveLength(0)
    expect(memory.totalRecorded).toBe(0)
    expect(memory.totalEvicted).toBe(0)
    expect(memory.totalDecayed).toBe(0)
    expect(memory.nextEpisodeSeq).toBe(1)
  })
})
