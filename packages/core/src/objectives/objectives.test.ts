import type { ActorState, InteractionWorldState, WorldObjectState } from '../interactions/types'

interface TestExpectation {
  toBe(expected: unknown): void
  toBeCloseTo(expected: number): void
  toBeGreaterThan(expected: number): void
  toBeNull(): void
  toEqual(expected: unknown): void
  toHaveLength(expected: number): void
}

interface VitestApi {
  readonly describe: (name: string, fn: () => void) => void
  readonly it: (name: string, fn: () => void) => void
  readonly expect: (actual: unknown) => TestExpectation
}

// Dynamic specifier keeps @types/node (pulled in by vitest's node typings) out of
// packages/core's headless TS program guarded by tests/smoke/core-environment.d.ts.
const vitestModule = 'vitest'
const { describe, expect, it } = (await import(/* @vite-ignore */ vitestModule)) as VitestApi
import {
  DEFAULT_END_CONDITIONS,
  DEFAULT_LONG_DURATION_POLICY,
  DEFAULT_RECOVERY_POLICY,
  compactObjectiveEventLog,
  computeRankingDigest,
  createObjectiveState,
  deriveRankings,
  evaluateObjectivesTick,
  toSchemaEvents,
  validateLongDurationPolicy,
  validateObjectiveEventLog,
  validateObjectiveRuleset,
} from './index'
import type { ObjectiveEvent, ObjectiveRuleset, ParticipantRosterEntry } from './index'

const RUN_ID = 'run:objectives-test' as const

const cpNorth: WorldObjectState = {
  id: 'object:cp_north',
  contentId: 'cp_north',
  kind: 'checkpoint',
  position: { x: 80, y: 2 },
  width: 4,
  height: 18,
  active: true,
  actionIds: [],
}

const cpMerge: WorldObjectState = {
  id: 'object:cp_merge',
  contentId: 'cp_merge',
  kind: 'checkpoint',
  position: { x: 96, y: 2 },
  width: 4,
  height: 68,
  active: true,
  actionIds: [],
}

const goalObj: WorldObjectState = {
  id: 'object:goal_finish',
  contentId: 'goal_finish',
  kind: 'goal',
  position: { x: 110, y: 2 },
  width: 8,
  height: 68,
  active: true,
  actionIds: [],
}

const restObj: WorldObjectState = {
  id: 'object:rest_south',
  contentId: 'rest_south',
  kind: 'rest',
  position: { x: 38, y: 58 },
  width: 6,
  height: 6,
  active: true,
  actionIds: [],
}

const worldObjects = [cpNorth, cpMerge, goalObj, restObj] as const

const roster: readonly ParticipantRosterEntry[] = [
  { agentId: 'agent:ada', teamId: 'cobalt' },
  { agentId: 'agent:sol', teamId: 'amber' },
  { agentId: 'agent:mira', teamId: 'cobalt' },
  { agentId: 'agent:koda', teamId: 'amber' },
]

function actor(
  agentId: ActorState['agentId'],
  x: number,
  y: number,
  teamId: string | null = null,
  energy = 1,
): ActorState {
  return {
    agentId,
    position: { x, y },
    radius: 0.5,
    stats: { energy, morale: 1, focus: 1, confidence: 1 },
    status: 'active',
    teamId,
    eliminatedAtTick: null,
    recoveryCount: 0,
  }
}

function world(tick: number, actors: readonly ActorState[]): InteractionWorldState {
  return { tick, actors, objects: worldObjects }
}

