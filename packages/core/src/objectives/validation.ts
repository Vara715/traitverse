import { PredicateSchema, visitPredicate } from '@traitverse/schema/rules'
import { AgentIdSchema, ContentIdSchema, LIMITS, NameSchema, TickSchema } from '@traitverse/schema/shared'
import type {
  EndConditionPolicy,
  ObjectiveEvent,
  ObjectiveMode,
  ObjectiveRuleset,
  RecoveryPolicy,
  RulesetValidationIssue,
  RulesetValidationResult,
  EventLogValidationResult,
} from './types'

export const MAX_PROGRESS_STAGES = 16
export const MAX_OBJECTIVE_POINTS = 100_000
export const MAX_COMPLETIONS_PER_PARTICIPANT = 1000
export const MAX_EVENT_LOG_ENTRIES = 200_000

export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = Object.freeze({
  enabled: false,
  maxRecoveriesPerParticipant: 1,
  windowTicks: null,
  cooldownTicks: 0,
  preserveProgress: true,
  preserveScore: true,
  blocksCompletion: false,
  recoverWhen: null,
})

export const DEFAULT_END_CONDITIONS: EndConditionPolicy = Object.freeze({
  tickLimit: 1800,
  allowManualStop: true,
  completionCondition: 'allActiveFinished',
  tiePolicy: 'competition',
  scoreTieBreaker: 'tie',
  progressTieBreaker: 'tie',
})

const VALID_MODES = new Set<ObjectiveMode>(['progress', 'completionOrder', 'score', 'teamObjective', 'lastActive'])
const VALID_COMPLETION = new Set(['allActiveFinished', 'firstFinished', 'teamCompleted', 'allTeamsCompleted', 'lastActive', 'never'])
const VALID_TIE_POLICY = new Set(['competition', 'dense'])
const VALID_SCORE_TIE_BREAKER = new Set(['tie', 'earlierLastScoreTick', 'higherProgress'])
const VALID_PROGRESS_TIE_BREAKER = new Set(['tie', 'earlierTick'])
const VALID_AGGREGATION = new Set(['allMembers', 'anyMember', 'quorum'])

function validatePredicateRefs(
  predicate: unknown,
  path: readonly (string | number)[],
  knownObjectIds: ReadonlySet<string> | undefined,
  issues: RulesetValidationIssue[],
): void {
  const parsed = PredicateSchema.safeParse(predicate)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({ path: [...path, ...issue.path], message: issue.message })
    }
    return
  }
  if (!knownObjectIds) return
  visitPredicate(parsed.data, (node, relPath) => {
    if ('objectId' in node && !knownObjectIds.has(node.objectId)) {
      issues.push({
        path: [...path, ...relPath, 'objectId'],
        message: `Unknown object reference '${node.objectId}'`,
      })
    }
  })
}

