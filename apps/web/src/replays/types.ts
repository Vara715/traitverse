import type { RecordedCheckpoint, ReplayCompatibility, ReplayCompatibilityStatus } from '@traitverse/core/replay/index'
import type { AgentId, Configuration, Event, Replay, RunId, Snapshot } from '@traitverse/schema/index'
import type { SpeedMultiplier } from '../worker/index'

export type ReplayPlaybackMode = 'exact' | 'snapshot-only' | 'unsupported'

export interface ReplayRecording {
  readonly mode: ReplayPlaybackMode
  readonly config: Configuration | null
  readonly events: readonly Event[]
  readonly initialSnapshot: Snapshot | null
  readonly finalSnapshot: Snapshot | null
  readonly throughTick: number
  readonly eventsUnavailableReason: string | null
}

export interface ReplayLibraryItem {
  readonly id: string
  readonly name: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly engineVersion: string | null
  readonly replayVersion: number | null
  readonly configVersion: number | null
  readonly runId: RunId | null
  readonly seed: number | null
  readonly scenarioName: string | null
  readonly throughTick: number | null
  readonly checkpointCount: number
  readonly byteSize: number
  readonly compatibilityStatus: ReplayCompatibilityStatus
  readonly compatibilityReason: string
  readonly canPlayExact: boolean
  readonly canPlaySnapshots: boolean
  readonly invalidCheckpointTicks: readonly number[]
}

export interface LoadedReplayEntry {
  readonly item: ReplayLibraryItem
  readonly compatibility: ReplayCompatibility
  readonly replay: Replay | null
  readonly checkpoints: readonly RecordedCheckpoint[]
  readonly raw: unknown
}

export interface ReplayEventFilters {
  readonly showLifecycle: boolean
  readonly showDecisions: boolean
  readonly showCommands: boolean
  readonly agentId: AgentId | null
  readonly minTick: number | null
  readonly maxTick: number | null
  readonly query: string
}

export interface ReplayEventViewItem {
  readonly id: string
  readonly type: Event['type']
  readonly tick: number
  readonly sequence: number
  readonly time: string
  readonly agentId: AgentId | null
  readonly title: string
  readonly detail: string
  readonly tone: 'emerald' | 'amber' | 'sky' | 'neutral'
}

export interface ReplayEventSummary {
  readonly total: number
  readonly goalCrossed: number
  readonly decisions: number
  readonly commandApplied: number
  readonly ended: number
  readonly finishTicks: readonly { readonly agentId: AgentId; readonly tick: number; readonly objectiveId: string }[]
  readonly commandTicks: readonly number[]
}

export interface CheckpointDiff {
  readonly fromTick: number
  readonly toTick: number
  readonly objectsAdded: readonly string[]
  readonly objectsRemoved: readonly string[]
  readonly agentsFinished: readonly AgentId[]
  readonly statusChanged: boolean
}

export interface ReplayPlayerState {
  readonly mode: ReplayPlaybackMode
  readonly exactAvailable: boolean
  readonly compatibility: ReplayCompatibility
  readonly playing: boolean
  readonly speed: SpeedMultiplier
  readonly tick: number
  readonly throughTick: number
  readonly snapshot: Snapshot | null
  readonly events: readonly Event[]
  readonly tickEvents: readonly Event[]
  readonly eventsUnavailableReason: string | null
  readonly commandsApplied: number
  readonly commandTicks: readonly number[]
  readonly checkpointTicks: readonly number[]
  readonly verifiedCheckpointTicks: readonly number[]
  readonly invalidCheckpointTicks: readonly number[]
  readonly currentCheckpointTick: number | null
  readonly currentCheckpointChecksumValid: boolean | null
  readonly ended: boolean
  readonly error: string | null
  readonly config: Configuration | null
  readonly runId: RunId | null
  readonly seed: number | null
  readonly scenarioName: string | null
  readonly engineVersion: string | null
}
