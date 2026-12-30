import { EventSchema } from '@traitverse/schema/runtime'
import type { Event } from '@traitverse/schema/runtime'
import type { AgentId } from '@traitverse/schema/shared'
import type { ActorStatus } from '../interactions/types'
import { canonicalJson, fnv1a32 } from '../replay/checksum'
import { validateObjectiveEventLog } from './validation'
import type {
  EndConditionPolicy,
  EndReason,
  IncompleteReason,
  ObjectiveEvent,
  ParticipantRosterEntry,
  RankingDerivationResult,
  RankingEntry,
  RankingOptions,
  RankingReport,
  TeamRankingEntry,
  TiePolicy,
} from './types'

interface ParticipantAccumulator {
  readonly agentId: AgentId
  teamId: string | null
  status: ActorStatus
  finishTick: number | null
  eliminatedAtTick: number | null
  recoveryCount: number
  progressByObjective: Map<string, number>
  peakProgress: number
  lastProgressTick: number | null
  score: number
  lastScoreTick: number | null
  completedObjectiveIds: Set<string>
  eventCount: number
}

interface TeamAccumulator {
  readonly teamId: string
  readonly memberIds: readonly AgentId[]
  finishTick: number | null
  completedObjectiveIds: Set<string>
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assignRanks<T>(
  orderedItems: readonly T[],
  tiePolicy: TiePolicy,
  isSameKey: (prev: T, curr: T) => boolean,
): { readonly ranks: readonly number[]; readonly tied: readonly boolean[] } {
  const ranks: number[] = []
  const countByRank = new Map<number, number>()
  let currentRank = 0
  for (let i = 0; i < orderedItems.length; i += 1) {
    const item = orderedItems[i]
    const prev = i > 0 ? orderedItems[i - 1] : undefined
    if (item === undefined) continue
    if (i === 0 || prev === undefined || !isSameKey(prev, item)) {
      currentRank = tiePolicy === 'dense' ? currentRank + 1 : i + 1
    }
    ranks.push(currentRank)
    countByRank.set(currentRank, (countByRank.get(currentRank) ?? 0) + 1)
  }
  const tied = ranks.map(rank => (countByRank.get(rank) ?? 0) > 1)
  return { ranks, tied }
}

function resolveIncompleteReason(
  status: ActorStatus,
  ended: boolean,
  endReason: EndReason | null,
): IncompleteReason | null {
  if (status === 'finished') return null
  if (status === 'eliminated') return 'eliminated'
  if (!ended) return 'inProgress'
  if (endReason === 'tickLimit') return 'timeLimit'
  if (endReason === 'stopped') return 'manualStop'
  return 'runEnded'
}

function deriveTeamRankings(
  teamAccs: Map<string, TeamAccumulator>,
  participants: Map<AgentId, ParticipantAccumulator>,
  ended: boolean,
  endReason: EndReason | null,
  mode: RankingOptions['mode'],
  tiePolicy: TiePolicy,
  scoreTieBreaker: EndConditionPolicy['scoreTieBreaker'],
  progressTieBreaker: EndConditionPolicy['progressTieBreaker'],
  hasRequiredTeamObjectives: boolean,
): readonly TeamRankingEntry[] {
  if (teamAccs.size === 0) return []

  const metaByTeam = new Map<string, {
    latestEliminatedTick: number | null
    lastScoreTick: number | null
    lastProgressTick: number | null
    dnfMembers: number
  }>()
  const draft = [...teamAccs.values()].map(team => {
    let finishedMembers = 0
    let activeMembers = 0
    let eliminatedMembers = 0
    let dnfMembers = 0
    let progressSum = 0
    let scoreSum = 0
    let latestEliminatedTick: number | null = null
    let lastScoreTick: number | null = null
    let lastProgressTick: number | null = null
    let maxMemberFinishTick: number | null = null
    for (const memberId of team.memberIds) {
      const p = participants.get(memberId)
      if (!p) continue
      if (p.status === 'finished') {
        finishedMembers += 1
        if (p.finishTick !== null && (maxMemberFinishTick === null || p.finishTick > maxMemberFinishTick)) {
          maxMemberFinishTick = p.finishTick
        }
      } else if (p.status === 'eliminated') {
        eliminatedMembers += 1
        if (p.eliminatedAtTick !== null && (latestEliminatedTick === null || p.eliminatedAtTick > latestEliminatedTick)) {
          latestEliminatedTick = p.eliminatedAtTick
        }
      } else if (p.status === 'dnf') {
        dnfMembers += 1
      } else {
        activeMembers += 1
      }
      if (p.lastScoreTick !== null && (lastScoreTick === null || p.lastScoreTick > lastScoreTick)) {
        lastScoreTick = p.lastScoreTick
      }
      if (p.lastProgressTick !== null && (lastProgressTick === null || p.lastProgressTick > lastProgressTick)) {
        lastProgressTick = p.lastProgressTick
      }
      progressSum += p.peakProgress
      scoreSum += p.score
    }
    const avgProgress = team.memberIds.length > 0 ? progressSum / team.memberIds.length : 0
    const survived = mode === 'lastActive' && endReason === 'completed' && finishedMembers > 0
    const membersFinished = !hasRequiredTeamObjectives && team.memberIds.length > 0 &&
      (finishedMembers === team.memberIds.length || survived)
    const resolvedFinishTick = team.finishTick ?? (membersFinished ? maxMemberFinishTick : null)
    if (resolvedFinishTick !== null && (avgProgress < 1 || lastProgressTick === null || lastProgressTick > resolvedFinishTick)) {
      lastProgressTick = resolvedFinishTick
    }
    metaByTeam.set(team.teamId, { latestEliminatedTick, lastScoreTick, lastProgressTick, dnfMembers })
    const status: ActorStatus =
      resolvedFinishTick !== null
        ? 'finished'
        : eliminatedMembers === team.memberIds.length && team.memberIds.length > 0
          ? 'eliminated'
          : ended
            ? 'dnf'
            : 'active'
    return {
      teamId: team.teamId,
      memberIds: team.memberIds,
      finishTick: resolvedFinishTick,
      completedObjectiveIds: [...team.completedObjectiveIds].sort(compareStrings),
      finishedMembers,
      activeMembers,
      eliminatedMembers,
      progress: resolvedFinishTick !== null ? 1 : Math.min(1, avgProgress),
      score: scoreSum,
      status,
      incompleteReason: resolveIncompleteReason(status, ended, endReason),
    }
  })

  if (mode === 'score') {
    draft.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (scoreTieBreaker === 'earlierLastScoreTick') {
        const at = metaByTeam.get(a.teamId)?.lastScoreTick ?? Number.POSITIVE_INFINITY
        const bt = metaByTeam.get(b.teamId)?.lastScoreTick ?? Number.POSITIVE_INFINITY
        if (at !== bt) return at - bt
      } else if (scoreTieBreaker === 'higherProgress') {
        if (b.progress !== a.progress) return b.progress - a.progress
      }
      return compareStrings(a.teamId, b.teamId)
    })
    const { ranks, tied } = assignRanks(draft, tiePolicy, (a, b) => {
      if (a.score !== b.score) return false
      if (scoreTieBreaker === 'earlierLastScoreTick') {
        return (metaByTeam.get(a.teamId)?.lastScoreTick ?? null) === (metaByTeam.get(b.teamId)?.lastScoreTick ?? null)
      }
      if (scoreTieBreaker === 'higherProgress') return a.progress === b.progress
      return true
    })
    return draft.map((entry, idx) => ({ ...entry, rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
  }

  if (mode === 'progress') {
    draft.sort((a, b) => {
      if (b.progress !== a.progress) return b.progress - a.progress
      if (progressTieBreaker === 'earlierTick') {
        const at = metaByTeam.get(a.teamId)?.lastProgressTick ?? Number.POSITIVE_INFINITY
        const bt = metaByTeam.get(b.teamId)?.lastProgressTick ?? Number.POSITIVE_INFINITY
        if (at !== bt) return at - bt
      }
      return compareStrings(a.teamId, b.teamId)
    })
    const { ranks, tied } = assignRanks(draft, tiePolicy, (a, b) => {
      if (a.progress !== b.progress) return false
      if (progressTieBreaker === 'earlierTick') {
        return (metaByTeam.get(a.teamId)?.lastProgressTick ?? null) === (metaByTeam.get(b.teamId)?.lastProgressTick ?? null)
      }
      return true
    })
    return draft.map((entry, idx) => ({ ...entry, rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
  }

  if (mode === 'lastActive') {
    const survivingCount = (t: (typeof draft)[number]) =>
      t.activeMembers + t.finishedMembers + (metaByTeam.get(t.teamId)?.dnfMembers ?? 0)
    const compareSurvival = (a: (typeof draft)[number], b: (typeof draft)[number]) => {
      const aSurviving = survivingCount(a)
      const bSurviving = survivingCount(b)
      if (bSurviving !== aSurviving) return bSurviving - aSurviving
      if (aSurviving > 0 && a.eliminatedMembers !== b.eliminatedMembers) return a.eliminatedMembers - b.eliminatedMembers
      const at = metaByTeam.get(a.teamId)?.latestEliminatedTick ?? -1
      const bt = metaByTeam.get(b.teamId)?.latestEliminatedTick ?? -1
      return bt - at
    }
    draft.sort((a, b) => compareSurvival(a, b) || compareStrings(a.teamId, b.teamId))
    const { ranks, tied } = assignRanks(draft, tiePolicy, (a, b) => compareSurvival(a, b) === 0)
    return draft.map((entry, idx) => ({ ...entry, rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
  }

  const finished = draft
    .filter(t => t.finishTick !== null)
    .sort((a, b) => ((a.finishTick ?? 0) !== (b.finishTick ?? 0) ? (a.finishTick ?? 0) - (b.finishTick ?? 0) : compareStrings(a.teamId, b.teamId)))
  const { ranks, tied } = assignRanks(finished, tiePolicy, (a, b) => a.finishTick === b.finishTick)

  const unplaced = draft
    .filter(t => t.finishTick === null)
    .sort((a, b) => {
      if (b.progress !== a.progress) return b.progress - a.progress
      if (b.score !== a.score) return b.score - a.score
      return compareStrings(a.teamId, b.teamId)
    })

  return [
    ...finished.map((entry, idx) => ({ ...entry, rank: ranks[idx] ?? null, tied: tied[idx] ?? false })),
    ...unplaced.map(entry => ({ ...entry, rank: null, tied: false })),
  ]
}

/**
 * Pure ranking derivation strictly from the recorded objective event log.
 * Never reads live mutable simulation state, guaranteeing that rendering cadence
 * or skipped frames cannot affect rankings.
 */
export function safeDeriveRankings(
  events: readonly ObjectiveEvent[],
  roster: readonly ParticipantRosterEntry[],
  options: RankingOptions,
): RankingDerivationResult {
  const validation = validateObjectiveEventLog(events)
  if (!validation.ok) {
    return { ok: false, issues: validation.issues }
  }

  const tiePolicy: TiePolicy = options.tiePolicy ?? 'competition'
  const scoreTieBreaker = options.scoreTieBreaker ?? 'tie'
  const progressTieBreaker = options.progressTieBreaker ?? 'tie'
  const preserveScore = options.preserveScoreOnRecovery ?? true
  const preserveProgress = options.preserveProgressOnRecovery ?? true
  const winOnZeroActive = options.winOnZeroActive ?? 'latestEliminated'
  const requiredSet = options.requiredObjectiveIds ? new Set(options.requiredObjectiveIds) : null
  const participantRequiredSet = options.requiredParticipantObjectiveIds !== undefined
    ? new Set(options.requiredParticipantObjectiveIds)
    : requiredSet
  const teamRequiredSet = options.requiredTeamObjectiveIds !== undefined
    ? new Set(options.requiredTeamObjectiveIds)
    : requiredSet

  const participants = new Map<AgentId, ParticipantAccumulator>()
  const memberToTeam = new Map<AgentId, string>()
  const teamAccs = new Map<string, TeamAccumulator>()

  if (options.teams) {
    for (const team of options.teams) {
      teamAccs.set(team.id, {
        teamId: team.id,
        memberIds: [...team.memberIds],
        finishTick: null,
        completedObjectiveIds: new Set<string>(),
      })
      for (const memberId of team.memberIds) {
        memberToTeam.set(memberId, team.id)
      }
    }
  }

  for (const entry of roster) {
    const teamId = entry.teamId ?? memberToTeam.get(entry.agentId) ?? null
    participants.set(entry.agentId, {
      agentId: entry.agentId,
      teamId,
      status: 'active',
      finishTick: null,
      eliminatedAtTick: null,
      recoveryCount: 0,
      progressByObjective: new Map<string, number>(),
      peakProgress: 0,
      lastProgressTick: null,
      score: 0,
      lastScoreTick: null,
      completedObjectiveIds: new Set<string>(),
      eventCount: 0,
    })
  }

  const runId = events[0]?.runId ?? options.runId ?? null
  let ended = false
  let endReason: EndReason | null = null
  let terminalTick: number | null = null

  for (const event of events) {
    if (event.type === 'ended') {
      ended = true
      endReason = event.reason
      terminalTick = event.tick
      continue
    }

    if (event.type === 'teamObjectiveCompleted') {
      const targetTeam = teamAccs.get(event.teamId) ?? {
        teamId: event.teamId,
        memberIds: [...event.memberIds],
        finishTick: null,
        completedObjectiveIds: new Set<string>(),
      }
      targetTeam.completedObjectiveIds.add(event.objectiveId)
      const teamDone =
        teamRequiredSet === null
          ? true
          : teamRequiredSet.size === 0
            ? false
            : [...teamRequiredSet].every(reqId => targetTeam.completedObjectiveIds.has(reqId))
      if (targetTeam.finishTick === null && teamDone) {
        targetTeam.finishTick = event.tick
      }
      teamAccs.set(event.teamId, targetTeam)
      continue
    }

    const eventTeamId = event.type === 'goalCrossed' ? null : event.teamId
    let acc = participants.get(event.agentId)
    if (!acc) {
      acc = {
        agentId: event.agentId,
        teamId: eventTeamId ?? memberToTeam.get(event.agentId) ?? null,
        status: 'active',
        finishTick: null,
        eliminatedAtTick: null,
        recoveryCount: 0,
        progressByObjective: new Map<string, number>(),
        peakProgress: 0,
        lastProgressTick: null,
        score: 0,
        lastScoreTick: null,
        completedObjectiveIds: new Set<string>(),
        eventCount: 0,
      }
      participants.set(event.agentId, acc)
    }
    acc.eventCount += 1
    if (eventTeamId !== null) acc.teamId = eventTeamId

    switch (event.type) {
      case 'objectiveProgress': {
        const clamped = Math.min(1, Math.max(0, event.progress))
        const prev = acc.progressByObjective.get(event.objectiveId) ?? 0
        if (clamped > prev) {
          acc.progressByObjective.set(event.objectiveId, clamped)
        }
        if (clamped > acc.peakProgress) {
          acc.peakProgress = clamped
          acc.lastProgressTick = event.tick
        }
        break
      }
      case 'goalCrossed':
      case 'objectiveCompleted': {
        if (acc.status === 'eliminated') break
        acc.completedObjectiveIds.add(event.objectiveId)
        const finished = event.type === 'goalCrossed' || (
          participantRequiredSet !== null &&
          participantRequiredSet.size > 0 &&
          [...participantRequiredSet].every(reqId => acc.completedObjectiveIds.has(reqId))
        )
        if (finished && acc.finishTick === null) {
          acc.status = 'finished'
          acc.finishTick = event.tick
          if (acc.peakProgress < 1) {
            acc.peakProgress = 1
            acc.lastProgressTick = event.tick
          }
        }
        break
      }
      case 'scoreAwarded': {
        acc.score += event.delta
        acc.lastScoreTick = event.tick
        break
      }
      case 'participantEliminated': {
        if (acc.status === 'active') {
          acc.status = 'eliminated'
          acc.eliminatedAtTick = event.tick
        }
        break
      }
      case 'participantRecovered': {
        if (acc.status === 'eliminated') {
          acc.status = 'active'
          acc.eliminatedAtTick = null
          acc.recoveryCount = Math.max(acc.recoveryCount + 1, event.recoveryCount)
          if (!event.progressPreserved || !preserveProgress) {
            acc.progressByObjective.clear()
            acc.peakProgress = 0
            acc.lastProgressTick = null
          }
          if (!event.scorePreserved || !preserveScore) {
            acc.score = 0
            acc.lastScoreTick = null
          }
        }
        break
      }
    }
  }

  // Finalize statuses for participants still active when the run ended.
  if (ended) {
    for (const acc of participants.values()) {
      if (acc.status === 'active') {
        if (options.mode === 'lastActive' && endReason === 'completed') {
          acc.status = 'finished'
          acc.finishTick = terminalTick
        } else {
          acc.status = 'dnf'
        }
      }
    }
  }

  const allAccs = [...participants.values()]
  const makeBaseEntry = (acc: ParticipantAccumulator) => ({
    agentId: acc.agentId,
    teamId: acc.teamId,
    status: acc.status,
    finishTick: acc.finishTick,
    eliminatedAtTick: acc.eliminatedAtTick,
    recoveryCount: acc.recoveryCount,
    progress: acc.peakProgress,
    lastProgressTick: acc.lastProgressTick,
    score: acc.score,
    lastScoreTick: acc.lastScoreTick,
    completedObjectiveIds: [...acc.completedObjectiveIds].sort(compareStrings),
    incompleteReason: resolveIncompleteReason(acc.status, ended, endReason),
    eventCount: acc.eventCount,
  })

  let rankings: RankingEntry[] = []

  if (options.mode === 'score') {
    const sorted = allAccs.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (scoreTieBreaker === 'earlierLastScoreTick') {
        const at = a.lastScoreTick ?? Number.POSITIVE_INFINITY
        const bt = b.lastScoreTick ?? Number.POSITIVE_INFINITY
        if (at !== bt) return at - bt
      } else if (scoreTieBreaker === 'higherProgress') {
        if (b.peakProgress !== a.peakProgress) return b.peakProgress - a.peakProgress
      }
      return compareStrings(a.agentId, b.agentId)
    })
    const { ranks, tied } = assignRanks(sorted, tiePolicy, (a, b) => {
      if (a.score !== b.score) return false
      if (scoreTieBreaker === 'earlierLastScoreTick') return a.lastScoreTick === b.lastScoreTick
      if (scoreTieBreaker === 'higherProgress') return a.peakProgress === b.peakProgress
      return true
    })
    rankings = sorted.map((acc, idx) => ({ ...makeBaseEntry(acc), rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
  } else if (options.mode === 'progress') {
    const sorted = allAccs.sort((a, b) => {
      if (b.peakProgress !== a.peakProgress) return b.peakProgress - a.peakProgress
      if (progressTieBreaker === 'earlierTick') {
        const at = a.lastProgressTick ?? Number.POSITIVE_INFINITY
        const bt = b.lastProgressTick ?? Number.POSITIVE_INFINITY
        if (at !== bt) return at - bt
      }
      return compareStrings(a.agentId, b.agentId)
    })
    const { ranks, tied } = assignRanks(sorted, tiePolicy, (a, b) => {
      if (a.peakProgress !== b.peakProgress) return false
      if (progressTieBreaker === 'earlierTick') return a.lastProgressTick === b.lastProgressTick
      return true
    })
    rankings = sorted.map((acc, idx) => ({ ...makeBaseEntry(acc), rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
  } else if (options.mode === 'lastActive') {
    const survivors = allAccs.filter(a => a.status === 'active' || a.status === 'finished')
    const eliminated = allAccs.filter(a => a.status === 'eliminated')
    const dnfOnly = allAccs.filter(a => a.status === 'dnf')

    if (survivors.length === 0 && dnfOnly.length === 0 && winOnZeroActive === 'draw') {
      // Zero-survivor draw: no winner is declared; all eliminated participants stay unplaced.
      const orderedElim = eliminated.sort((a, b) => {
        const at = a.eliminatedAtTick ?? -1
        const bt = b.eliminatedAtTick ?? -1
        if (bt !== at) return bt - at
        return compareStrings(a.agentId, b.agentId)
      })
      rankings = orderedElim.map(acc => ({ ...makeBaseEntry(acc), rank: null, tied: false }))
    } else {
      const ordered = [
        ...survivors.sort((a, b) => compareStrings(a.agentId, b.agentId)),
        ...dnfOnly.sort((a, b) => compareStrings(a.agentId, b.agentId)),
        ...eliminated.sort((a, b) => {
          const at = a.eliminatedAtTick ?? -1
          const bt = b.eliminatedAtTick ?? -1
          if (bt !== at) return bt - at
          return compareStrings(a.agentId, b.agentId)
        }),
      ]
      const isSameLastActiveKey = (a: ParticipantAccumulator, b: ParticipantAccumulator) => {
        const aSurv = a.status === 'active' || a.status === 'finished' || a.status === 'dnf'
        const bSurv = b.status === 'active' || b.status === 'finished' || b.status === 'dnf'
        if (aSurv && bSurv) return true
        if (aSurv !== bSurv) return false
        return a.eliminatedAtTick === b.eliminatedAtTick
      }
      const { ranks, tied } = assignRanks(ordered, tiePolicy, isSameLastActiveKey)
      rankings = ordered.map((acc, idx) => ({ ...makeBaseEntry(acc), rank: ranks[idx] ?? null, tied: tied[idx] ?? false }))
    }
  } else {
    // completionOrder and individual projection of teamObjective
    const finished = allAccs
      .filter(a => a.finishTick !== null)
      .sort((a, b) => {
        const at = a.finishTick ?? 0
        const bt = b.finishTick ?? 0
        if (at !== bt) return at - bt
        return compareStrings(a.agentId, b.agentId)
      })
    const { ranks, tied } = assignRanks(finished, tiePolicy, (a, b) => a.finishTick === b.finishTick)

    const unplaced = allAccs
      .filter(a => a.finishTick === null)
      .sort((a, b) => {
        if (b.peakProgress !== a.peakProgress) return b.peakProgress - a.peakProgress
        if (b.score !== a.score) return b.score - a.score
        return compareStrings(a.agentId, b.agentId)
      })

    rankings = [
      ...finished.map((acc, idx) => ({ ...makeBaseEntry(acc), rank: ranks[idx] ?? null, tied: tied[idx] ?? false })),
      ...unplaced.map(acc => ({ ...makeBaseEntry(acc), rank: null, tied: false })),
    ]
  }

  const hasRequiredTeamObjectives = teamRequiredSet !== null && teamRequiredSet.size > 0
  const teamRankings = deriveTeamRankings(
    teamAccs,
    participants,
    ended,
    endReason,
    options.mode,
    tiePolicy,
    scoreTieBreaker,
    progressTieBreaker,
    hasRequiredTeamObjectives,
  )

  let finishedCount = 0
  let activeCount = 0
  let eliminatedCount = 0
  let dnfCount = 0
  let tiedParticipants = 0

  for (const r of rankings) {
    if (r.status === 'finished') finishedCount += 1
    else if (r.status === 'active') activeCount += 1
    else if (r.status === 'eliminated') eliminatedCount += 1
    else dnfCount += 1
    if (r.tied) tiedParticipants += 1
  }

  return {
    ok: true,
    report: {
      runId,
      mode: options.mode,
      tiePolicy,
      ended,
      endReason,
      terminalTick,
      rankings,
      teamRankings,
      summary: {
        totalParticipants: rankings.length,
        finished: finishedCount,
        active: activeCount,
        eliminated: eliminatedCount,
        dnf: dnfCount,
        tiedParticipants,
        incompleteParticipants: rankings.length - finishedCount,
      },
    },
  }
}

export function deriveRankings(
  events: readonly ObjectiveEvent[],
  roster: readonly ParticipantRosterEntry[],
  options: RankingOptions,
): RankingReport {
  const result = safeDeriveRankings(events, roster, options)
  if (!result.ok) {
    const first = result.issues[0]
    throw new Error(`Invalid objective event log at ${first ? first.path.join('.') : '<root>'}: ${first?.message ?? 'unknown error'}`)
  }
  return result.report
}

/**
 * Project recorded objective events to validated @traitverse/schema Event records
 * (preserving goalCrossed and ended in order with strictly increasing sequences).
 */
export function toSchemaEvents(events: readonly ObjectiveEvent[]): readonly Event[] {
  const out: Event[] = []
  let sequence = 0
  for (const event of events) {
    if (event.type !== 'goalCrossed' && event.type !== 'ended') continue
    sequence += 1
    const candidate =
      event.type === 'goalCrossed'
        ? { runId: event.runId, tick: event.tick, sequence, type: 'goalCrossed' as const, agentId: event.agentId, objectiveId: event.objectiveId }
        : { runId: event.runId, tick: event.tick, sequence, type: 'ended' as const, reason: event.reason }
    const parsed = EventSchema.safeParse(candidate)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

/**
 * Unsigned 32-bit FNV-1a checksum over UTF-8 of canonically sorted compact JSON,
 * matching docs/content-schema.md interoperability format (8 lowercase hex digits).
 */
export function computeRankingDigest(report: RankingReport): string {
  return fnv1a32(canonicalJson(report))
}
