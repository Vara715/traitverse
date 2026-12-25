import { CommandEnvelopeSchema, ENGINE_VERSION, LIMITS, REPLAY_VERSION, parseReplay } from '@traitverse/schema/index'
import type { CommandEnvelope, Replay } from '@traitverse/schema/index'
import type { DecisionHook } from './decisions'
import { Run } from './run'
import type { SerializedSimulationSubsystems } from './subsystems'

export { restoreSubsystems, serializeSubsystems } from './subsystems'
export type { SerializedSimulationSubsystems, SimulationTelemetry } from './subsystems'

interface Continuation {
  pending: CommandEnvelope[]
  commandSequence: number
  eventSequence: number
}
export type SimulationSave = Replay & { continuation?: Continuation }

function canonical(value: unknown) {
  return JSON.stringify(value, (_key: string, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

export function serializeRunSubsystems(run: Run): SerializedSimulationSubsystems {
  return run.serializeSubsystems()
}

export function restoreRunSubsystems(run: Run, data: SerializedSimulationSubsystems): void {
  run.restoreSubsystems(data)
}

export function subsystemDigest(run: Run): string {
  return checksum(canonical(run.serializeSubsystems()))
}

function checksum(text: string) {
  // All snapshot string fields are ASCII identifiers, enum literals or keys.
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function committedReplay(run: Run): Replay {
  if (run.journalFull || run.tick > LIMITS.replayTicks) throw new RangeError('Run exceeds V1 replay limits')
  const snapshot = run.snapshot()
  return parseReplay({ kind: 'replay', engineVersion: ENGINE_VERSION, replayVersion: REPLAY_VERSION,
    runId: run.id, throughTick: run.tick, commands: run.journal, initialConfig: run.config,
    checkpoints: [{ snapshot, checksum: checksum(canonical(snapshot)) }] })
}

export function save(run: Run): SimulationSave {
  const replay: SimulationSave = committedReplay(run)
  if (run.pending.length || run.hadRejection) {
    replay.continuation = { pending: run.pending.map(e => CommandEnvelopeSchema.parse(e)),
      commandSequence: run.commandSequence, eventSequence: run.eventSequence }
    checkSize(replay)
  }
  return replay
}

function checkSize(save: SimulationSave) {
  let bytes = 0
  for (const ch of JSON.stringify(save)) {
    const cp = ch.codePointAt(0)!
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
    if (bytes > LIMITS.replayBytes) throw new RangeError('Save exceeds the replay byte limit')
  }
}

function restoreContinuation(run: Run, continuation: Continuation) {
  if (!continuation || Object.keys(continuation).length !== 3 || !Array.isArray(continuation.pending) ||
    continuation.pending.length > LIMITS.commands ||
    !Number.isSafeInteger(continuation.commandSequence) || continuation.commandSequence > LIMITS.tick ||
    !Number.isSafeInteger(continuation.eventSequence) || continuation.eventSequence < run.eventSequence ||
    continuation.eventSequence > LIMITS.tick) throw new Error('Invalid continuation')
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
  const { continuation, ...prefix } = save
  const replay = parseReplay(prefix)
  if ('continuation' in save) checkSize(save)
  const run = new Run(replay.initialConfig, replay.runId, hook)
  let check = 0, command = 0
  for (;;) {
    const checkpoint = replay.checkpoints[check]
    if (checkpoint && checkpoint.snapshot.tick === run.tick) {
      const actual = canonical(run.snapshot())
      if (canonical(checkpoint.snapshot) !== actual || checksum(actual) !== checkpoint.checksum) {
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
  if ('continuation' in save) {
    if (!continuation) throw new Error('Missing continuation')
    restoreContinuation(run, continuation)
  }
  return run
}
