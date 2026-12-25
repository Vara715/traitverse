import { ENGINE_VERSION, REPLAY_VERSION, parseConfiguration } from '@traitverse/schema/index'
import type { CommandEnvelope, Event, Replay, SimulationCommand, WorldObject } from '@traitverse/schema/index'
import { createSimulation } from '../index'
import type { CoreSimulation } from '../index'
import {
  ReplayRecorder,
  ReplaySeekError,
  ReplayStepper,
  canonicalJson,
  checkReplayCompatibility,
  createReplayRecorder,
  expandReplay,
  fnv1a32,
  isReplayCompatible,
  listCheckpointChecksums,
  readRecordedCheckpoints,
  recordReplay,
  seekReplay,
  selectCheckpointTicks,
  simulateReplay,
  snapshotAtTick,
  snapshotChecksum,
  verifyReplay,
  verifyReplayCheckpoints,
  verifySnapshotChecksum,
} from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const RUN_ID = 'run:replay-core-test'

const GOAL: WorldObject = {
  id: 'exit',
  kind: 'goal',
  active: true,
  position: { x: 28, y: 0 },
  width: 1,
  height: 16,
  actionIds: ['walk'],
}

const COURSE = parseConfiguration({
  kind: 'configuration',
  configVersion: 1,
  seed: 20261220,
  scenario: {
    id: 'replay_course',
    name: 'Replay Course',
    width: 32,
    height: 16,
    tickLimit: 240,
    objects: [GOAL],
    starts: [
      { templateId: 'ada', position: { x: 2, y: 4 } },
      { templateId: 'sol', position: { x: 2, y: 12 } },
    ],
    objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: GOAL.id } }],
  },
  traits: [{ id: 'focus', name: 'Focus', description: '', color: '#0f766e', modifiers: [] }],
  characters: [
    { id: 'ada', name: 'Ada', color: '#0f766e', traits: [{ traitId: 'focus', intensity: 1 }] },
    { id: 'sol', name: 'Sol', color: '#1d4ed8', traits: [{ traitId: 'focus', intensity: 0.8 }] },
  ],
  actions: [{
    id: 'walk',
    name: 'Walk',
    handler: 'move',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    precondition: { op: 'always' },
    effects: [],
  }],
})

const ADD_MARKER: SimulationCommand = {
  type: 'addObject',
  object: {
    id: 'live_marker',
    kind: 'checkpoint',
    active: true,
    position: { x: 10, y: 2 },
    width: 1,
    height: 1,
    actionIds: [],
  },
}

const REMOVE_MARKER: SimulationCommand = {
  type: 'removeObject',
  objectId: 'object:live_marker',
}

function stepCount(sim: CoreSimulation, count: number, events: Event[] = []): Event[] {
  for (let i = 0; i < count; i++) {
    sim.step()
    for (const event of sim.events()) {
      if (event.type !== 'commandRejected') events.push(event)
    }
    if (sim.snapshot().status === 'ended') break
  }
  return events
}

function digestEvents(events: readonly Event[]): string {
  return fnv1a32(canonicalJson(events))
}