export function validateObjectiveRuleset(
  ruleset: ObjectiveRuleset,
  knownObjectIds?: ReadonlySet<string>,
  knownAgentIds?: ReadonlySet<string>,
): RulesetValidationResult {
  const issues: RulesetValidationIssue[] = []

  if (!ContentIdSchema.safeParse(ruleset.id).success) {
    issues.push({ path: ['id'], message: `Invalid ruleset ID '${ruleset.id}'` })
  }
  if (!NameSchema.safeParse(ruleset.name).success) {
    issues.push({ path: ['name'], message: 'Ruleset name must be 1–80 characters' })
  }
  if (!VALID_MODES.has(ruleset.primaryMode)) {
    issues.push({ path: ['primaryMode'], message: `Unsupported objective mode '${String(ruleset.primaryMode)}'` })
  }

  // Teams validation
  const teamIds = new Set<string>()
  const assignedAgents = new Set<string>()
  if (ruleset.teams.length > LIMITS.agents) {
    issues.push({ path: ['teams'], message: `Team count ${ruleset.teams.length} exceeds limit ${LIMITS.agents}` })
  }
  for (let i = 0; i < ruleset.teams.length; i += 1) {
    const team = ruleset.teams[i]
    if (!team) continue
    if (!ContentIdSchema.safeParse(team.id).success) {
      issues.push({ path: ['teams', i, 'id'], message: `Invalid team ID '${team.id}'` })
    } else if (teamIds.has(team.id)) {
      issues.push({ path: ['teams', i, 'id'], message: `Duplicate team ID '${team.id}'` })
    } else {
      teamIds.add(team.id)
    }
    if (!NameSchema.safeParse(team.name).success) {
      issues.push({ path: ['teams', i, 'name'], message: 'Team name must be 1–80 characters' })
    }
    if (team.memberIds.length === 0) {
      issues.push({ path: ['teams', i, 'memberIds'], message: `Team '${team.id}' must contain at least one member` })
    }
    for (let j = 0; j < team.memberIds.length; j += 1) {
      const memberId = team.memberIds[j]
      if (!memberId) continue
      if (!AgentIdSchema.safeParse(memberId).success) {
        issues.push({ path: ['teams', i, 'memberIds', j], message: `Invalid agent ID '${memberId}'` })
      } else if (knownAgentIds && !knownAgentIds.has(memberId)) {
        issues.push({ path: ['teams', i, 'memberIds', j], message: `Team '${team.id}' references unknown participant '${memberId}'` })
      } else if (assignedAgents.has(memberId)) {
        issues.push({ path: ['teams', i, 'memberIds', j], message: `Participant '${memberId}' is assigned to multiple teams` })
      } else {
        assignedAgents.add(memberId)
      }
    }
  }

  // Objectives validation
  if (ruleset.objectives.length < 1 || ruleset.objectives.length > LIMITS.objectives) {
    issues.push({
      path: ['objectives'],
      message: `Expected between 1 and ${LIMITS.objectives} objectives (got ${ruleset.objectives.length})`,
    })
  }
  const seenObjectiveIds = new Set<string>()
  for (let i = 0; i < ruleset.objectives.length; i += 1) {
    const obj = ruleset.objectives[i]
    if (!obj) continue
    const base = ['objectives', i] as const
    if (!ContentIdSchema.safeParse(obj.id).success) {
      issues.push({ path: [...base, 'id'], message: `Invalid objective ID '${obj.id}'` })
    } else if (seenObjectiveIds.has(obj.id)) {
      issues.push({ path: [...base, 'id'], message: `Duplicate objective ID '${obj.id}'` })
    } else {
      seenObjectiveIds.add(obj.id)
    }
    if (!NameSchema.safeParse(obj.name).success) {
      issues.push({ path: [...base, 'name'], message: 'Objective name must be 1–80 characters' })
    }
    if (!VALID_MODES.has(obj.mode)) {
      issues.push({ path: [...base, 'mode'], message: `Unsupported objective mode '${String(obj.mode)}'` })
    }
    validatePredicateRefs(obj.completeWhen, [...base, 'completeWhen'], knownObjectIds, issues)

    if (!Number.isFinite(obj.points) || obj.points < 0 || obj.points > MAX_OBJECTIVE_POINTS) {
      issues.push({ path: [...base, 'points'], message: `Points must be a finite number in 0..${MAX_OBJECTIVE_POINTS}` })
    }
    if (!Number.isInteger(obj.maxCompletionsPerParticipant) || obj.maxCompletionsPerParticipant < 1 || obj.maxCompletionsPerParticipant > MAX_COMPLETIONS_PER_PARTICIPANT) {
      issues.push({
        path: [...base, 'maxCompletionsPerParticipant'],
        message: `maxCompletionsPerParticipant must be an integer in 1..${MAX_COMPLETIONS_PER_PARTICIPANT}`,
      })
    }
    if (!TickSchema.safeParse(obj.cooldownTicks).success) {
      issues.push({ path: [...base, 'cooldownTicks'], message: 'cooldownTicks must be a non-negative integer tick' })
    }

    if (obj.progressStages.length > MAX_PROGRESS_STAGES) {
      issues.push({ path: [...base, 'progressStages'], message: `progressStages exceeds maximum of ${MAX_PROGRESS_STAGES}` })
    } else if (obj.progressStages.length > 0) {
      const stageIds = new Set<string>()
      let totalWeight = 0
      for (let s = 0; s < obj.progressStages.length; s += 1) {
        const stage = obj.progressStages[s]
        if (!stage) continue
        if (!ContentIdSchema.safeParse(stage.id).success) {
          issues.push({ path: [...base, 'progressStages', s, 'id'], message: `Invalid stage ID '${stage.id}'` })
        } else if (stageIds.has(stage.id)) {
          issues.push({ path: [...base, 'progressStages', s, 'id'], message: `Duplicate stage ID '${stage.id}'` })
        } else {
          stageIds.add(stage.id)
        }
        if (!Number.isFinite(stage.weight) || stage.weight <= 0) {
          issues.push({ path: [...base, 'progressStages', s, 'weight'], message: 'Stage weight must be a positive finite number' })
        } else {
          totalWeight += stage.weight
        }
        validatePredicateRefs(stage.when, [...base, 'progressStages', s, 'when'], knownObjectIds, issues)
      }
      if (totalWeight <= 0) {
        issues.push({ path: [...base, 'progressStages'], message: 'Progress stage weights must sum to a positive number' })
      }
    }

    if (obj.mode === 'teamObjective') {
      if (ruleset.teams.length === 0) {
        issues.push({ path: [...base, 'teamRule'], message: 'teamObjective requires at least one team definition' })
      }
      if (!obj.teamRule) {
        issues.push({ path: [...base, 'teamRule'], message: 'teamObjective requires a teamRule' })
      } else {
        if (!VALID_AGGREGATION.has(obj.teamRule.aggregation)) {
          issues.push({ path: [...base, 'teamRule', 'aggregation'], message: `Unsupported aggregation '${String(obj.teamRule.aggregation)}'` })
        }
        if (obj.teamRule.aggregation === 'quorum') {
          if (obj.teamRule.quorumCount === null || !Number.isInteger(obj.teamRule.quorumCount) || obj.teamRule.quorumCount < 1) {
            issues.push({ path: [...base, 'teamRule', 'quorumCount'], message: 'quorum aggregation requires a positive integer quorumCount' })
          }
        }
      }
    }

    if (obj.eliminationWhen !== null) {
      validatePredicateRefs(obj.eliminationWhen, [...base, 'eliminationWhen'], knownObjectIds, issues)
    }

    if (obj.lastActiveRule !== null) {
      if (!Number.isInteger(obj.lastActiveRule.minSurvivors) || obj.lastActiveRule.minSurvivors < 1 || obj.lastActiveRule.minSurvivors > LIMITS.agents) {
        issues.push({
          path: [...base, 'lastActiveRule', 'minSurvivors'],
          message: `minSurvivors must be an integer in 1..${LIMITS.agents}`,
        })
      }
      if (obj.lastActiveRule.winOnZeroActive !== 'draw' && obj.lastActiveRule.winOnZeroActive !== 'latestEliminated') {
        issues.push({
          path: [...base, 'lastActiveRule', 'winOnZeroActive'],
          message: `Unsupported winOnZeroActive '${String(obj.lastActiveRule.winOnZeroActive)}'`,
        })
      }
    }
  }

  // Recovery policy validation
  const rec = ruleset.recoveryPolicy
  if (!Number.isInteger(rec.maxRecoveriesPerParticipant) || rec.maxRecoveriesPerParticipant < 0 || rec.maxRecoveriesPerParticipant > 16) {
    issues.push({ path: ['recoveryPolicy', 'maxRecoveriesPerParticipant'], message: 'maxRecoveriesPerParticipant must be an integer in 0..16' })
  }
  if (rec.windowTicks !== null && !TickSchema.min(1).safeParse(rec.windowTicks).success) {
    issues.push({ path: ['recoveryPolicy', 'windowTicks'], message: 'windowTicks must be null or a positive integer tick' })
  }
  if (!TickSchema.safeParse(rec.cooldownTicks).success) {
    issues.push({ path: ['recoveryPolicy', 'cooldownTicks'], message: 'cooldownTicks must be a non-negative integer tick' })
  }
  if (rec.recoverWhen !== null) {
    validatePredicateRefs(rec.recoverWhen, ['recoveryPolicy', 'recoverWhen'], knownObjectIds, issues)
  }

  // End conditions validation
  const end = ruleset.endConditions
  if (end.tickLimit !== null && !TickSchema.min(1).safeParse(end.tickLimit).success) {
    issues.push({ path: ['endConditions', 'tickLimit'], message: `tickLimit must be null (unlimited) or an integer in 1..${LIMITS.tick}` })
  }
  if (!VALID_COMPLETION.has(end.completionCondition)) {
    issues.push({ path: ['endConditions', 'completionCondition'], message: `Unsupported completionCondition '${String(end.completionCondition)}'` })
  }
  if (!VALID_TIE_POLICY.has(end.tiePolicy)) {
    issues.push({ path: ['endConditions', 'tiePolicy'], message: `Unsupported tiePolicy '${String(end.tiePolicy)}'` })
  }
  if (!VALID_SCORE_TIE_BREAKER.has(end.scoreTieBreaker)) {
    issues.push({ path: ['endConditions', 'scoreTieBreaker'], message: `Unsupported scoreTieBreaker '${String(end.scoreTieBreaker)}'` })
  }
  if (!VALID_PROGRESS_TIE_BREAKER.has(end.progressTieBreaker)) {
    issues.push({ path: ['endConditions', 'progressTieBreaker'], message: `Unsupported progressTieBreaker '${String(end.progressTieBreaker)}'` })
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, ruleset }
}

