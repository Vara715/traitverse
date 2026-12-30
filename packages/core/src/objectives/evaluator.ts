import type { AgentId, RunId } from '@traitverse/schema/shared'
import { evaluatePredicate, indexObjectsByContentId, resolveBudget } from '../interactions/predicate'
import type { ActorState, InteractionWorldState } from '../interactions/types'
import { compactObjectiveEventLog } from './longDuration'
import { deriveRankings, toSchemaEvents } from './rankings'
import { validateObjectiveRuleset } from './validation'
import type {
  DeclarativeObjective,
  EndReason,
  ObjectiveEvent,
  ObjectiveRuleset,
  ObjectiveRuntimeState,
  ObjectiveTickOptions,
  ObjectiveTickResult,
  ParticipantRosterEntry,
  ParticipantRuntimeState,
  TeamDefinition,
} from './types'

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function buildRosterFromState(state: ObjectiveRuntimeState): readonly ParticipantRosterEntry[] {
  return [...state.participants.values()].map(p => ({
    agentId: p.agentId,
    teamId: p.teamId,
  }))
}

function cloneParticipant(p: ParticipantRuntimeState): {
  agentId: AgentId
  teamId: string | null
  status: ParticipantRuntimeState['status']
  finishTick: number | null
  eliminatedAtTick: number | null
  recoveryCount: number
  progressByObjective: Map<string, number>
  completedStagesByObjective: Map<string, Set<string>>
  completionCounts: Map<string, number>
  lastCompletionTick: Map<string, number>
  score: number
  goalCrossedObjectives: Set<string>
} {
  const completedStages = new Map<string, Set<string>>()
  for (const [objId, stages] of p.completedStagesByObjective.entries()) {
    completedStages.set(objId, new Set(stages))
  }
  return {
    agentId: p.agentId,
    teamId: p.teamId,
    status: p.status,
    finishTick: p.finishTick,
    eliminatedAtTick: p.eliminatedAtTick,
    recoveryCount: p.recoveryCount,
    progressByObjective: new Map(p.progressByObjective),
    completedStagesByObjective: completedStages,
    completionCounts: new Map(p.completionCounts),
    lastCompletionTick: new Map(p.lastCompletionTick),
    score: p.score,
    goalCrossedObjectives: new Set(p.goalCrossedObjectives),
  }
}

export function createObjectiveState(
  runId: RunId,
  ruleset: ObjectiveRuleset,
  roster: readonly ParticipantRosterEntry[],
  options?: { readonly maxRecordedEvents?: number | undefined },
): ObjectiveRuntimeState {
  const teamByMember = new Map<AgentId, string>()
  for (const team of ruleset.teams) {
    for (const memberId of team.memberIds) {
      teamByMember.set(memberId, team.id)
    }
  }
  const participants = new Map<AgentId, ParticipantRuntimeState>()
  for (const entry of roster) {
    participants.set(entry.agentId, {
      agentId: entry.agentId,
      teamId: entry.teamId ?? teamByMember.get(entry.agentId) ?? null,
      status: 'active',
      finishTick: null,
      eliminatedAtTick: null,
      recoveryCount: 0,
      progressByObjective: new Map<string, number>(),
      completedStagesByObjective: new Map<string, ReadonlySet<string>>(),
      completionCounts: new Map<string, number>(),
      lastCompletionTick: new Map<string, number>(),
      score: 0,
      goalCrossedObjectives: new Set<string>(),
    })
  }
  return {
    runId,
    lastTick: 0,
    nextSequence: 1,
    ended: false,
    endReason: null,
    terminalTick: null,
    participants,
    completedTeamObjectives: new Set<string>(),
    recordedEvents: [],
    ...(options?.maxRecordedEvents !== undefined ? { maxRecordedEvents: options.maxRecordedEvents } : {}),
    compactedEventsDropped: 0,
  }
}