describe('core replay recording, checksums, seeking and compatibility', () => {
  it('records engine version, seed, original config, tick commands, periodic checkpoints and checksums', () => {
    const commands: readonly CommandEnvelope[] = [
      { runId: RUN_ID, tick: 10, sequence: 1, command: ADD_MARKER },
      { runId: RUN_ID, tick: 60, sequence: 2, command: REMOVE_MARKER },
    ]
    const replay = recordReplay(COURSE, {
      runId: RUN_ID,
      commands,
      throughTick: 120,
      checkpointInterval: 30,
    })

    expect(replay.kind).toBe('replay')
    expect(replay.engineVersion).toBe(ENGINE_VERSION)
    expect(replay.replayVersion).toBe(REPLAY_VERSION)
    expect(replay.runId).toBe(RUN_ID)
    expect(replay.initialConfig.seed).toBe(COURSE.seed)
    expect(replay.initialConfig).toEqual(COURSE)
    expect(replay.commands).toEqual(commands)
    expect(replay.throughTick).toBe(120)
    expect(replay.checkpoints.map(c => c.snapshot.tick)).toEqual([0, 30, 60, 90, 120])

    const checksumReport = verifyReplayCheckpoints(replay)
    expect(checksumReport.ok).toBe(true)
    expect(checksumReport.invalidTicks).toEqual([])
    expect(listCheckpointChecksums(replay.checkpoints)).toHaveLength(5)
    for (const checkpoint of replay.checkpoints) {
      expect(verifySnapshotChecksum(checkpoint.snapshot, checkpoint.checksum)).toBe(true)
    }

    expect(verifyReplay(replay)).toEqual({
      ok: true,
      throughTick: 120,
      checkpointCount: 5,
      checkpointsVerified: 5,
      issues: [],
    })
  })

  it('restores the corresponding world and events when seeking forwards and backwards across live edits', () => {
    const commands: readonly CommandEnvelope[] = [
      { runId: RUN_ID, tick: 20, sequence: 1, command: ADD_MARKER },
      { runId: RUN_ID, tick: 70, sequence: 2, command: REMOVE_MARKER },
    ]
    const directSim = createSimulation(COURSE, RUN_ID)
    const directEvents: Event[] = []
    stepCount(directSim, 19, directEvents)
    directSim.dispatch(commands[0]!)
    stepCount(directSim, 1, directEvents)
    const directSnap20 = directSim.snapshot()
    const directDigest20 = digestEvents(directEvents)
    stepCount(directSim, 49, directEvents)
    const directSnap69 = directSim.snapshot()
    directSim.dispatch(commands[1]!)
    stepCount(directSim, 31, directEvents)
    const directSnap100 = directSim.snapshot()
    const directDigest100 = digestEvents(directEvents)

    const replay = recordReplay(COURSE, {
      runId: RUN_ID,
      commands,
      throughTick: 100,
      checkpointInterval: 25,
      extraCheckpointTicks: [20, 70],
    })
    const stepper = new ReplayStepper(replay)

    // Forward past both live edits
    const at100 = stepper.seek(100)
    expect(at100.snapshot.objects.some(o => o.id === 'object:live_marker')).toBe(false)
    expect(at100.snapshot).toEqual(directSnap100)
    expect(digestEvents(at100.events)).toBe(directDigest100)
    expect(at100.events.filter(e => e.type === 'commandApplied').map(e => [e.tick, e.commandSequence]))
      .toEqual([[20, 1], [70, 2]])

    // Backward between addObject and removeObject
    const at50 = stepper.seek(50)
    expect(at50.snapshot.objects.some(o => o.id === 'object:live_marker')).toBe(true)
    expect(at50.events.filter(e => e.type === 'commandApplied').map(e => [e.tick, e.commandSequence]))
      .toEqual([[20, 1]])

    // Backward strictly before addObject
    const at19 = stepper.seek(19)
    expect(at19.snapshot.objects.some(o => o.id === 'object:live_marker')).toBe(false)
    expect(at19.events.filter(e => e.type === 'commandApplied')).toEqual([])

    // Exact tick of addObject
    const at20 = stepper.seek(20)
    expect(at20.snapshot).toEqual(directSnap20)
    expect(at20.snapshot.objects.some(o => o.id === 'object:live_marker')).toBe(true)
    expect(digestEvents(at20.events)).toBe(directDigest20)

    // Exact tick before removeObject
    const at69 = stepper.seek(69)
    expect(at69.snapshot).toEqual(directSnap69)
    expect(at69.snapshot.objects.some(o => o.id === 'object:live_marker')).toBe(true)

    // Forward across removeObject again
    const backAt100 = seekReplay(replay, 100)
    expect(backAt100.snapshot).toEqual(at100.snapshot)
    expect(digestEvents(backAt100.events)).toBe(digestEvents(at100.events))
    expect(snapshotAtTick(replay, 50)).toEqual(at50.snapshot)
  })

  it('expands a sparse replay with verified periodic checkpoints and simulates all frames', () => {
    const sparse = recordReplay(COURSE, {
      runId: RUN_ID,
      throughTick: 90,
      checkpointInterval: 90,
    })
    expect(sparse.checkpoints.map(c => c.snapshot.tick)).toEqual([0, 90])

    const expanded = expandReplay(sparse, { checkpointInterval: 30 })
    expect(expanded.checkpoints.map(c => c.snapshot.tick)).toEqual([0, 30, 60, 90])

    const simulated = simulateReplay(expanded)
    expect(simulated.frames).toHaveLength(91)
    expect(simulated.snapshot).toEqual(expanded.checkpoints.at(-1)!.snapshot)
  })

  it('detects tampered checkpoints and checksums honestly', () => {
    const replay = recordReplay(COURSE, {
      runId: RUN_ID,
      throughTick: 60,
      checkpointInterval: 30,
    })
    const tampered: Replay = {
      ...replay,
      checkpoints: replay.checkpoints.map((checkpoint, index) => (
        index === 1 ? { ...checkpoint, checksum: 'deadbeef' } : checkpoint
      )),
    }

    const report = verifyReplayCheckpoints(tampered)
    expect(report.ok).toBe(false)
    expect(report.invalidTicks).toEqual([30])

    const verification = verifyReplay(tampered)
    expect(verification.ok).toBe(false)
    expect(verification.issues[0]?.tick).toBe(30)

    const stepper = new ReplayStepper(tampered)
    expect(() => stepper.seek(30)).toThrow(ReplaySeekError)
  })

  it('caps periodic checkpoints at the schema limit and supports manual ReplayRecorder', () => {
    const ticks = selectCheckpointTicks(10_000, 10, 128, true, [250])
    expect(ticks.length).toBeLessThanOrEqual(128)
    expect(ticks[0]).toBe(0)
    expect(ticks).toContain(250)
    expect(ticks.at(-1)).toBe(10_000)

    const recorder = createReplayRecorder(COURSE, {
      runId: RUN_ID,
      seed: 99,
      checkpointInterval: 5,
    })
    expect(recorder).toBeInstanceOf(ReplayRecorder)
    const sim = createSimulation(recorder.getConfig(), RUN_ID)
    recorder.recordSnapshot(sim.snapshot())
    for (let tick = 1; tick <= 10; tick++) {
      sim.step()
      sim.events()
      recorder.recordSnapshot(sim.snapshot())
    }
    const built = recorder.build()
    expect(built.initialConfig.seed).toBe(99)
    expect(built.checkpoints.map(c => c.snapshot.tick)).toEqual([0, 5, 10])
    expect(built.checkpoints[1]!.checksum).toBe(snapshotChecksum(built.checkpoints[1]!.snapshot))
  })

  it('classifies compatible, snapshot-only and unsupported replay records honestly', () => {
    const replay = recordReplay(COURSE, {
      runId: RUN_ID,
      throughTick: 60,
      checkpointInterval: 30,
    })
    expect(isReplayCompatible(replay)).toBe(true)
    expect(checkReplayCompatibility(replay)).toMatchObject({
      status: 'compatible',
      compatible: true,
      canPlayExact: true,
      canPlaySnapshots: true,
      invalidCheckpointTicks: [],
      checkpointTicks: [0, 30, 60],
    })

    const oldEngine = { ...replay, engineVersion: '0.9.0' }
    const snapshotOnly = checkReplayCompatibility(oldEngine)
    expect(snapshotOnly.status).toBe('snapshot-only')
    expect(snapshotOnly.compatible).toBe(false)
    expect(snapshotOnly.canPlayExact).toBe(false)
    expect(snapshotOnly.canPlaySnapshots).toBe(true)
    expect(snapshotOnly.reason).toContain('0.9.0')
    expect(snapshotOnly.reason).toContain(ENGINE_VERSION)
    expect(snapshotOnly.invalidCheckpointTicks).toEqual([])
    expect(readRecordedCheckpoints(oldEngine)?.every(c => c.checksumValid)).toBe(true)

    const oldEngineBadChecksum = {
      ...replay,
      engineVersion: '0.9.0',
      checkpoints: replay.checkpoints.map((cp, i) => (i === 1 ? { ...cp, checksum: '00000000' } : cp)),
    }
    const flagged = checkReplayCompatibility(oldEngineBadChecksum)
    expect(flagged.status).toBe('snapshot-only')
    expect(flagged.invalidCheckpointTicks).toEqual([30])
    expect(flagged.reason).toContain('checksum mismatch')

    const noSnapshots = { ...replay, engineVersion: '2.0.0', checkpoints: [] }
    expect(checkReplayCompatibility(noSnapshots)).toMatchObject({
      status: 'unsupported',
      compatible: false,
      canPlayExact: false,
      canPlaySnapshots: false,
    })

    const badFormat = { ...replay, replayVersion: REPLAY_VERSION + 1 }
    expect(checkReplayCompatibility(badFormat)).toMatchObject({
      status: 'unsupported',
      compatible: false,
      canPlayExact: false,
      canPlaySnapshots: false,
    })
  })
})
