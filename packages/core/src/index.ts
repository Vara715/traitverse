import { RunIdSchema, parseConfiguration } from '@traitverse/schema/index'
import type { CommandEnvelope, Configuration, Event, RunId, Simulation } from '@traitverse/schema/index'
import type { DecisionHook } from './simulation/decisions'
import { Run } from './simulation/run'
import type { Rejection } from './simulation/run'
import { committedReplay, rebuild, save } from './simulation/replay'
import type { SimulationSave } from './simulation/replay'

export { DECISION_INTERVAL } from './simulation/decisions'
export { EVENT_CAPACITY } from './simulation/run'
export { RandomStream } from './random/stream'
export type { DecisionHook, SimulationSave }
export type { CoreEvent, Rejection } from './simulation/run'

export function createSimulation(config: Configuration, runId: RunId = 'run:local', hook?: DecisionHook) {
  let run = new Run(parseConfiguration(config), RunIdSchema.parse(runId), hook)
  return {
    get mapRevision() { return run.mapRevision },
    step: () => run.step(),
    dispatch: (envelope: CommandEnvelope) => run.dispatch(envelope),
    snapshot: () => run.snapshot(),
    telemetry: () => run.telemetry(),
    events: () => run.drain(),
    serialize: () => save(run),
    serializeReplay: () => committedReplay(run),
    restore: (record: SimulationSave) => { run = rebuild(record, hook) },
    reset: (newRunId: RunId) => {
      if (newRunId === run.id) throw new Error('Reset requires a fresh run ID')
      run = new Run(run.config, RunIdSchema.parse(newRunId), hook)
    },
  }
}
export type CoreSimulation = ReturnType<typeof createSimulation>

// The V1 transport has no commandRejected event or staging area in Replay.
// Route rejection reasons to the worker's error channel while draining frames.
export function asWorkerSimulation(core: CoreSimulation, onRejected: (event: Rejection) => void): Simulation {
  return { dispatch: core.dispatch, step: core.step, snapshot: core.snapshot, restore: core.restore,
    serialize: core.serializeReplay,
    events: () => {
      const events: Event[] = []
      for (const e of core.events()) {
        if (e.type === 'commandRejected') onRejected(e)
        else events.push(e)
      }
      return events
    },
  }
}

export const step = (simulation: CoreSimulation) => simulation.step()
export const dispatch = (simulation: CoreSimulation, envelope: CommandEnvelope) => simulation.dispatch(envelope)
export const snapshot = (simulation: CoreSimulation) => simulation.snapshot()
export const events = (simulation: CoreSimulation) => simulation.events()
export const serialize = (simulation: CoreSimulation) => simulation.serialize()
export const restore = (simulation: CoreSimulation, record: SimulationSave) => simulation.restore(record)
export { createUncertaintySimulation } from './uncertainty'
export type { UncertaintyEvent } from './uncertainty'
export { NamedStreams } from './random/named'
export { explainDecision } from './simulation/features'
export type { FeatureContext, FeaturePorts } from './simulation/features'
