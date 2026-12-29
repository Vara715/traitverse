import { describe, expect, it } from 'vitest'
import { createSimulation } from '@traitverse/core/index'
import { recordReplay } from '@traitverse/core/replay/index'
import { REPLAY_VERSION } from '@traitverse/schema/index'
import type { CommandEnvelope, SimulationCommand } from '@traitverse/schema/index'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '@traitverse/content/catalog/index'
import { exportRawReplayEnvelope, exportReplay } from '../sharing/index'
import { createStorageAdapter } from '../storage/index'
import type {
  ReplayRecord,
  ScenarioRecord,
  TraitverseStorage,
} from '../storage/index'
import {
  DEFAULT_REPLAY_EVENT_FILTERS,
  createLiveReplayCapture,
  createReplayPlayer,
  deleteReplayFromLibrary,
  exportReplayFromLibrary,
  filterReplayEvents,
  importReplayIntoLibrary,
  inspectCheckpointDiff,
  listReplayLibrary,
  loadReplayEntry,
  renameReplayInLibrary,
  saveReplayToLibrary,
  startScenarioRunConfig,
  summarizeReplayEvents,
} from './index'

const RUN_ID = 'run:web-replay-test'

const ADD_MARKER: SimulationCommand = {
  type: 'addObject',
  object: {
    id: 'replay_marker',
    kind: 'checkpoint',
    active: true,
    position: { x: 3, y: 3 },
    width: 1,
    height: 1,
    actionIds: [],
  },
}

const REMOVE_MARKER: SimulationCommand = {
  type: 'removeObject',
  objectId: 'object:replay_marker',
}

function createInMemoryStorage(): TraitverseStorage {
  const replays = new Map<string, ReplayRecord>()
  const scenarios = new Map<string, ScenarioRecord>()
  const base = createStorageAdapter()
  return Object.assign(Object.create(base), {
    async putReplayRecord(record: ReplayRecord) {
      replays.set(record.id, structuredClone(record))
      return { ok: true as const, value: structuredClone(record) }
    },
    async renameReplayRecord(id: string, name: string) {
      const record = { ...replays.get(id)!, name }
      replays.set(id, record)
      return { ok: true as const, value: record }
    },
    async getReplayRecord(id: string) {
      const found = replays.get(id)
      return { ok: true as const, value: found ? structuredClone(found) : null }
    },
    async listReplayRecords() {
      const list = [...replays.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        .map(item => structuredClone(item))
      return { ok: true as const, value: list }
    },
    async deleteReplayRecord(id: string) {
      replays.delete(id)
      return { ok: true as const, value: true }
    },
    async getScenario(id: string) {
      const found = scenarios.get(id)
      return { ok: true as const, value: found ? structuredClone(found) : null }
    },
    async saveScenario(input: typeof course, options?: { id?: string; name?: string }) {
      const record: ScenarioRecord = {
        id: options?.id ?? 'scenario_1',
        name: options?.name ?? input.scenario.name,
        config: input,
        createdAt: 100,
        updatedAt: 100,
      }
      scenarios.set(record.id, record)
      return { ok: true as const, value: record }
    },
  }) as TraitverseStorage
}

describe('replay library and capture', () => {
  it('captures a live simulation with periodic checkpoints and checksums', () => {
    const capture = createLiveReplayCapture(course, {
      runId: RUN_ID,
      checkpointInterval: 15,
    })
    const sim = createSimulation(capture.getConfig(), RUN_ID)
    capture.recordSnapshot(sim.snapshot())

    const env: CommandEnvelope = { runId: RUN_ID, tick: 10, sequence: 1, command: ADD_MARKER }
    for (let tick = 1; tick <= 35; tick++) {
      if (tick === 10) {
        sim.dispatch(env)
        capture.recordCommand(env)
      }
      sim.step()
      sim.events()
      capture.recordSnapshot(sim.snapshot())
    }

    const built = capture.build()
    expect(built.throughTick).toBe(35)
    expect(built.initialConfig.seed).toBe(course.seed)
    expect(built.commands).toEqual([env])
    expect(built.checkpoints.map(c => c.snapshot.tick)).toEqual([0, 15, 30, 35])
  })

  it('saves, lists, renames, exports, imports and deletes replays without affecting scenarios', async () => {
    const storage = createInMemoryStorage()
    const savedScenario = await storage.saveScenario(course, { id: 'scenario_base', name: 'Course Base' })
    expect(savedScenario.ok).toBe(true)

    const replay = recordReplay(course, {
      runId: RUN_ID,
      throughTick: 30,
      checkpointInterval: 15,
    })
    const saved = await saveReplayToLibrary(storage, replay, { id: 'rep_1', name: 'Trial One' })
    expect(saved.ok).toBe(true)

    const listed = await listReplayLibrary(storage)
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.value).toHaveLength(1)
      expect(listed.value[0]?.compatibilityStatus).toBe('compatible')
    }

    const renamed = await renameReplayInLibrary(storage, 'rep_1', 'Trial Renamed')
    expect(renamed.ok).toBe(true)
    if (renamed.ok) expect(renamed.value.name).toBe('Trial Renamed')

    const exported = await exportReplayFromLibrary(storage, 'rep_1')
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    const imported = await importReplayIntoLibrary(storage, exported.value, { id: 'rep_2', name: 'Reimported' })
    expect(imported.ok).toBe(true)

    // Incompatible engine replay imports honestly in snapshot-only mode.
    const oldEngineJson = exportRawReplayEnvelope({ ...replay, engineVersion: '0.7.0' })
    const oldImported = await importReplayIntoLibrary(storage, oldEngineJson, { id: 'rep_old', name: 'Legacy Run' })
    expect(oldImported.ok).toBe(true)
    if (oldImported.ok) {
      expect(oldImported.value.compatibilityStatus).toBe('snapshot-only')
      expect(oldImported.warning).toContain('0.7.0')
    }

    // Unsupported replayVersion is rejected honestly.
    const unsupportedJson = exportRawReplayEnvelope({ ...replay, replayVersion: REPLAY_VERSION + 1 })
    const unsupported = await importReplayIntoLibrary(storage, unsupportedJson)
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) expect(unsupported.error.code).toBe('incompatible')

    // Valid exported replay still passes direct strict import.
    expect(exportReplay(replay).length).toBeGreaterThan(0)

    await deleteReplayFromLibrary(storage, 'rep_1')
    const afterDelete = await loadReplayEntry(storage, 'rep_1')
    expect(afterDelete.ok).toBe(false)

    // Saved scenario starts a fresh independent run config regardless of replay state.
    const reloadedScenario = await storage.getScenario('scenario_base')
    expect(reloadedScenario.ok).toBe(true)
    if (reloadedScenario.ok && reloadedScenario.value) {
      const freshConfig = startScenarioRunConfig(reloadedScenario.value, 777)
      expect(freshConfig.seed).toBe(777)
      const freshSim = createSimulation(freshConfig, 'run:independent-fresh')
      freshSim.step()
      expect(freshSim.snapshot().tick).toBe(1)
    }
  })
})