function appendRecordedEvents(
  state: ObjectiveRuntimeState,
  emitted: readonly ObjectiveEvent[],
  overrideCap?: number,
): { readonly recordedEvents: readonly ObjectiveEvent[]; readonly compactedEventsDropped: number } {
  const prevDropped = state.compactedEventsDropped ?? 0
  if (emitted.length === 0) {
    return { recordedEvents: state.recordedEvents, compactedEventsDropped: prevDropped }
  }
  const combined = [...state.recordedEvents, ...emitted]
  const cap = overrideCap ?? state.maxRecordedEvents
  if (cap !== undefined && combined.length > cap) {
    const compacted = compactObjectiveEventLog(combined, cap)
    return { recordedEvents: compacted.events, compactedEventsDropped: prevDropped + compacted.droppedCount }
  }
  return { recordedEvents: combined, compactedEventsDropped: prevDropped }
}

function getRequiredObjectiveIds(ruleset: ObjectiveRuleset): readonly string[] {
  const required = ruleset.objectives.filter(o => o.required).map(o => o.id)
  if (required.length > 0) return required
  const terminal = ruleset.objectives.filter(o => o.terminal).map(o => o.id)
  return terminal
}

function getRequiredParticipantObjectiveIds(ruleset: ObjectiveRuleset): readonly string[] {
  // A member who finishes early can no longer contribute to a required
  // allMembers gate. Quorum and anyMember can be satisfied by other members.
  const required = ruleset.objectives.filter(o => o.required && o.mode !== 'lastActive' &&
    (o.mode !== 'teamObjective' || o.teamRule?.aggregation === 'allMembers'))
  // Non-terminal team milestones alone do not declare an individual finish.
  if (!required.some(o => o.mode !== 'teamObjective' || o.terminal)) return []
  return required.map(o => o.id)
}

function getRequiredTeamObjectiveIds(ruleset: ObjectiveRuleset): readonly string[] {
  const required = ruleset.objectives.filter(o => o.mode === 'teamObjective' && o.required).map(o => o.id)
  if (required.length > 0) return required
  return ruleset.objectives.filter(o => o.mode === 'teamObjective' && o.terminal).map(o => o.id)
}

export function buildRankingOptions(ruleset: ObjectiveRuleset, runId?: RunId) {
  return {
    runId,
    mode: ruleset.primaryMode,
    tiePolicy: ruleset.endConditions.tiePolicy,
    scoreTieBreaker: ruleset.endConditions.scoreTieBreaker,
    progressTieBreaker: ruleset.endConditions.progressTieBreaker,
    requiredObjectiveIds: getRequiredObjectiveIds(ruleset),
    requiredParticipantObjectiveIds: getRequiredParticipantObjectiveIds(ruleset),
    requiredTeamObjectiveIds: getRequiredTeamObjectiveIds(ruleset),
    teams: ruleset.teams,
    preserveScoreOnRecovery: ruleset.recoveryPolicy.preserveScore,
    preserveProgressOnRecovery: ruleset.recoveryPolicy.preserveProgress,
    winOnZeroActive: ruleset.objectives.find(o => o.lastActiveRule !== null)?.lastActiveRule?.winOnZeroActive ?? 'latestEliminated' as const,
  }
}

function evaluateTeamSatisfied(
  team: TeamDefinition,
  objective: DeclarativeObjective,
  participants: ReadonlyMap<AgentId, { status: ParticipantRuntimeState['status']; completionCounts: Map<string, number> }>,
): { satisfied: boolean; qualifyingMembers: readonly AgentId[] } {
  const rule = objective.teamRule
  if (!rule) return { satisfied: false, qualifyingMembers: [] }

  const eligible = team.memberIds.filter(memberId => {
    const p = participants.get(memberId)
    if (!p) return false
    if (rule.requireActiveOnly && p.status === 'eliminated') return false
    return true
  })

  if (eligible.length === 0) return { satisfied: false, qualifyingMembers: [] }

  const qualifying = eligible.filter(memberId => {
    const p = participants.get(memberId)
    return p ? (p.completionCounts.get(objective.id) ?? 0) > 0 : false
  })

  switch (rule.aggregation) {
    case 'allMembers':
      return { satisfied: qualifying.length === eligible.length, qualifyingMembers: qualifying }
    case 'anyMember':
      return { satisfied: qualifying.length >= 1, qualifyingMembers: qualifying }
    case 'quorum': {
      const needed = rule.quorumCount ?? 1
      return { satisfied: qualifying.length >= needed, qualifyingMembers: qualifying }
    }
  }
}

