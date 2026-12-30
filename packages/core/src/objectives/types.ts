import type { Predicate } from '@traitverse/schema/rules'
import type { Event } from '@traitverse/schema/runtime'
import type { AgentId, RunId } from '@traitverse/schema/shared'
import type { ActorStatus, EvaluationWorkBudget, InteractionEvent } from '../interactions/types'

export type ObjectiveMode = 'progress' | 'completionOrder' | 'score' | 'teamObjective' | 'lastActive'

export type CompletionCondition =
  | 'allActiveFinished'
  | 'firstFinished'
  | 'teamCompleted'
  | 'allTeamsCompleted'
  | 'lastActive'
  | 'never'

export type TiePolicy = 'competition' | 'dense'

export type EndReason = 'completed' | 'tickLimit' | 'stopped'

export type IncompleteReason = 'timeLimit' | 'manualStop' | 'eliminated' | 'runEnded' | 'inProgress'

export type TeamAggregation = 'allMembers' | 'anyMember' | 'quorum'

export interface TeamDefinition {
  readonly id: string
  readonly name: string
  readonly memberIds: readonly AgentId[]
}

export interface ProgressStage {
  readonly id: string
  readonly label: string
  readonly weight: number
  readonly when: Predicate
}

export interface TeamRule {
  readonly aggregation: TeamAggregation
  readonly quorumCount: number | null
  readonly requireActiveOnly: boolean
}

export interface LastActiveRule {
  readonly minSurvivors: number
  readonly winOnZeroActive: 'draw' | 'latestEliminated'
}

export interface RecoveryPolicy {
  readonly enabled: boolean
  readonly maxRecoveriesPerParticipant: number
  readonly windowTicks: number | null
  readonly cooldownTicks: number
  readonly preserveProgress: boolean
  readonly preserveScore: boolean
  readonly blocksCompletion: boolean
  readonly recoverWhen: Predicate | null
}

export interface EndConditionPolicy {
  readonly tickLimit: number | null
  readonly allowManualStop: boolean
  readonly completionCondition: CompletionCondition
  readonly tiePolicy: TiePolicy
  readonly scoreTieBreaker: 'tie' | 'earlierLastScoreTick' | 'higherProgress'
  readonly progressTieBreaker: 'tie' | 'earlierTick'
}

export interface DeclarativeObjective {
  readonly id: string
  readonly name: string
  readonly mode: ObjectiveMode
  readonly required: boolean
  readonly terminal: boolean
  readonly completeWhen: Predicate
  readonly points: number
  readonly repeatable: boolean
  readonly maxCompletionsPerParticipant: number
  readonly cooldownTicks: number
  readonly progressStages: readonly ProgressStage[]
  readonly teamRule: TeamRule | null
  readonly eliminationWhen: Predicate | null
  readonly lastActiveRule: LastActiveRule | null
}

export interface ObjectiveRuleset {
  readonly id: string
  readonly name: string
  readonly primaryMode: ObjectiveMode
  readonly objectives: readonly DeclarativeObjective[]
  readonly teams: readonly TeamDefinition[]
  readonly recoveryPolicy: RecoveryPolicy
  readonly endConditions: EndConditionPolicy
}

export interface ParticipantRosterEntry {
  readonly agentId: AgentId
  readonly teamId: string | null
}

interface EventStamp {
  readonly runId: RunId
  readonly tick: number
  readonly sequence: number
}

export type ObjectiveEvent =
  | (EventStamp & {
      readonly type: 'objectiveProgress'
      readonly agentId: AgentId
      readonly teamId: string | null
      readonly objectiveId: string
      readonly stageId: string | null
      readonly progress: number
      readonly delta: number
    })
  | (EventStamp & {
      readonly type: 'objectiveCompleted'
      readonly agentId: AgentId
      readonly teamId: string | null
      readonly objectiveId: string
      readonly points: number
      readonly completionNumber: number
      readonly firstCompletion: boolean
    })
  | (EventStamp & {
      readonly type: 'scoreAwarded'
      readonly agentId: AgentId
      readonly teamId: string | null
      readonly objectiveId: string
      readonly delta: number
      readonly totalScore: number
      readonly reason: string
    })
  | (EventStamp & {
      readonly type: 'teamObjectiveCompleted'
      readonly teamId: string
      readonly objectiveId: string
      readonly memberIds: readonly AgentId[]
      readonly points: number
      readonly aggregation: TeamAggregation
    })
  | (EventStamp & {
      readonly type: 'participantEliminated'
      readonly agentId: AgentId
      readonly teamId: string | null
      readonly reason: string
      readonly recoverable: boolean
    })
  | (EventStamp & {
      readonly type: 'participantRecovered'
      readonly agentId: AgentId
      readonly teamId: string | null
      readonly reason: string
      readonly recoveryCount: number
      readonly progressPreserved: boolean
      readonly scorePreserved: boolean
    })
  | (EventStamp & {
      readonly type: 'goalCrossed'
      readonly agentId: AgentId
      readonly objectiveId: string
    })
  | (EventStamp & {
      readonly type: 'ended'
      readonly reason: EndReason
    })