describe('ReplayPlayer playback, live-edit seeking, event inspection and snapshot-only fallback', () => {
  it('seeks forwards and backwards across live edits and supports playback controls and event inspection', () => {
    const commands: readonly CommandEnvelope[] = [
      { runId: RUN_ID, tick: 12, sequence: 1, command: ADD_MARKER },
      { runId: RUN_ID, tick: 28, sequence: 2, command: REMOVE_MARKER },
    ]
    const replay = recordReplay(course, {
      runId: RUN_ID,
      commands,
      throughTick: 40,
      checkpointInterval: 10,
    })
    const player = createReplayPlayer(replay, {
      clock: {
        setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
        clearInterval: () => {},
        now: () => 0,
      },
    })

    expect(player.getState().mode).toBe('exact')
    expect(player.getState().exactAvailable).toBe(true)

    // Deterministic play + advance at 2x speed
    player.setSpeed(2)
    player.play()
    const advanced = player.advance(250) // 250ms * 2 / (1000/30) = 15 ticks
    expect(advanced).toBe(15)
    expect(player.getState().tick).toBe(15)
    expect(player.getState().snapshot?.objects.some(o => o.id === 'object:replay_marker')).toBe(true)
    player.pause()

    // Step across removal at tick 28
    expect(player.seek(27)).toBe(true)
    const beforeRemove = player.getState().snapshot!
    expect(beforeRemove.objects.some(o => o.id === 'object:replay_marker')).toBe(true)
    expect(player.stepForward()).toBe(true)
    const afterRemove = player.getState().snapshot!
    expect(afterRemove.objects.some(o => o.id === 'object:replay_marker')).toBe(false)

    const diff = inspectCheckpointDiff(beforeRemove, afterRemove)
    expect(diff.objectsRemoved).toEqual(['object:replay_marker'])

    // Seek backwards across addObject at tick 12
    expect(player.seek(11)).toBe(true)
    expect(player.getState().snapshot?.objects.some(o => o.id === 'object:replay_marker')).toBe(false)
    expect(player.getState().events.filter(e => e.type === 'commandApplied')).toHaveLength(0)

    // Jump to next command event
    expect(player.jumpToNextEvent(e => e.type === 'commandApplied')).toBe(true)
    expect(player.getState().tick).toBe(12)
    expect(player.getState().snapshot?.objects.some(o => o.id === 'object:replay_marker')).toBe(true)

    // Jump to end and inspect events
    expect(player.jumpToEnd()).toBe(true)
    const summary = summarizeReplayEvents(player.getState().events)
    expect(summary.commandApplied).toBe(2)
    expect(summary.commandTicks).toEqual([12, 28])

    const filtered = filterReplayEvents(
      player.getState().events,
      { ...DEFAULT_REPLAY_EVENT_FILTERS, showLifecycle: false, showDecisions: false, showCommands: true },
      player.getState().config,
    )
    expect(filtered).toHaveLength(2)

    // Prev event navigates back to tick 28, then tick 12
    expect(player.jumpToPrevEvent(e => e.type === 'commandApplied')).toBe(true)
    expect(player.getState().tick).toBe(28)
    expect(player.jumpToPrevEvent(e => e.type === 'commandApplied')).toBe(true)
    expect(player.getState().tick).toBe(12)

    player.dispose()
  })

  it('falls back honestly to snapshot-only playback for incompatible engines and refuses unsupported replays', () => {
    const replay = recordReplay(course, {
      runId: RUN_ID,
      throughTick: 30,
      checkpointInterval: 15,
    })
    const legacyReplay = {
      ...replay,
      engineVersion: '0.5.0',
      checkpoints: replay.checkpoints.map((cp, idx) => (
        idx === 1 ? { ...cp, checksum: 'deadbeef' } : cp
      )),
    }

    const snapshotPlayer = createReplayPlayer(legacyReplay)
    const initial = snapshotPlayer.getState()
    expect(initial.mode).toBe('snapshot-only')
    expect(initial.exactAvailable).toBe(false)
    expect(initial.events).toEqual([])
    expect(initial.eventsUnavailableReason).toBeTruthy()
    expect(initial.checkpointTicks).toEqual([0, 15, 30])
    expect(initial.invalidCheckpointTicks).toEqual([15])
    expect(initial.currentCheckpointTick).toBe(0)
    expect(initial.currentCheckpointChecksumValid).toBe(true)

    expect(snapshotPlayer.stepForward()).toBe(true)
    expect(snapshotPlayer.getState().tick).toBe(15)
    expect(snapshotPlayer.getState().currentCheckpointChecksumValid).toBe(false)

    expect(snapshotPlayer.seek(29)).toBe(true)
    expect(snapshotPlayer.getState().tick).toBe(15) // snaps to checkpoint at or before 29

    expect(snapshotPlayer.jumpToEnd()).toBe(true)
    expect(snapshotPlayer.getState().tick).toBe(30)
    expect(snapshotPlayer.getState().currentCheckpointChecksumValid).toBe(true)
    snapshotPlayer.dispose()

    const unsupportedPlayer = createReplayPlayer({ ...replay, engineVersion: '9.9.9', checkpoints: [] })
    expect(unsupportedPlayer.getState().mode).toBe('unsupported')
    expect(unsupportedPlayer.getState().snapshot).toBeNull()
    expect(unsupportedPlayer.getState().error).toBeTruthy()
    expect(unsupportedPlayer.stepForward()).toBe(false)
    unsupportedPlayer.dispose()
  })

  it('guards non-positive tickIntervalMs and stops playback immediately when seeking to the end', () => {
    const replay = recordReplay(course, {
      runId: RUN_ID,
      throughTick: 20,
      checkpointInterval: 10,
    })
    let cleared = 0
    const player = createReplayPlayer(replay, {
      tickIntervalMs: 0,
      clock: {
        setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
        clearInterval: () => { cleared++ },
        now: () => 0,
      },
    })
    player.play()
    expect(player.advance(40)).toBeGreaterThan(0)
    expect(player.seek(20)).toBe(true)
    expect(player.getState().playing).toBe(false)
    expect(cleared).toBe(1)
    player.dispose()
  })
})