function hasOpenRecoveryWindow(
  participants: ReadonlyMap<AgentId, { status: ParticipantRuntimeState['status']; eliminatedAtTick: number | null; recoveryCount: number }>,
  ruleset: ObjectiveRuleset,
  tick: number,
): boolean {
  const policy = ruleset.recoveryPolicy
  if (!policy.enabled || !policy.blocksCompletion) return false
  for (const p of participants.values()) {
    if (p.status !== 'eliminated') continue
    if (p.recoveryCount >= policy.maxRecoveriesPerParticipant) continue
    if (policy.windowTicks === null) return true
    if (p.eliminatedAtTick !== null && tick <= p.eliminatedAtTick + policy.windowTicks) {
      return true
    }
  }
  return false
}

/**
 * Pure, deterministic per-tick declarative objective evaluator.
 * Supports progress stages, completion order, score, team objectives, last active participant,
 * same-tick ties, elimination, optional recovery, incomplete participants (DNF), time limits,
 * manual stop, and unlimited runs (tickLimit: null).
 *
 * Once a run ends, subsequent calls leave state frozen at the terminal tick with no new events.
 */
export function evaluateObjectivesTick(
  state: ObjectiveRuntimeState,
  world: InteractionWorldState,
  ruleset: ObjectiveRuleset,
  options?: ObjectiveTickOptions,
): ObjectiveTickResult {
  const rankingOpts = buildRankingOptions(ruleset, state.runId)
  const { requiredParticipantObjectiveIds, requiredTeamObjectiveIds } = rankingOpts

  if (state.ended) {
    return {
      state,
      emittedEvents: [],
      schemaEvents: [],
      report: deriveRankings(state.recordedEvents, buildRosterFromState(state), rankingOpts),
      skippedEvaluations: [],
    }
  }

  const knownObjects = new Set(world.objects.map(o => o.contentId))
  const validation = validateObjectiveRuleset(ruleset, knownObjects)
  if (!validation.ok) {
    const first = validation.issues[0]
    throw new Error(`Invalid objective ruleset at ${first ? first.path.join('.') : '<root>'}: ${first?.message ?? 'unknown error'}`)
  }

  if (world.tick < state.lastTick) {
    throw new Error(`World tick ${world.tick} cannot precede last evaluated tick ${state.lastTick}`)
  }

  const budget = resolveBudget(options?.budget)
  const objectsByContentId = indexObjectsByContentId(world.objects)
  const emitted: ObjectiveEvent[] = []
  const skippedEvaluations: { readonly objectiveId: string; readonly reason: string }[] = []
  let nextSequence = state.nextSequence

  const emit = (event: ObjectiveEvent) => {
    emitted.push(event)
  }
  const stamp = () => {
    const sequence = nextSequence
    nextSequence += 1
    return { runId: state.runId, tick: world.tick, sequence }
  }

  // Build detached mutable draft of participants.
  const draftParticipants = new Map<AgentId, ReturnType<typeof cloneParticipant>>()
  for (const [id, p] of state.participants.entries()) {
    draftParticipants.set(id, cloneParticipant(p))
  }
  const draftCompletedTeam = new Set(state.completedTeamObjectives)

  // Deterministic actor ordering by agentId.
  const orderedActors = [...world.actors].sort((a, b) => compareStrings(a.agentId, b.agentId))
  for (const actor of orderedActors) {
    if (!draftParticipants.has(actor.agentId)) {
      draftParticipants.set(actor.agentId, {
        agentId: actor.agentId,
        teamId: actor.teamId,
        status: actor.status,
        finishTick: null,
        eliminatedAtTick: actor.eliminatedAtTick,
        recoveryCount: actor.recoveryCount,
        progressByObjective: new Map<string, number>(),
        completedStagesByObjective: new Map<string, Set<string>>(),
        completionCounts: new Map<string, number>(),
        lastCompletionTick: new Map<string, number>(),
        score: 0,
        goalCrossedObjectives: new Set<string>(),
      })
    }
  }

  const finalizeEnded = (reason: EndReason): ObjectiveTickResult => {
    emit({ ...stamp(), type: 'ended', reason })
    for (const p of draftParticipants.values()) {
      if (p.status === 'active') {
        if (ruleset.primaryMode === 'lastActive' && reason === 'completed') {
          p.status = 'finished'
          p.finishTick = world.tick
        } else {
          p.status = 'dnf'
        }
      }
    }
    const { recordedEvents, compactedEventsDropped } = appendRecordedEvents(state, emitted, options?.maxRecordedEvents)
    const nextState: ObjectiveRuntimeState = {
      runId: state.runId,
      lastTick: world.tick,
      nextSequence,
      ended: true,
      endReason: reason,
      terminalTick: world.tick,
      participants: draftParticipants,
      completedTeamObjectives: draftCompletedTeam,
      recordedEvents,
      ...(state.maxRecordedEvents !== undefined || options?.maxRecordedEvents !== undefined
        ? { maxRecordedEvents: options?.maxRecordedEvents ?? state.maxRecordedEvents }
        : {}),
      compactedEventsDropped,
    }
    return {
      state: nextState,
      emittedEvents: emitted,
      schemaEvents: toSchemaEvents(emitted),
      report: deriveRankings(recordedEvents, buildRosterFromState(nextState), rankingOpts),
      skippedEvaluations,
    }
  }

  const manualStopTiming = options?.manualStopTiming ?? 'immediate'
  if (options?.manualStop && ruleset.endConditions.allowManualStop && manualStopTiming === 'immediate') {
    return finalizeEnded('stopped')
  }

  const recPolicy = ruleset.recoveryPolicy

  const tryEliminate = (agentId: AgentId, reason: string) => {
    const p = draftParticipants.get(agentId)
    if (!p || p.status !== 'active') return
    p.status = 'eliminated'
    p.eliminatedAtTick = world.tick
    emit({
      ...stamp(),
      type: 'participantEliminated',
      agentId: p.agentId,
      teamId: p.teamId,
      reason,
      recoverable: recPolicy.enabled && p.recoveryCount < recPolicy.maxRecoveriesPerParticipant,
    })
  }

  const tryRecover = (agentId: AgentId, reason: string) => {
    if (!recPolicy.enabled) return
    const p = draftParticipants.get(agentId)
    if (!p || p.status !== 'eliminated') return
    if (p.recoveryCount >= recPolicy.maxRecoveriesPerParticipant) return
    if (p.eliminatedAtTick !== null) {
      const elapsed = world.tick - p.eliminatedAtTick
      if (elapsed < recPolicy.cooldownTicks) return
      if (recPolicy.windowTicks !== null && elapsed > recPolicy.windowTicks) return
    }
    p.status = 'active'
    p.eliminatedAtTick = null
    p.recoveryCount += 1
    if (!recPolicy.preserveProgress) {
      p.progressByObjective.clear()
      p.completedStagesByObjective.clear()
    }
    if (!recPolicy.preserveScore) {
      p.score = 0
    }
    emit({
      ...stamp(),
      type: 'participantRecovered',
      agentId: p.agentId,
      teamId: p.teamId,
      reason,
      recoveryCount: p.recoveryCount,
      progressPreserved: recPolicy.preserveProgress,
      scorePreserved: recPolicy.preserveScore,
    })
  }

  // 1. Zone rules already ran in priority order. Grouping their transitions
  // by type would undo a later hazard after an earlier recovery.
  for (const event of options?.zoneTransitions ?? []) {
    if (event.type === 'zoneElimination') tryEliminate(event.actorId, event.reason)
    else tryRecover(event.actorId, event.reason)
  }
  if (options?.externalEliminations) {
    for (const elim of [...options.externalEliminations].sort((a, b) => compareStrings(a.agentId, b.agentId))) {
      tryEliminate(elim.agentId, elim.reason)
    }
  }

  // 2. Evaluate declarative eliminationWhen predicates.
  for (const obj of ruleset.objectives) {
    if (obj.eliminationWhen === null) continue
    for (const actor of orderedActors) {
      const p = draftParticipants.get(actor.agentId)
      if (!p || p.status !== 'active') continue
      const res = evaluatePredicate(
        obj.eliminationWhen,
        { mode: 'authoritative', actor: { ...actor, status: p.status }, objectsByContentId, observed: null },
        { budget },
      )
      if (!res.ok) {
        skippedEvaluations.push({ objectiveId: obj.id, reason: res.error?.message ?? 'Elimination predicate error' })
        break
      }
      if (res.value) tryEliminate(actor.agentId, `objective:${obj.id}`)
    }
  }

  // 3. Evaluate optional recovery (external recoveries and/or declarative recoverWhen).
  if (options?.externalRecoveries) {
    for (const rec of [...options.externalRecoveries].sort((a, b) => compareStrings(a.agentId, b.agentId))) {
      tryRecover(rec.agentId, rec.reason)
    }
  }

  if (recPolicy.enabled && recPolicy.recoverWhen !== null) {
    for (const actor of orderedActors) {
      const p = draftParticipants.get(actor.agentId)
      if (!p || p.status !== 'eliminated') continue
      const res = evaluatePredicate(
        recPolicy.recoverWhen,
        { mode: 'authoritative', actor: { ...actor, status: p.status }, objectsByContentId, observed: null },
        { budget },
      )
      if (!res.ok) {
        skippedEvaluations.push({ objectiveId: 'recovery', reason: res.error?.message ?? 'Recovery predicate error' })
        break
      }
      if (res.value) {
        tryRecover(actor.agentId, 'recoveryPolicy')
      }
    }
  }

  // 4. Apply bonus scores (e.g. from resource pickups or puzzle solves during this tick).
  if (options?.bonusScores) {
    for (const bonus of [...options.bonusScores].sort((a, b) => compareStrings(a.agentId, b.agentId))) {
      const p = draftParticipants.get(bonus.agentId)
      if (!p || !Number.isFinite(bonus.delta) || bonus.delta === 0) continue
      p.score += bonus.delta
      emit({
        ...stamp(),
        type: 'scoreAwarded',
        agentId: p.agentId,
        teamId: p.teamId,
        objectiveId: bonus.objectiveId,
        delta: bonus.delta,
        totalScore: p.score,
        reason: bonus.reason,
      })
    }
  }

  const tryComplete = (obj: DeclarativeObjective, actor: ActorState, participant: ReturnType<typeof cloneParticipant>) => {
    const previous = participant.completionCounts.get(obj.id) ?? 0
    if (previous > 0 && (!obj.repeatable || previous >= obj.maxCompletionsPerParticipant)) return
    const lastTick = participant.lastCompletionTick.get(obj.id)
    if (lastTick !== undefined && world.tick - lastTick < obj.cooldownTicks) return

    const result = evaluatePredicate(obj.completeWhen, { mode: 'authoritative', actor, objectsByContentId, observed: null }, { budget })
    if (!result.ok) {
      skippedEvaluations.push({ objectiveId: obj.id, reason: result.error?.message ?? 'Completion predicate error' })
      return
    }
    if (!result.value) return

    const { agentId, teamId } = participant
    participant.completionCounts.set(obj.id, previous + 1)
    participant.lastCompletionTick.set(obj.id, world.tick)
    const progress = participant.progressByObjective.get(obj.id) ?? 0
    if (progress < 1 && (obj.terminal || obj.mode === 'progress')) {
      participant.progressByObjective.set(obj.id, 1)
      emit({ ...stamp(), type: 'objectiveProgress', agentId, teamId, objectiveId: obj.id,
        stageId: null, progress: 1, delta: 1 - progress })
    }
    emit({ ...stamp(), type: 'objectiveCompleted', agentId, teamId, objectiveId: obj.id,
      points: obj.points, completionNumber: previous + 1, firstCompletion: previous === 0 })
    if (obj.points > 0) {
      participant.score += obj.points
      emit({ ...stamp(), type: 'scoreAwarded', agentId, teamId, objectiveId: obj.id,
        delta: obj.points, totalScore: participant.score, reason: `objective:${obj.id}` })
    }
  }

  // 5. Evaluate progress stages & objective completions for active participants.
  for (const obj of ruleset.objectives) {
    if (obj.mode === 'lastActive' && obj.progressStages.length === 0) continue

    const totalStageWeight = obj.progressStages.reduce((sum, s) => sum + s.weight, 0)

    for (const actor of orderedActors) {
      const p = draftParticipants.get(actor.agentId)
      if (!p || p.status !== 'active') continue

      const actorView: ActorState = {
        ...actor,
        status: p.status,
        eliminatedAtTick: p.eliminatedAtTick,
        recoveryCount: p.recoveryCount,
      }

      // Progress stages (monotonic high-water mark per stage).
      if (obj.progressStages.length > 0 && totalStageWeight > 0) {
        let stageSet = p.completedStagesByObjective.get(obj.id)
        if (!stageSet) {
          stageSet = new Set<string>()
          p.completedStagesByObjective.set(obj.id, stageSet)
        }
        const prevProgress = p.progressByObjective.get(obj.id) ?? 0
        for (const stage of obj.progressStages) {
          if (stageSet.has(stage.id)) continue
          const stageRes = evaluatePredicate(
            stage.when,
            { mode: 'authoritative', actor: actorView, objectsByContentId, observed: null },
            { budget },
          )
          if (!stageRes.ok) {
            skippedEvaluations.push({ objectiveId: obj.id, reason: stageRes.error?.message ?? 'Progress stage error' })
            continue
          }
          if (stageRes.value) {
            stageSet.add(stage.id)
            let achievedWeight = 0
            for (const s of obj.progressStages) {
              if (stageSet.has(s.id)) achievedWeight += s.weight
            }
            const nextProgress = Math.min(1, achievedWeight / totalStageWeight)
            const currentBest = p.progressByObjective.get(obj.id) ?? prevProgress
            if (nextProgress > currentBest) {
              p.progressByObjective.set(obj.id, nextProgress)
              emit({
                ...stamp(),
                type: 'objectiveProgress',
                agentId: p.agentId,
                teamId: p.teamId,
                objectiveId: obj.id,
                stageId: stage.id,
                progress: nextProgress,
                delta: nextProgress - currentBest,
              })
            }
          }
        }
      }

      if (obj.mode !== 'lastActive') tryComplete(obj, actorView, p)
    }
  }

  for (const actor of orderedActors) {
    const participant = draftParticipants.get(actor.agentId)!
    if (participant.status !== 'active') continue
    const terminal = ruleset.objectives.find(obj =>
      obj.terminal && obj.mode !== 'lastActive' && participant.completionCounts.has(obj.id))
    const finished = requiredParticipantObjectiveIds.length > 0
      ? requiredParticipantObjectiveIds.every(id => participant.completionCounts.has(id))
      : terminal !== undefined
    if (!finished) continue
    participant.status = 'finished'
    participant.finishTick = world.tick
    if (terminal) {
      participant.goalCrossedObjectives.add(terminal.id)
      emit({ ...stamp(), type: 'goalCrossed', agentId: participant.agentId, objectiveId: terminal.id })
    }
  }

  // 6. Evaluate team objectives.
  for (const obj of ruleset.objectives) {
    if (obj.mode !== 'teamObjective') continue
    for (const team of ruleset.teams) {
      const teamObjKey = `${team.id}:${obj.id}`
      if (draftCompletedTeam.has(teamObjKey)) continue
      const { satisfied, qualifyingMembers } = evaluateTeamSatisfied(team, obj, draftParticipants)
      if (!satisfied) continue
      draftCompletedTeam.add(teamObjKey)
      emit({
        ...stamp(),
        type: 'teamObjectiveCompleted',
        teamId: team.id,
        objectiveId: obj.id,
        memberIds: qualifyingMembers,
        points: obj.points,
        aggregation: obj.teamRule?.aggregation ?? 'allMembers',
      })
      if (obj.points > 0) {
        for (const memberId of team.memberIds) {
          const member = draftParticipants.get(memberId)
          if (!member) continue
          member.score += obj.points
          emit({
            ...stamp(),
            type: 'scoreAwarded',
            agentId: member.agentId,
            teamId: team.id,
            objectiveId: obj.id,
            delta: obj.points,
            totalScore: member.score,
            reason: `teamObjective:${obj.id}`,
          })
        }
      }
    }
  }

  // 7. Evaluate explicit end conditions.
  if (options?.manualStop && ruleset.endConditions.allowManualStop && manualStopTiming === 'endOfTick') {
    return finalizeEnded('stopped')
  }

  const recoveryBlocking = hasOpenRecoveryWindow(draftParticipants, ruleset, world.tick)
  const condition = ruleset.endConditions.completionCondition
  let completed = false

  if (!recoveryBlocking) {
    const values = [...draftParticipants.values()]
    const activeCount = values.filter(p => p.status === 'active').length
    const finishedCount = values.filter(p => p.status === 'finished').length

    switch (condition) {
      case 'allActiveFinished':
        completed = values.length > 0 && activeCount === 0
        break
      case 'firstFinished':
        completed = finishedCount >= 1
        break
      case 'teamCompleted': {
        completed =
          requiredTeamObjectiveIds.length > 0 &&
          ruleset.teams.some(team => requiredTeamObjectiveIds.every(objId => draftCompletedTeam.has(`${team.id}:${objId}`)))
        break
      }
      case 'allTeamsCompleted': {
        completed =
          requiredTeamObjectiveIds.length > 0 &&
          ruleset.teams.length > 0 &&
          ruleset.teams.every(team => requiredTeamObjectiveIds.every(objId => draftCompletedTeam.has(`${team.id}:${objId}`)))
        break
      }
      case 'lastActive': {
        const minSurvivors = ruleset.objectives.find(o => o.lastActiveRule !== null)?.lastActiveRule?.minSurvivors ?? 1
        completed = values.length > 0 && activeCount <= minSurvivors
        break
      }
      case 'never':
        completed = false
        break
    }
  }

  if (completed) {
    if (condition === 'lastActive') {
      for (const objective of ruleset.objectives) {
        if (objective.mode !== 'lastActive') continue
        for (const actor of orderedActors) {
          const participant = draftParticipants.get(actor.agentId)!
          if (participant.status !== 'active') continue
          const actorView: ActorState = {
            ...actor,
            status: participant.status,
            eliminatedAtTick: participant.eliminatedAtTick,
            recoveryCount: participant.recoveryCount,
          }
          tryComplete(objective, actorView, participant)
        }
      }
    }
    return finalizeEnded('completed')
  }

  if (ruleset.endConditions.tickLimit !== null && world.tick >= ruleset.endConditions.tickLimit) {
    return finalizeEnded('tickLimit')
  }

  const { recordedEvents, compactedEventsDropped } = appendRecordedEvents(state, emitted, options?.maxRecordedEvents)
  const nextState: ObjectiveRuntimeState = {
    runId: state.runId,
    lastTick: world.tick,
    nextSequence,
    ended: false,
    endReason: null,
    terminalTick: null,
    participants: draftParticipants,
    completedTeamObjectives: draftCompletedTeam,
    recordedEvents,
    ...(state.maxRecordedEvents !== undefined || options?.maxRecordedEvents !== undefined
      ? { maxRecordedEvents: options?.maxRecordedEvents ?? state.maxRecordedEvents }
      : {}),
    compactedEventsDropped,
  }

  return {
    state: nextState,
    emittedEvents: emitted,
    schemaEvents: toSchemaEvents(emitted),
    report: deriveRankings(recordedEvents, buildRosterFromState(nextState), rankingOpts),
    skippedEvaluations,
  }
}