export interface RankingEntry {
  readonly agentId: AgentId
  readonly teamId: string | null
  readonly rank: number | null
  readonly tied: boolean
  readonly status: ActorStatus
  readonly finishTick: number | null
  readonly eliminatedAtTick: number | null
  readonly recoveryCount: number
  readonly progress: number
  readonly lastProgressTick: number | null
  readonly score: number
  readonly lastScoreTick: number | null
  readonly completedObjectiveIds: readonly string[]
  readonly incompleteReason: IncompleteReason | null
  readonly eventCount: number
}

export interface TeamRankingEntry {
  readonly teamId: string
  readonly rank: number | null
  readonly tied: boolean
  readonly status: ActorStatus
  readonly finishTick: number | null
  readonly completedObjectiveIds: readonly string[]
  readonly memberIds: readonly AgentId[]
  readonly finishedMembers: number
  readonly activeMembers: number
  readonly eliminatedMembers: number
  readonly progress: number
  readonly score: number
  readonly incompleteReason: IncompleteReason | null
}

export interface RankingSummary {
  readonly totalParticipants: number
  readonly finished: number
  readonly active: number
  readonly eliminated: number
  readonly dnf: number
  readonly tiedParticipants: number
  readonly incompleteParticipants: number
}

export interface RankingReport {
  readonly runId: RunId | null
  readonly mode: ObjectiveMode
  readonly tiePolicy: TiePolicy
  readonly ended: boolean
  readonly endReason: EndReason | null
  readonly terminalTick: number | null
  readonly rankings: readonly RankingEntry[]
  readonly teamRankings: readonly TeamRankingEntry[]
  readonly summary: RankingSummary
}

export interface RulesetValidationIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export type RulesetValidationResult =
  | { readonly ok: true; readonly ruleset: ObjectiveRuleset }
  | { readonly ok: false; readonly issues: readonly RulesetValidationIssue[] }

export type EventLogValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly RulesetValidationIssue[] }

export type RankingDerivationResult =
  | { readonly ok: true; readonly report: RankingReport }
  | { readonly ok: false; readonly issues: readonly RulesetValidationIssue[] }

export interface ParticipantRuntimeState {
  readonly agentId: AgentId
  readonly teamId: string | null
  readonly status: ActorStatus
  readonly finishTick: number | null
  readonly eliminatedAtTick: number | null
  readonly recoveryCount: number
  readonly progressByObjective: ReadonlyMap<string, number>
  readonly completedStagesByObjective: ReadonlyMap<string, ReadonlySet<string>>
  readonly completionCounts: ReadonlyMap<string, number>
  readonly lastCompletionTick: ReadonlyMap<string, number>
  readonly score: number
  readonly goalCrossedObjectives: ReadonlySet<string>
}

export interface ObjectiveRuntimeState {
  readonly runId: RunId
  readonly lastTick: number
  readonly nextSequence: number
  readonly ended: boolean
  readonly endReason: EndReason | null
  readonly terminalTick: number | null
  readonly participants: ReadonlyMap<AgentId, ParticipantRuntimeState>
  readonly completedTeamObjectives: ReadonlySet<string>
  readonly recordedEvents: readonly ObjectiveEvent[]
  readonly maxRecordedEvents?: number | undefined
  readonly compactedEventsDropped?: number | undefined
}

export interface ExternalStatusChange {
  readonly agentId: AgentId
  readonly reason: string
}

export interface ScoreBonusInput {
  readonly agentId: AgentId
  readonly objectiveId: string
  readonly delta: number
  readonly reason: string
}

export interface ObjectiveTickOptions {
  readonly manualStop?: boolean | undefined
  readonly manualStopTiming?: 'immediate' | 'endOfTick' | undefined
  readonly zoneTransitions?: readonly Extract<InteractionEvent, { type: 'zoneElimination' | 'zoneRecovery' }>[] | undefined
  readonly externalEliminations?: readonly ExternalStatusChange[] | undefined
  readonly externalRecoveries?: readonly ExternalStatusChange[] | undefined
  readonly bonusScores?: readonly ScoreBonusInput[] | undefined
  readonly budget?: Partial<EvaluationWorkBudget> | undefined
  readonly maxRecordedEvents?: number | undefined
}

export interface ObjectiveTickResult {
  readonly state: ObjectiveRuntimeState
  readonly emittedEvents: readonly ObjectiveEvent[]
  readonly schemaEvents: readonly Event[]
  readonly report: RankingReport
  readonly skippedEvaluations: readonly { readonly objectiveId: string; readonly reason: string }[]
}

export interface RankingOptions {
  readonly runId?: RunId | undefined
  readonly mode: ObjectiveMode
  readonly tiePolicy?: TiePolicy | undefined
  readonly scoreTieBreaker?: EndConditionPolicy['scoreTieBreaker'] | undefined
  readonly progressTieBreaker?: EndConditionPolicy['progressTieBreaker'] | undefined
  readonly requiredObjectiveIds?: readonly string[] | undefined
  readonly requiredParticipantObjectiveIds?: readonly string[] | undefined
  readonly requiredTeamObjectiveIds?: readonly string[] | undefined
  readonly teams?: readonly TeamDefinition[] | undefined
  readonly preserveScoreOnRecovery?: boolean | undefined
  readonly preserveProgressOnRecovery?: boolean | undefined
  readonly winOnZeroActive?: LastActiveRule['winOnZeroActive'] | undefined
}