export function validateObjectiveEventLog(events: readonly ObjectiveEvent[]): EventLogValidationResult {
  const issues: RulesetValidationIssue[] = []
  if (events.length > MAX_EVENT_LOG_ENTRIES) {
    return {
      ok: false,
      issues: [{ path: [], message: `Event log length ${events.length} exceeds limit ${MAX_EVENT_LOG_ENTRIES}` }],
    }
  }

  let runId: string | null = null
  let lastTick = 0
  let lastSequence = 0
  let endedAtIndex: number | null = null

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (!event) continue
    if (runId === null) {
      runId = event.runId
    } else if (event.runId !== runId) {
      issues.push({ path: [i, 'runId'], message: `Event belongs to '${event.runId}', expected '${runId}'` })
    }
    if (!Number.isInteger(event.tick) || event.tick < 0 || event.tick > LIMITS.tick) {
      issues.push({ path: [i, 'tick'], message: `Invalid tick ${event.tick}` })
    } else if (event.tick < lastTick) {
      issues.push({ path: [i, 'tick'], message: `Tick ${event.tick} precedes previous event tick ${lastTick}` })
    } else {
      lastTick = event.tick
    }
    if (!Number.isInteger(event.sequence) || event.sequence < 1 || event.sequence > LIMITS.tick) {
      issues.push({ path: [i, 'sequence'], message: `Invalid sequence ${event.sequence}` })
    } else if (event.sequence <= lastSequence) {
      issues.push({ path: [i, 'sequence'], message: `Sequence ${event.sequence} must strictly exceed previous sequence ${lastSequence}` })
    } else {
      lastSequence = event.sequence
    }
    if (event.type === 'objectiveProgress') {
      if (!Number.isFinite(event.progress) || event.progress < 0 || event.progress > 1) {
        issues.push({ path: [i, 'progress'], message: `Invalid progress ${event.progress}` })
      }
      if (!Number.isFinite(event.delta)) {
        issues.push({ path: [i, 'delta'], message: `Invalid progress delta ${event.delta}` })
      }
    } else if (event.type === 'scoreAwarded') {
      if (!Number.isFinite(event.delta)) {
        issues.push({ path: [i, 'delta'], message: `Invalid score delta ${event.delta}` })
      }
      if (!Number.isFinite(event.totalScore)) {
        issues.push({ path: [i, 'totalScore'], message: `Invalid totalScore ${event.totalScore}` })
      }
    } else if (event.type === 'objectiveCompleted') {
      if (!Number.isFinite(event.points) || event.points < 0) {
        issues.push({ path: [i, 'points'], message: `Invalid objective points ${event.points}` })
      }
    } else if (event.type === 'teamObjectiveCompleted') {
      if (!Number.isFinite(event.points) || event.points < 0) {
        issues.push({ path: [i, 'points'], message: `Invalid team objective points ${event.points}` })
      }
    } else if (event.type === 'participantRecovered') {
      if (!Number.isInteger(event.recoveryCount) || event.recoveryCount < 0) {
        issues.push({ path: [i, 'recoveryCount'], message: `Invalid recoveryCount ${event.recoveryCount}` })
      }
    }
    if (endedAtIndex !== null) {
      issues.push({ path: [i], message: `Event recorded after terminal 'ended' event at index ${endedAtIndex}` })
    }
    if (event.type === 'ended') {
      endedAtIndex = i
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true }
}
