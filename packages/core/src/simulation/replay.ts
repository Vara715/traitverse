import { engineVersionFor, LIMITS, REPLAY_VERSION, V3_VERSION, parseReplay, parseSimulationSave } from '@traitverse/schema/index'
import type { Replay, SimulationSave } from '@traitverse/schema/index'
import { canonicalJson, fnv1a32 } from '../replay/checksum'
import type { DecisionHook } from './decisions'
import { Run } from './run'
import type { SerializedSimulationSubsystems } from './subsystems'

export { restoreSubsystems, serializeSubsystems } from './subsystems'
export type { SerializedSimulationSubsystems, SimulationTelemetry } from './subsystems'

export type { SimulationSave }
type Continuation = NonNullable<SimulationSave['continuation']>

export function serializeRunSubsystems(run: Run): SerializedSimulationSubsystems {
  return run.serializeSubsystems()
}

export function restoreRunSubsystems(run: Run, data: SerializedSimulationSubsystems): void {
  run.restoreSubsystems(data)
}

export function subsystemDigest(run: Run): string {
  return fnv1a32(canonicalJson(run.serializeSubsystems()))
}

export function committedReplay(run: Run): Replay {
  if (run.journalFull || run.tick > LIMITS.replayTicks) throw new RangeError('Run exceeds V1 replay limits')
  const checkpoints = run.replaySnapshots().map(snapshot => ({ snapshot, checksum: fnv1a32(canonicalJson(snapshot)) }))
  const record = { kind: 'replay', engineVersion: engineVersionFor(run.config), replayVersion: REPLAY_VERSION,
    runId: run.id, throughTick: run.tick, commands: run.journal, initialConfig: run.config,
    checkpoints }
  // A large journal can leave less room than the rolling snapshot budget.
  for (;;) {
    try { return parseReplay(record) } catch (error) {
      if (checkpoints.length === 1 || !(error instanceof Error) || !/bytes|Too many JSON values/.test(error.message)) throw error
      checkpoints.splice(0, Math.ceil((checkpoints.length - 1) / 2))
    }
  }
}

export function save(run: Run): SimulationSave {
  const replay: SimulationSave = committedReplay(run)
  if (run.features) {
    replay.saveVersion = V3_VERSION
    replay.streams = run.actors.map(actor => actor.streams.serialize())
  }
  if (run.pending.length || run.hadRejection) {
    replay.continuation = { pending: run.pending, commandSequence: run.commandSequence, eventSequence: run.eventSequence }
  }
  return replay.continuation || replay.streams ? parseSimulationSave(replay) : replay
}

function restoreContinuation(run: Run, continuation: Continuation) {
  if (continuation.eventSequence < run.eventSequence) throw new Error('Invalid continuation')
  const last = run.commandSequence
  for (const input of continuation.pending) {
    run.dispatch(input)
    if (run.outbox.length) throw new Error('Invalid pending command')
  }
  if (continuation.commandSequence < run.commandSequence ||
    (run.pending.length && continuation.commandSequence !== run.commandSequence)) throw new Error('Invalid command sequence')
  run.hadRejection = continuation.eventSequence > run.eventSequence || (!run.pending.length && continuation.commandSequence > last)
  run.commandSequence = continuation.commandSequence
  run.eventSequence = continuation.eventSequence
}

export function rebuild(save: SimulationSave, hook?: DecisionHook) {
  const replay = parseSimulationSave(save)
  const { continuation, streams } = replay
  const run = new Run(replay.initialConfig, replay.runId, hook)
  let check = 0, command = 0
  for (;;) {
    const checkpoint = replay.checkpoints[check]
    if (checkpoint && checkpoint.snapshot.tick === run.tick) {
      const actual = canonicalJson(run.snapshot())
      if (canonicalJson(checkpoint.snapshot) !== actual || fnv1a32(actual) !== checkpoint.checksum) {
        throw new Error('Replay checkpoint mismatch at tick ' + run.tick)
      }
      check++
    }
    if (run.tick === replay.throughTick) break
    if (run.ended) throw new Error('Recorded prefix continues beyond the end of the run')
    while (replay.commands[command]?.tick === run.tick + 1) run.dispatch(replay.commands[command++]!)
    run.step()
    if (run.hadRejection) throw new Error('Recorded command was rejected at tick ' + run.tick)
    run.outbox = []
  }
  if (streams && canonicalJson(streams) !== canonicalJson(run.actors.map(actor => actor.streams.serialize()))) {
    throw new Error('Random stream mismatch with the recorded prefix')
  }
  run.worldLifecycle?.drain()
  if (continuation) restoreContinuation(run, continuation)
  return run
}