function makeRaceRuleset(overrides?: Partial<ObjectiveRuleset>): ObjectiveRuleset {
  return {
    id: 'course-race',
    name: 'Obstacle Course Race',
    primaryMode: 'completionOrder',
    objectives: [
      {
        id: 'progress',
        name: 'Course Progress',
        mode: 'progress',
        required: false,
        terminal: false,
        completeWhen: { op: 'atObject', objectId: 'goal_finish' },
        points: 20,
        repeatable: false,
        maxCompletionsPerParticipant: 1,
        cooldownTicks: 0,
        progressStages: [
          { id: 'cp_one', label: 'Lane Checkpoint', weight: 40, when: { op: 'atObject', objectId: 'cp_north' } },
          { id: 'cp_two', label: 'Merge Checkpoint', weight: 30, when: { op: 'atObject', objectId: 'cp_merge' } },
          { id: 'goal', label: 'Goal', weight: 30, when: { op: 'atObject', objectId: 'goal_finish' } },
        ],
        teamRule: null,
        eliminationWhen: null,
        lastActiveRule: null,
      },
      {
        id: 'finish',
        name: 'Cross Finish',
        mode: 'completionOrder',
        required: true,
        terminal: true,
        completeWhen: { op: 'atObject', objectId: 'goal_finish' },
        points: 100,
        repeatable: false,
        maxCompletionsPerParticipant: 1,
        cooldownTicks: 0,
        progressStages: [],
        teamRule: null,
        eliminationWhen: null,
        lastActiveRule: null,
      },
    ],
    teams: [
      { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira'] },
      { id: 'amber', name: 'Amber', memberIds: ['agent:sol', 'agent:koda'] },
    ],
    recoveryPolicy: DEFAULT_RECOVERY_POLICY,
    endConditions: { ...DEFAULT_END_CONDITIONS, tickLimit: 100 },
    ...overrides,
  }
}

describe('objective evaluation and event-derived rankings', () => {
  it('handles same-tick ties, progress tracking, incomplete DNF at tickLimit, and schema event projection', () => {
    const ruleset = makeRaceRuleset()
    expect(validateObjectiveRuleset(ruleset, new Set(worldObjects.map(o => o.contentId)), new Set(roster.map(r => r.agentId))).ok).toBe(true)

    let state = createObjectiveState(RUN_ID, ruleset, roster)
    const tick1 = evaluateObjectivesTick(
      state,
      world(10, [
        actor('agent:ada', 82, 10, 'cobalt'),
        actor('agent:sol', 98, 10, 'amber'),
        actor('agent:mira', 20, 10, 'cobalt'),
        actor('agent:koda', 20, 10, 'amber'),
      ]),
      ruleset,
    )
    state = tick1.state
    expect(tick1.report.ended).toBe(false)
    expect(tick1.report.rankings.find(r => r.agentId === 'agent:ada')?.progress).toBeCloseTo(0.4)

    // Ada and Sol cross the goal on the EXACT same tick (tick 50) -> tied rank 1!
    const tick2 = evaluateObjectivesTick(
      state,
      world(50, [
        actor('agent:ada', 114, 10, 'cobalt'),
        actor('agent:sol', 114, 20, 'amber'),
        actor('agent:mira', 82, 10, 'cobalt'),
        actor('agent:koda', 20, 10, 'amber'),
      ]),
      ruleset,
    )
    state = tick2.state
    expect(tick2.report.rankings.find(r => r.agentId === 'agent:ada')?.rank).toBe(1)
    expect(tick2.report.rankings.find(r => r.agentId === 'agent:sol')?.rank).toBe(1)
    expect(tick2.report.rankings.find(r => r.agentId === 'agent:ada')?.tied).toBe(true)
    expect(tick2.report.rankings.find(r => r.agentId === 'agent:sol')?.tied).toBe(true)

    // Tick limit reached at tick 100 -> Mira and Koda are DNF (unplaced, timeLimit).
    const tick3 = evaluateObjectivesTick(
      state,
      world(100, [
        actor('agent:ada', 114, 10, 'cobalt'),
        actor('agent:sol', 114, 20, 'amber'),
        actor('agent:mira', 98, 10, 'cobalt'),
        actor('agent:koda', 20, 10, 'amber'),
      ]),
      ruleset,
    )
    expect(tick3.report.ended).toBe(true)
    expect(tick3.report.endReason).toBe('tickLimit')
    expect(tick3.report.summary.finished).toBe(2)
    expect(tick3.report.summary.dnf).toBe(2)
    expect(tick3.report.rankings.find(r => r.agentId === 'agent:mira')?.rank).toBeNull()
    expect(tick3.report.rankings.find(r => r.agentId === 'agent:mira')?.incompleteReason).toBe('timeLimit')

    // Ended run stays frozen on subsequent steps.
    const tick4 = evaluateObjectivesTick(tick3.state, world(110, [actor('agent:mira', 114, 10, 'cobalt')]), ruleset)
    expect(tick4.emittedEvents).toHaveLength(0)
    expect(tick4.state.terminalTick).toBe(100)

    // Rankings derive purely from recorded events and produce stable FNV-1a digest.
    const replayed = deriveRankings(tick3.state.recordedEvents, roster, {
      mode: 'completionOrder',
      tiePolicy: 'competition',
      requiredObjectiveIds: ['finish'],
      teams: ruleset.teams,
    })
    expect(computeRankingDigest(replayed)).toBe(computeRankingDigest(tick3.report))

    // Schema projection keeps goalCrossed + ended with strictly increasing sequences.
    const projected = toSchemaEvents(tick3.state.recordedEvents)
    expect(projected.map(e => e.type)).toEqual(['goalCrossed', 'goalCrossed', 'ended'])
    expect(projected.map(e => e.sequence)).toEqual([1, 2, 3])
  })

  it('supports manual stop and unlimited runs (tickLimit: null)', () => {
    const unlimitedRuleset = makeRaceRuleset({
      endConditions: { ...DEFAULT_END_CONDITIONS, tickLimit: null, allowManualStop: true },
    })
    let state = createObjectiveState(RUN_ID, unlimitedRuleset, roster)
    const farFuture = evaluateObjectivesTick(
      state,
      world(50_000, [actor('agent:ada', 114, 10, 'cobalt'), actor('agent:sol', 20, 10, 'amber')]),
      unlimitedRuleset,
    )
    expect(farFuture.report.ended).toBe(false)
    state = farFuture.state

    const stopped = evaluateObjectivesTick(
      state,
      world(50_005, [actor('agent:ada', 114, 10, 'cobalt'), actor('agent:sol', 114, 10, 'amber')]),
      unlimitedRuleset,
      { manualStop: true, manualStopTiming: 'immediate' },
    )
    expect(stopped.report.ended).toBe(true)
    expect(stopped.report.endReason).toBe('stopped')
    expect(stopped.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('finished')
    expect(stopped.report.rankings.find(r => r.agentId === 'agent:sol')?.status).toBe('dnf')
    expect(stopped.report.rankings.find(r => r.agentId === 'agent:sol')?.incompleteReason).toBe('manualStop')
  })

  it('supports score, team objectives, elimination, optional recovery, and last active participant', () => {
    // Score mode with ties.
    const scoreEvents: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 5, sequence: 1, type: 'scoreAwarded', agentId: 'agent:ada', teamId: 'cobalt', objectiveId: 'puzzle', delta: 40, totalScore: 40, reason: 'puzzle' },
      { runId: RUN_ID, tick: 8, sequence: 2, type: 'scoreAwarded', agentId: 'agent:sol', teamId: 'amber', objectiveId: 'puzzle', delta: 40, totalScore: 40, reason: 'puzzle' },
      { runId: RUN_ID, tick: 10, sequence: 3, type: 'scoreAwarded', agentId: 'agent:mira', teamId: 'cobalt', objectiveId: 'cp', delta: 20, totalScore: 20, reason: 'cp' },
      { runId: RUN_ID, tick: 12, sequence: 4, type: 'ended', reason: 'tickLimit' },
    ]
    const scoreReport = deriveRankings(scoreEvents, roster, { mode: 'score', tiePolicy: 'competition', scoreTieBreaker: 'tie' })
    expect(scoreReport.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:ada', 1, true],
      ['agent:sol', 1, true],
      ['agent:mira', 3, false],
      ['agent:koda', 4, false],
    ])

    // Team objectives (allMembers).
    const teamRuleset = makeRaceRuleset({
      primaryMode: 'teamObjective',
      objectives: [
        {
          id: 'team_finish',
          name: 'All members finish',
          mode: 'teamObjective',
          required: true,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 50,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'allMembers', quorumCount: null, requireActiveOnly: false },
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'teamCompleted', tickLimit: 500 },
    })
    let teamState = createObjectiveState(RUN_ID, teamRuleset, roster)
    const teamTick = evaluateObjectivesTick(
      teamState,
      world(40, [
        actor('agent:ada', 114, 10, 'cobalt'),
        actor('agent:mira', 114, 20, 'cobalt'),
        actor('agent:sol', 114, 30, 'amber'),
        actor('agent:koda', 20, 40, 'amber'),
      ]),
      teamRuleset,
    )
    teamState = teamTick.state
    expect(teamState.ended).toBe(true)
    expect(teamTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.rank).toBe(1)
    expect(teamTick.report.teamRankings.find(t => t.teamId === 'amber')?.rank).toBeNull()

    // Last active participant with optional recovery window blocking early completion.
    const lastActiveRuleset: ObjectiveRuleset = {
      id: 'last-standing',
      name: 'Last Active',
      primaryMode: 'lastActive',
      objectives: [
        {
          id: 'survive',
          name: 'Survive',
          mode: 'lastActive',
          required: true,
          terminal: false,
          completeWhen: { op: 'always' },
          points: 100,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
          lastActiveRule: { minSurvivors: 1, winOnZeroActive: 'latestEliminated' },
        },
      ],
      teams: [],
      recoveryPolicy: {
        enabled: true,
        maxRecoveriesPerParticipant: 1,
        windowTicks: 20,
        cooldownTicks: 5,
        preserveProgress: true,
        preserveScore: true,
        blocksCompletion: true,
        recoverWhen: { op: 'atObject', objectId: 'rest_south' },
      },
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'lastActive', tickLimit: 500 },
    }
    const threeRoster = roster.slice(0, 3)
    let laState = createObjectiveState(RUN_ID, lastActiveRuleset, threeRoster)

    // Sol and Mira hit energy 0 at tick 10; recovery window keeps run alive!
    const elimStep = evaluateObjectivesTick(
      laState,
      world(10, [
        actor('agent:ada', 20, 20, null, 1),
        actor('agent:sol', 40, 60, null, 0),
        actor('agent:mira', 20, 20, null, 0),
      ]),
      lastActiveRuleset,
    )
    expect(elimStep.state.ended).toBe(false)
    expect(elimStep.report.rankings.every(row => row.score === 0)).toBe(true)
    laState = elimStep.state

    // Sol recovers at rest_south at tick 16 (within window 20 & cooldown 5), Mira stays eliminated.
    const recStep = evaluateObjectivesTick(
      laState,
      world(16, [
        actor('agent:ada', 20, 20, null, 1),
        actor('agent:sol', 40, 60, null, 0.5),
        actor('agent:mira', 20, 20, null, 0),
      ]),
      lastActiveRuleset,
    )
    expect(recStep.emittedEvents.some(e => e.type === 'participantRecovered' && e.agentId === 'agent:sol')).toBe(true)
    expect(recStep.state.ended).toBe(false)

    // After recovery window expires (tick 35), Mira cannot recover; Sol is eliminated again at tick 40 -> Ada wins!
    const finalStep = evaluateObjectivesTick(
      recStep.state,
      world(40, [
        actor('agent:ada', 20, 20, null, 1),
        actor('agent:sol', 20, 20, null, 0),
        actor('agent:mira', 20, 20, null, 0),
      ]),
      lastActiveRuleset,
    )
    expect(finalStep.state.ended).toBe(true)
    expect(finalStep.report.rankings.map(row => row.score)).toEqual([100, 0, 0])
    expect(finalStep.state.participants.get('agent:ada')?.score).toBe(100)
    expect(finalStep.report.rankings.map(r => [r.agentId, r.rank, r.status])).toEqual([
      ['agent:ada', 1, 'finished'],
      ['agent:sol', 2, 'eliminated'],
      ['agent:mira', 3, 'eliminated'],
    ])
  })

  it('rejects malformed event logs in validation', () => {
    const outOfOrder: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 10, sequence: 1, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' },
      { runId: RUN_ID, tick: 9, sequence: 2, type: 'ended', reason: 'completed' },
    ]
    expect(validateObjectiveEventLog(outOfOrder).ok).toBe(false)
  })

  it('handles simultaneous team ties, score ties with manual stop, and last-active draw/team rankings', () => {
    const teamRuleset = makeRaceRuleset({
      primaryMode: 'teamObjective',
      objectives: [
        {
          id: 'team_finish',
          name: 'All members finish',
          mode: 'teamObjective',
          required: true,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 50,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'allMembers', quorumCount: null, requireActiveOnly: false },
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'teamCompleted', tickLimit: 500 },
    })
    const tieState = createObjectiveState(RUN_ID, teamRuleset, roster)
    const teamTieTick = evaluateObjectivesTick(
      tieState,
      world(42, [
        actor('agent:ada', 114, 10, 'cobalt'),
        actor('agent:mira', 114, 20, 'cobalt'),
        actor('agent:sol', 114, 30, 'amber'),
        actor('agent:koda', 114, 40, 'amber'),
      ]),
      teamRuleset,
    )
    expect(teamTieTick.state.ended).toBe(true)
    expect(teamTieTick.report.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['amber', 1, true],
      ['cobalt', 1, true],
    ])

    // Score manual stop keeps ties and marks active participants DNF (manualStop).
    const scoreManual: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 5, sequence: 1, type: 'scoreAwarded', agentId: 'agent:ada', teamId: 'cobalt', objectiveId: 'cp', delta: 50, totalScore: 50, reason: 'bonus' },
      { runId: RUN_ID, tick: 9, sequence: 2, type: 'scoreAwarded', agentId: 'agent:sol', teamId: 'amber', objectiveId: 'cp', delta: 50, totalScore: 50, reason: 'bonus' },
      { runId: RUN_ID, tick: 15, sequence: 3, type: 'ended', reason: 'stopped' },
    ]
    const scoreStopped = deriveRankings(scoreManual, roster, { mode: 'score', tiePolicy: 'dense', scoreTieBreaker: 'tie', teams: teamRuleset.teams })
    expect(scoreStopped.endReason).toBe('stopped')
    expect(scoreStopped.rankings.filter(r => r.rank === 1 && r.tied)).toHaveLength(2)
    expect(scoreStopped.rankings.every(r => r.incompleteReason === 'manualStop')).toBe(true)
    expect(scoreStopped.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['amber', 1, true],
      ['cobalt', 1, true],
    ])

    // Last-active zero-survivor draw leaves all eliminated participants unplaced.
    const drawEvents: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 10, sequence: 1, type: 'participantEliminated', agentId: 'agent:ada', teamId: 'cobalt', reason: 'hazard', recoverable: false },
      { runId: RUN_ID, tick: 10, sequence: 2, type: 'participantEliminated', agentId: 'agent:sol', teamId: 'amber', reason: 'hazard', recoverable: false },
      { runId: RUN_ID, tick: 10, sequence: 3, type: 'ended', reason: 'completed' },
    ]
    const drawReport = deriveRankings(drawEvents, roster.slice(0, 2), {
      mode: 'lastActive',
      winOnZeroActive: 'draw',
      teams: [
        { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada'] },
        { id: 'amber', name: 'Amber', memberIds: ['agent:sol'] },
      ],
    })
    expect(drawReport.rankings.every(r => r.rank === null && !r.tied)).toBe(true)
    expect(drawReport.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['amber', 1, true],
      ['cobalt', 1, true],
    ])
  })

  it('compacts bounded long-duration event logs without changing rankings or reset epochs', () => {
    expect(validateLongDurationPolicy(DEFAULT_LONG_DURATION_POLICY).ok).toBe(true)
    expect(validateLongDurationPolicy({ ...DEFAULT_LONG_DURATION_POLICY, unlimited: true, tickLimit: 100 }).ok).toBe(false)

    const longEvents: ObjectiveEvent[] = []
    let seq = 1
    let adaScore = 0
    for (let i = 1; i <= 400; i += 1) {
      adaScore += 10
      longEvents.push({
        runId: RUN_ID,
        tick: i,
        sequence: seq++,
        type: 'scoreAwarded',
        agentId: 'agent:ada',
        teamId: 'cobalt',
        objectiveId: 'ration',
        delta: 10,
        totalScore: adaScore,
        reason: 'pickup',
      })
    }
    // Non-score-preserving recovery resets Ada's epoch cleanly.
    longEvents.push({
      runId: RUN_ID,
      tick: 410,
      sequence: seq++,
      type: 'participantRecovered',
      agentId: 'agent:ada',
      teamId: 'cobalt',
      reason: 'reset',
      recoveryCount: 1,
      progressPreserved: true,
      scorePreserved: false,
    })
    longEvents.push({
      runId: RUN_ID,
      tick: 420,
      sequence: seq++,
      type: 'scoreAwarded',
      agentId: 'agent:ada',
      teamId: 'cobalt',
      objectiveId: 'ration',
      delta: 25,
      totalScore: 25,
      reason: 'pickup',
    })
    longEvents.push({ runId: RUN_ID, tick: 430, sequence: seq++, type: 'ended', reason: 'tickLimit' })

    const before = deriveRankings(longEvents, roster.slice(0, 2), { mode: 'score', preserveScoreOnRecovery: false })
    const compacted = compactObjectiveEventLog(longEvents, 256)
    expect(compacted.droppedCount).toBeGreaterThan(300)
    expect(validateObjectiveEventLog(compacted.events).ok).toBe(true)
    const after = deriveRankings(compacted.events, roster.slice(0, 2), { mode: 'score', preserveScoreOnRecovery: false })
    expect(after.rankings.map(r => [r.agentId, r.score, r.rank, r.lastScoreTick])).toEqual(
      before.rankings.map(r => [r.agentId, r.score, r.rank, r.lastScoreTick]),
    )
  })

  it('keeps optional team objectives open, syncs required non-terminal finishes, and keeps team tie/member counts exact', () => {
    // Optional teamObjective when ruleset has zero required/terminal team objectives stays active.
    const optionalTeamRuleset = makeRaceRuleset({
      primaryMode: 'score',
      objectives: [
        {
          id: 'opt_team',
          name: 'Optional Team Gate',
          mode: 'teamObjective',
          required: false,
          terminal: false,
          completeWhen: { op: 'atObject', objectId: 'cp_north' },
          points: 25,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'anyMember', quorumCount: null, requireActiveOnly: false },
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'never', tickLimit: null },
    })
    const optState = createObjectiveState(RUN_ID, optionalTeamRuleset, roster)
    const optTick = evaluateObjectivesTick(
      optState,
      world(12, [
        actor('agent:ada', 82, 10, 'cobalt'),
        actor('agent:mira', 20, 10, 'cobalt'),
        actor('agent:sol', 20, 10, 'amber'),
        actor('agent:koda', 20, 10, 'amber'),
      ]),
      optionalTeamRuleset,
    )
    expect(optTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.status).toBe('active')
    expect(optTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.finishTick).toBeNull()
    expect(optTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.progress).toBe(0)

    // Non-terminal required objective in score mode marks participant finished in both state and report.
    const scoreReqRuleset = makeRaceRuleset({
      primaryMode: 'score',
      teams: [],
      objectives: [
        {
          id: 'req_score',
          name: 'Required Milestone',
          mode: 'score',
          required: true,
          terminal: false,
          completeWhen: { op: 'atObject', objectId: 'cp_north' },
          points: 50,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'firstFinished', tickLimit: 100 },
    })
    const reqState = createObjectiveState(RUN_ID, scoreReqRuleset, roster.slice(0, 2))
    const reqTick = evaluateObjectivesTick(
      reqState,
      world(15, [actor('agent:ada', 82, 10, null), actor('agent:sol', 20, 10, null)]),
      scoreReqRuleset,
    )
    expect(reqTick.state.participants.get('agent:ada')?.status).toBe('finished')
    expect(reqTick.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('finished')
    expect(reqTick.report.rankings.find(r => r.agentId === 'agent:sol')?.status).toBe('dnf')

    // Mixed required teamObjective + required individual objective marks completing teams finished.
    const mixedRuleset = makeRaceRuleset({
      primaryMode: 'teamObjective',
      objectives: [
        {
          id: 'team_req',
          name: 'Team Goal',
          mode: 'teamObjective',
          required: true,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 40,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'anyMember', quorumCount: null, requireActiveOnly: false },
          eliminationWhen: null,
          lastActiveRule: null,
        },
        {
          id: 'ind_req',
          name: 'Individual Checkpoint',
          mode: 'completionOrder',
          required: true,
          terminal: false,
          completeWhen: { op: 'atObject', objectId: 'cp_north' },
          points: 10,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'teamCompleted', tickLimit: 100 },
    })
    const mixedState = createObjectiveState(RUN_ID, mixedRuleset, roster)
    const mixedTick = evaluateObjectivesTick(
      mixedState,
      world(20, [
        actor('agent:ada', 114, 10, 'cobalt'),
        actor('agent:mira', 20, 10, 'cobalt'),
        actor('agent:sol', 20, 10, 'amber'),
        actor('agent:koda', 20, 10, 'amber'),
      ]),
      mixedRuleset,
    )
    expect(mixedTick.report.ended).toBe(true)
    expect(mixedTick.state.participants.get('agent:ada')?.status).toBe('dnf')
    expect(mixedTick.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('dnf')
    expect(mixedTick.emittedEvents.some(e => e.type === 'goalCrossed')).toBe(false)
    expect(mixedTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.status).toBe('finished')
    expect(mixedTick.report.teamRankings.find(t => t.teamId === 'cobalt')?.rank).toBe(1)
    expect(mixedTick.report.teamRankings.find(t => t.teamId === 'amber')?.status).toBe('dnf')
    expect(mixedTick.report.teamRankings.find(t => t.teamId === 'amber')?.rank).toBeNull()

    // Terminal-only non-team objective (required: false, terminal: true) finishes participant in both state and report.
    const terminalOnlyRuleset = makeRaceRuleset({
      primaryMode: 'score',
      teams: [],
      objectives: [
        {
          id: 'term_score',
          name: 'Terminal Score Goal',
          mode: 'score',
          required: false,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 75,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'firstFinished', tickLimit: 100 },
    })
    const termTick = evaluateObjectivesTick(
      createObjectiveState(RUN_ID, terminalOnlyRuleset, roster.slice(0, 2)),
      world(18, [actor('agent:ada', 114, 10, null), actor('agent:sol', 20, 10, null)]),
      terminalOnlyRuleset,
    )
    expect(termTick.report.ended).toBe(true)
    expect(termTick.state.participants.get('agent:ada')?.status).toBe('finished')
    expect(termTick.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('finished')
    expect(termTick.report.rankings.find(r => r.agentId === 'agent:ada')?.finishTick).toBe(18)
    expect(termTick.report.rankings.find(r => r.agentId === 'agent:sol')?.status).toBe('dnf')

    // Reverse-order completion (terminal goal before required checkpoint) emits goalCrossed only once both complete.
    const reverseReqRuleset = makeRaceRuleset({
      primaryMode: 'completionOrder',
      teams: [],
      objectives: [
        {
          id: 'cp_req',
          name: 'Required Checkpoint',
          mode: 'completionOrder',
          required: true,
          terminal: false,
          completeWhen: { op: 'atObject', objectId: 'cp_north' },
          points: 20,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        },
        {
          id: 'finish',
          name: 'Finish Goal',
          mode: 'completionOrder',
          required: true,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 80,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'firstFinished', tickLimit: 100 },
    })
    const rev1 = evaluateObjectivesTick(
      createObjectiveState(RUN_ID, reverseReqRuleset, roster.slice(0, 2)),
      world(12, [actor('agent:ada', 114, 10, null), actor('agent:sol', 20, 10, null)]),
      reverseReqRuleset,
    )
    expect(rev1.report.ended).toBe(false)
    expect(rev1.state.participants.get('agent:ada')?.status).toBe('active')
    expect(rev1.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('active')
    expect(rev1.emittedEvents.some(e => e.type === 'goalCrossed')).toBe(false)

    const rev2 = evaluateObjectivesTick(
      rev1.state,
      world(24, [actor('agent:ada', 82, 10, null), actor('agent:sol', 20, 10, null)]),
      reverseReqRuleset,
    )
    expect(rev2.report.ended).toBe(true)
    expect(rev2.state.participants.get('agent:ada')?.status).toBe('finished')
    expect(rev2.state.participants.get('agent:ada')?.finishTick).toBe(24)
    expect(rev2.report.rankings.find(r => r.agentId === 'agent:ada')?.status).toBe('finished')
    expect(rev2.report.rankings.find(r => r.agentId === 'agent:ada')?.finishTick).toBe(24)
    expect(
      rev2.emittedEvents
        .filter(e => e.type === 'goalCrossed')
        .map(e => (e.type === 'goalCrossed' ? [e.agentId, e.objectiveId, e.tick] : null)),
    ).toEqual([['agent:ada', 'finish', 24]])

    // Duplicate elimination keeps earliest tick and non-finite / out-of-range payloads fail validation.
    const dupElim = deriveRankings([
      { runId: RUN_ID, tick: 5, sequence: 1, type: 'participantEliminated', agentId: 'agent:ada', teamId: 'cobalt', reason: 'first', recoverable: false },
      { runId: RUN_ID, tick: 15, sequence: 2, type: 'participantEliminated', agentId: 'agent:ada', teamId: 'cobalt', reason: 'second', recoverable: false },
      { runId: RUN_ID, tick: 20, sequence: 3, type: 'ended', reason: 'tickLimit' },
    ], roster.slice(0, 2), { mode: 'lastActive' })
    expect(dupElim.rankings.find(r => r.agentId === 'agent:ada')?.eliminatedAtTick).toBe(5)
    expect(validateObjectiveEventLog([
      { runId: RUN_ID, tick: 1, sequence: 1, type: 'scoreAwarded', agentId: 'agent:ada', teamId: null, objectiveId: 'x', delta: Number.NaN, totalScore: 0, reason: 'bad' },
    ]).ok).toBe(false)
    expect(validateObjectiveEventLog([
      { runId: RUN_ID, tick: 1, sequence: 1, type: 'objectiveProgress', agentId: 'agent:ada', teamId: null, objectiveId: 'x', stageId: null, progress: 1.5, delta: 1.5 },
    ]).ok).toBe(false)
    expect(validateObjectiveEventLog([
      { runId: RUN_ID, tick: 1, sequence: 1, type: 'teamObjectiveCompleted', teamId: 'cobalt', objectiveId: 't', memberIds: ['agent:ada'], points: -5, aggregation: 'anyMember' },
    ]).ok).toBe(false)
    expect(validateObjectiveEventLog([
      { runId: RUN_ID, tick: 1, sequence: 1, type: 'participantRecovered', agentId: 'agent:ada', teamId: 'cobalt', reason: 'r', recoveryCount: -1, progressPreserved: true, scorePreserved: true },
    ]).ok).toBe(false)

    // Ended team lastActive does not count DNF members as active or double-count finished members.
    const sixRoster: readonly ParticipantRosterEntry[] = [
      { agentId: 'agent:ada', teamId: 'cobalt' },
      { agentId: 'agent:mira', teamId: 'cobalt' },
      { agentId: 'agent:lin', teamId: 'cobalt' },
      { agentId: 'agent:sol', teamId: 'amber' },
      { agentId: 'agent:koda', teamId: 'amber' },
      { agentId: 'agent:vex', teamId: 'amber' },
    ]
    const teamLa = deriveRankings([
      { runId: RUN_ID, tick: 5, sequence: 1, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' },
      { runId: RUN_ID, tick: 6, sequence: 2, type: 'participantEliminated', agentId: 'agent:lin', teamId: 'cobalt', reason: 'out', recoverable: false },
      { runId: RUN_ID, tick: 10, sequence: 3, type: 'ended', reason: 'tickLimit' },
    ], sixRoster, {
      mode: 'lastActive',
      teams: [
        { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira', 'agent:lin'] },
        { id: 'amber', name: 'Amber', memberIds: ['agent:sol', 'agent:koda', 'agent:vex'] },
      ],
    })
    expect(teamLa.teamRankings.map(t => [t.teamId, t.rank, t.activeMembers, t.finishedMembers, t.eliminatedMembers])).toEqual([
      ['amber', 1, 0, 0, 0],
      ['cobalt', 2, 0, 1, 1],
    ])
  })
})
