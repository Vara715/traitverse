import type {
  CommandEnvelope,
  Configuration,
  Event,
  Replay,
  RunId,
  SimulationCommand,
  Snapshot,
} from '@traitverse/schema/index'
import type { SchedulerClock, SpeedMultiplier, WorkerErrorCode } from '../worker/index'

export type SimulationStatus =
  | 'idle'
  | 'starting'
  | 'paused'
  | 'running'
  | 'ended'
  | 'error'
  | 'disposed'

export interface CommandRejection {
  readonly runId: RunId
  readonly tick: number
  readonly requestId: number
  readonly commandSequence: number | null
  readonly code: WorkerErrorCode
  readonly path: readonly (string | number)[]
  readonly message: string
  readonly receivedAtMs: number
}

export type WorkerFailureCode = WorkerErrorCode | 'workerError' | 'messageError' | 'terminated'
export type WorkerFailureSource = 'protocol' | 'worker' | 'transport' | 'runtime' | 'lag'

export interface WorkerFailure {
  readonly source: WorkerFailureSource
  readonly runId: RunId | null
  readonly tick: number | null
  readonly requestId: number | null
  readonly code: WorkerFailureCode
  readonly path: readonly (string | number)[]
  readonly message: string
  readonly receivedAtMs: number
}

export interface LagState {
  readonly isLagging: boolean
  readonly backlogTicks: number
  readonly droppedTicks: number
  readonly totalDroppedTicks: number
  readonly behindMs: number
  readonly maxCatchUpTicks: number
  readonly expectedTick: number
  readonly observedTick: number
  readonly lastReportAtMs: number | null
  readonly lastMessage: string | null
}

export interface SimulationClientState {
  readonly status: SimulationStatus
  readonly runId: RunId | null
  /** Identifies the active start, reset or restore even when a replay reuses a run ID. */
  readonly transitionRequestId?: number
  readonly tick: number
  readonly paused: boolean
  readonly speed: SpeedMultiplier
  readonly snapshot: Snapshot | null
  readonly events: readonly Event[]
  /** Bounded race results independent of the inspector feed size. */
  readonly goalCrossings?: readonly Extract<Event, { type: 'goalCrossed' }>[]
  readonly lastEventSequence: number
  readonly eventHistoryTruncated: boolean
  readonly droppedEventCount: number
  readonly rejections: readonly CommandRejection[]
  readonly errors: readonly WorkerFailure[]
  readonly lag: LagState
  readonly pendingRequests: number
  readonly staleFramesDropped: number
  readonly outOfOrderEventsDropped: number
  readonly disposed: boolean
}

export interface WorkerTransport {
  postMessage(message: unknown): void
  onMessage(listener: (data: unknown) => void): () => void
  onError(listener: (error: { message: string }) => void): () => void
  onMessageError?(listener: () => void): () => void
  terminate(): void
}

export interface SimulationClientOptions {
  readonly transport: WorkerTransport
  /** Account for quiet ticks between browser samples when polling for lag. */
  readonly thinFrames?: boolean | undefined
  readonly clock?: SchedulerClock | undefined
  readonly maxEvents?: number | undefined
  readonly maxRejections?: number | undefined
  readonly maxErrors?: number | undefined
  readonly lagThresholdTicks?: number | undefined
  readonly lagClearCooldownMs?: number | undefined
  readonly lagPollIntervalMs?: number | undefined
  readonly defaultMaxCatchUpTicks?: number | undefined
  readonly createRunId?: (() => RunId) | undefined
}

export interface StartOptions {
  readonly runId?: RunId | undefined
  readonly speed?: SpeedMultiplier | undefined
  readonly autoResume?: boolean | undefined
}

export interface SimulationClientDiagnostics {
  readonly seenRunIdsSize: number
  readonly maxSeenRunIds: number
  readonly retainedEvents: number
  readonly retainedRejections: number
  readonly retainedErrors: number
  readonly pendingRequests: number
  readonly emptyEventBatchesSkipped: number
  readonly lagReportsReceived: number
  readonly droppedDebtReports: number
  readonly slowWorkReports: number
  readonly staleFramesDropped: number
  readonly outOfOrderEventsDropped: number
}

export interface SimulationClient {
  getState(): SimulationClientState
  getDiagnostics?(): SimulationClientDiagnostics
  subscribe(listener: () => void): () => void
  onEvents(listener: (events: readonly Event[], snapshot: Snapshot) => void): () => void
  onRejection(listener: (rejection: CommandRejection) => void): () => void
  onError(listener: (error: WorkerFailure) => void): () => void
  onLag(listener: (lag: LagState) => void): () => void
  start(config: Configuration, options?: StartOptions): Promise<RunId>
  reset(newRunId?: RunId): Promise<RunId>
  restore(replay: Replay): Promise<RunId>
  dispatch(command: SimulationCommand): Promise<CommandEnvelope>
  pause(): Promise<void>
  resume(): Promise<void>
  step(): Promise<Snapshot | null>
  setSpeed(multiplier: SpeedMultiplier): Promise<void>
  serialize(): Promise<Replay>
  measureLag(nowMs?: number): LagState
  dispose(): void
}
