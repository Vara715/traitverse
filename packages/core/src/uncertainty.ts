import { LIMITS, RunIdSchema, parseConfiguration } from '@traitverse/schema/index'
import type { CommandEnvelope, Configuration, RunId } from '@traitverse/schema/index'
import { parseUncertaintyRecord, parseUncertaintySettings } from '@traitverse/schema/uncertainty'
import { canonicalJson, fnv1a32, snapshotChecksum } from './replay/checksum'
import { DECISION_INTERVAL } from './simulation/decisions'
import { copy } from './simulation/model'
import { committedReplay, save } from './simulation/replay'
import { Run } from './simulation/run'
import { UncertaintyTimeline } from './uncertainty/schedule'
import type { UncertaintyEvent } from './uncertainty/schedule'
import { UncertaintyWorld } from './uncertainty/world'

export { sampleUncertainty } from './uncertainty/world'
export type { UncertaintyEvent } from './uncertainty/schedule'
export { parseUncertaintyRecord, parseUncertaintySettings }
export type { UncertaintyKind, UncertaintyRecord, UncertaintySettings } from '@traitverse/schema/uncertainty'

type Settings = ReturnType<typeof parseUncertaintySettings>

class Session {
  readonly run: Run
  readonly settings: Settings
  readonly world: UncertaintyWorld
  readonly timeline: UncertaintyTimeline
  private history: UncertaintyEvent[] = []
  checksum: string

  constructor(config: Configuration, id: RunId, settings: Settings) {
    const run = new Run(config, id)
    this.run = run
    this.settings = settings
    this.world = new UncertaintyWorld(run, settings)
    const options = run.features?.options
    this.timeline = new UncertaintyTimeline(id, settings,
      options?.experiments.uncertainty ? options.uncertainty.environmentVariability : 0)
    this.checksum = fnv1a32(canonicalJson(settings))
  }

  private emit(event: UncertaintyEvent | null) {
    if (!event) return
    this.checksum = fnv1a32(this.checksum + canonicalJson(event))
    if (this.history.length === LIMITS.frameEvents) this.history.shift()
    // The timeline retains its start record for expiry. Never expose that reference.
    this.history.push(copy(event))
  }

  drain() {
    const events = this.history
    this.history = []
    return events
  }

  step() {
    const run = this.run
    if (run.ended) return
    const stopping = run.objectives.rules.endConditions.allowManualStop &&
      run.pending.some(c => c.command.type === 'stop')
    if (!stopping) {
      this.emit(this.timeline.advance(run.tick + 1, DECISION_INTERVAL, this.world))
      if (run.pending.length) this.world.protectExits()
    }
    run.step()
    this.emit(this.timeline.settle(run.tick, run.objects, run.ended))
  }

  record(local: boolean) {
    return parseUncertaintyRecord({
      kind: 'uncertaintyRun', version: 1, settings: this.settings,
      simulation: local ? save(this.run) : committedReplay(this.run), lifecycleChecksum: this.checksum,
    })
  }
}

// Reconstruct timers and ownership by replaying the accepted prefix, never by
// trusting a serialized inverse effect. A failed restore cannot alter the live run.
function reconstruct(input: unknown) {
  const record = parseUncertaintyRecord(input)
  const { simulation: replay } = record
  const session = new Session(replay.initialConfig, replay.runId, parseUncertaintySettings(record.settings))
  const { run } = session
  let command = 0
  let check = 0
  for (;;) {
    const checkpoint = replay.checkpoints[check]
    if (checkpoint?.snapshot.tick === run.tick) {
      const actual = run.snapshot()
      if (snapshotChecksum(actual) !== checkpoint.checksum || canonicalJson(actual) !== canonicalJson(checkpoint.snapshot)) {
        throw new Error('Uncertainty checkpoint mismatch at tick ' + run.tick)
      }
      check++
    }
    if (run.tick === replay.throughTick) break
    if (run.ended) throw new Error('Uncertainty replay continues past termination')
    while (replay.commands[command]?.tick === run.tick + 1) run.dispatch(replay.commands[command++]!)
    session.step()
    if (run.hadRejection) throw new Error('Rejected uncertainty replay command')
    run.outbox = []
  }
  if (session.checksum !== record.lifecycleChecksum) throw new Error('Uncertainty lifecycle mismatch')
  if (replay.streams && canonicalJson(replay.streams) !== canonicalJson(run.actors.map(a => a.streams.serialize()))) {
    throw new Error('Uncertainty stream mismatch')
  }
  const next = replay.continuation
  if (next) {
    if (next.eventSequence < run.eventSequence) throw new Error('Invalid continuation')
    for (const pending of next.pending) run.dispatch(pending)
    if (run.outbox.length) throw new Error('Invalid pending command')
    run.hadRejection = next.eventSequence > run.eventSequence || next.commandSequence > run.commandSequence
    run.commandSequence = next.commandSequence
    run.eventSequence = next.eventSequence
  }
  session.drain()
  return session
}

/** Opt-in driver for the versioned uncertainty record. V1 Run and its replay reader stay unchanged. */
export function createUncertaintySimulation(config: Configuration, runId: RunId = 'run:local',
  settings: Settings = { mode: 'moderate' }) {
  let session = new Session(parseConfiguration(config), RunIdSchema.parse(runId), parseUncertaintySettings(settings))
  return {
    get mapRevision() { return session.run.mapRevision },
    step: () => session.step(),
    dispatch: (command: CommandEnvelope) => session.run.dispatch(command),
    snapshot: () => session.run.snapshot(),
    telemetry: () => session.run.telemetry(),
    events: () => session.run.drain(),
    uncertaintyEvents: () => session.drain(),
    serialize: () => session.record(true),
    serializeReplay: () => session.record(false),
    restore: (record: unknown) => { session = reconstruct(record) },
    reset: (id: RunId) => {
      if (id === session.run.id) throw new Error('Reset requires a fresh run ID')
      session = new Session(session.run.config, RunIdSchema.parse(id), session.settings)
    },
  }
}
