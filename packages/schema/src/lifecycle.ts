import type { Configuration } from '@traitverse/schema/content'
import type { Replay } from '@traitverse/schema/replay'
import type { CommandEnvelope, Event, Snapshot } from '@traitverse/schema/runtime'
import type { RunId } from '@traitverse/schema/shared'

/** Synchronous core API. The worker owns scheduling and supplies the accepted run ID. */
export interface Simulation {
  dispatch(envelope: CommandEnvelope): void
  step(): void
  snapshot(): Snapshot
  /** Drain committed events in emission order. */
  events(): readonly Event[]
  /** Export the committed tick prefix. */
  serialize(): Replay
  /** Replace state atomically by deterministic re-simulation of a validated replay. */
  restore(replay: Replay): void
}
export type CreateSimulation = (config: Configuration, runId?: RunId) => Simulation
