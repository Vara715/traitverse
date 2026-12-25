import {
  DEFAULT_CHECKPOINT_INTERVAL,
  MAX_REPLAY_CHECKPOINTS,
  ReplayRecorder,
  createReplayRecorder,
} from '@traitverse/core/replay/index'
import type { ReplayRecorderOptions } from '@traitverse/core/replay/index'
import type { CommandEnvelope, Configuration, Replay, RunId, Snapshot } from '@traitverse/schema/index'

export interface LiveReplayCaptureOptions extends ReplayRecorderOptions {
  /** Retain every snapshot in memory for exact periodic placement (default: false for long runs). */
  readonly retainAllSnapshots?: boolean | undefined
}

/**
 * Bounded live-run replay recorder that attaches to simulation snapshots and
 * dispatched commands, retaining tick 0, periodic checkpoints, live-edit
 * command ticks, and the latest snapshot without unbounded RAM growth.
 */
export class LiveReplayCapture {
  readonly runId: RunId
  private readonly recorder: ReplayRecorder
  private readonly checkpointInterval: number
  private readonly maxCheckpoints: number
  private readonly retainAllSnapshots: boolean
  private readonly pinnedTicks = new Set<number>([0])
  private lastRetainedTick = -1
  private latestSnapshot: Snapshot | null = null

  constructor(config: Configuration, options?: LiveReplayCaptureOptions) {
    this.checkpointInterval = options?.checkpointInterval ?? DEFAULT_CHECKPOINT_INTERVAL
    this.maxCheckpoints = options?.maxCheckpoints ?? MAX_REPLAY_CHECKPOINTS
    this.retainAllSnapshots = options?.retainAllSnapshots ?? false
    this.recorder = createReplayRecorder(config, {
      ...options,
      checkpointInterval: this.checkpointInterval,
      maxCheckpoints: this.maxCheckpoints,
    })
    this.runId = this.recorder.runId
    for (const tick of options?.extraCheckpointTicks ?? []) {
      this.pinnedTicks.add(tick)
    }
  }

  getConfig(): Configuration {
    return this.recorder.getConfig()
  }

  recordCommand(envelope: CommandEnvelope): CommandEnvelope {
    const stored = this.recorder.recordCommand(envelope)
    if (this.pinnedTicks.size < this.maxCheckpoints - 1) {
      this.pinnedTicks.add(stored.tick)
    }
    return stored
  }

  recordSnapshot(snapshot: Snapshot): void {
    this.latestSnapshot = snapshot
    if (
      this.retainAllSnapshots
      || snapshot.tick === 0
      || snapshot.status === 'ended'
      || this.pinnedTicks.has(snapshot.tick)
      || snapshot.tick % this.checkpointInterval === 0
      || this.lastRetainedTick < 0
    ) {
      this.recorder.recordSnapshot(snapshot)
      this.lastRetainedTick = snapshot.tick
    }
  }

  build(throughTick?: number): Replay {
    if (this.latestSnapshot && this.latestSnapshot.tick !== this.lastRetainedTick) {
      this.recorder.recordSnapshot(this.latestSnapshot)
      this.lastRetainedTick = this.latestSnapshot.tick
    }
    return this.recorder.build(throughTick)
  }
}

export function createLiveReplayCapture(
  config: Configuration,
  options?: LiveReplayCaptureOptions,
): LiveReplayCapture {
  return new LiveReplayCapture(config, options)
}
