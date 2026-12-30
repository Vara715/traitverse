import { describe, expect, it } from 'vitest'
import { createRunRecord } from '../../../packages/analytics/src/record'
import {
  COOP_GATE_CONFIGURATION,
  COOP_GATE_RULESET,
  CUSTOM_SANDBOX_CONFIGURATION,
  CUSTOM_SANDBOX_RULESET,
  LONG_TERM_PROGRESSION_CONFIGURATION,
  LONG_TERM_PROGRESSION_RULESET,
  MAZE_PUZZLE_CONFIGURATION,
  MAZE_PUZZLE_RULESET,
  OBSTACLE_COURSE_CONFIGURATION,
  RESOURCE_COMPETITION_CONFIGURATION,
  RESOURCE_COMPETITION_RULESET,
  RESOURCE_SURVIVAL_CONFIGURATION,
  RESOURCE_SURVIVAL_RULESET,
  SCENARIO_EXTENSIONS_BY_ID,
} from '../../../packages/content/src/catalog/index'
import {
  DEFAULT_END_CONDITIONS,
  DEFAULT_RECOVERY_POLICY,
  compactObjectiveEventLog,
  computeRankingDigest,
  createObjectiveState,
  deriveRankings,
  evaluateObjectivesTick,
  validateObjectiveEventLog,
} from '../../../packages/core/src/objectives/index'
import type { ObjectiveEvent, ObjectiveRuleset, ParticipantRosterEntry, RankingReport } from '../../../packages/core/src/objectives/index'
import type { ActorState, WorldObjectState } from '../../../packages/core/src/interactions/types'
import { committedReplay, rebuild } from '../../../packages/core/src/simulation/replay'
import { Run } from '../../../packages/core/src/simulation/run'
import { buildMessageWorldView } from '../../../packages/core/src/simulation/subsystems'
import { parseConfiguration } from '../../../packages/schema/src/index'
import { historyHash } from '../../integration/first-course/history'
import { buildModeStandingsModel, isReportCompatibleWithConfig } from '../../../apps/web/src/app/ModeStandings'
import { deriveRunSummary } from '../../../apps/web/src/arena/deriveViewModel'
import { podium } from '../../../apps/web/src/results/story'
import { createHeadlessSimulationClient } from '../../../apps/web/src/simulation-client/headless'

const RUN_ID = 'run:v3-scoring' as const

const roster4: readonly ParticipantRosterEntry[] = [
  { agentId: 'agent:ada', teamId: 'cobalt' },
  { agentId: 'agent:mira', teamId: 'cobalt' },
  { agentId: 'agent:sol', teamId: 'amber' },
  { agentId: 'agent:koda', teamId: 'amber' },
]

const goalObj: WorldObjectState = {
  id: 'object:goal_finish',
  contentId: 'goal_finish',
  kind: 'goal',
  position: { x: 100, y: 0 },
  width: 10,
  height: 40,
  active: true,
  actionIds: [],
}

const cpObj: WorldObjectState = {
  id: 'object:cp_mid',
  contentId: 'cp_mid',
  kind: 'checkpoint',
  position: { x: 50, y: 0 },
  width: 6,
  height: 40,
  active: true,
  actionIds: [],
}

function makeActor(
  agentId: ActorState['agentId'],
  x: number,
  teamId: string | null,
  energy = 1,
): ActorState {
  return {
    agentId,
    position: { x, y: 10 },
    radius: 0.5,
    stats: { energy, morale: 1, focus: 1, confidence: 1 },
    status: 'active',
    teamId,
    eliminatedAtTick: null,
    recoveryCount: 0,
  }
}

describe('V3 scoring, elimination, team and replay regression coverage', () => {
  it('finishes a legacy course without a finish ID at the first satisfied objective', () => {
    const base = OBSTACLE_COURSE_CONFIGURATION
    const config = parseConfiguration({ ...base, scenario: { ...base.scenario, objectives: [
      { id: 'closed', name: 'Closed', completeWhen: { op: 'not', child: { op: 'always' } } },
      { id: 'open', name: 'Open', completeWhen: { op: 'always' } },
    ] } })
    const run = new Run(config, RUN_ID)
    run.step()
    const crossings = run.drain().filter(event => event.type === 'goalCrossed')
    expect(crossings.map(event => event.objectiveId)).toEqual(config.characters.map(() => 'open'))
    expect(run.snapshot().agents.every(agent => agent.result.status === 'finished')).toBe(true)
    expect(rebuild(committedReplay(run)).snapshot()).toEqual(run.snapshot())
  })

  it('scores all same-tick completions before finishing, regardless of objective order', () => {
    const base = RESOURCE_COMPETITION_RULESET
    const finish = { ...base.objectives.find(obj => obj.id === 'finish')!, completeWhen: { op: 'always' } }
    const bonus = { ...base.objectives.find(obj => obj.id === 'claim_core')!, completeWhen: { op: 'always' } }
    for (const objectives of [[finish, bonus], [bonus, finish]]) {
      const config = parseConfiguration({ ...RESOURCE_COMPETITION_CONFIGURATION,
        runtime: { version: 1, ruleset: { ...base, objectives } } })
      const run = new Run(config, RUN_ID)
      run.step()
      const report = run.telemetry().rankings!
      expect(report.rankings.map(row => [row.score, row.rank, row.tied, row.finishTick])).toEqual(
        config.characters.map(() => [100, 1, true, 1]),
      )
      expect(report.teamRankings.map(team => [team.score, team.rank, team.tied])).toEqual([[300, 1, true], [300, 1, true]])
      expect(run.drain().filter(event => event.type === 'goalCrossed')).toHaveLength(config.characters.length)
      expect(rebuild(committedReplay(run)).telemetry().rankings).toEqual(report)
    }
  })

  it('awards last_active only to the survivor and retains elimination ties through replay and standings', () => {
    const { scenario } = RESOURCE_SURVIVAL_CONFIGURATION
    const survival = RESOURCE_SURVIVAL_RULESET.objectives.find(obj => obj.id === 'last_active')!
    const config = parseConfiguration({
      ...RESOURCE_SURVIVAL_CONFIGURATION,
      scenario: { ...scenario, starts: scenario.starts.map(start => start.templateId === 'ada'
        ? { ...start, position: { x: 47, y: 10 } } : start) },
      runtime: { version: 1, ruleset: {
        ...RESOURCE_SURVIVAL_RULESET,
        teams: COOP_GATE_RULESET.teams,
        objectives: [{ ...survival, eliminationWhen: { op: 'not', child: { op: 'atObject', objectId: 'cp_forage' } } }],
        recoveryPolicy: DEFAULT_RECOVERY_POLICY,
      } },
    })
    const run = new Run(config, RUN_ID)
    run.step()
    const report = run.telemetry().rankings!
    expect(report.summary).toMatchObject({ finished: 1, eliminated: 5, dnf: 0, tiedParticipants: 5 })
    expect(report.rankings[0]).toMatchObject({ agentId: 'agent:ada', status: 'finished', rank: 1, finishTick: 1,
      score: 100, lastScoreTick: 1, completedObjectiveIds: ['last_active'] })
    for (const row of report.rankings.slice(1)) {
      expect(row).toMatchObject({ status: 'eliminated', rank: 2, tied: true, eliminatedAtTick: 1, score: 0 })
    }
    expect(report.teamRankings.map(team => [team.teamId, team.status, team.finishTick, team.score])).toEqual([
      ['cobalt', 'finished', 1, 100], ['amber', 'eliminated', null, 0],
    ])
    const snapshot = run.snapshot()
    for (const agent of snapshot.agents) {
      expect(agent.result).toEqual(agent.id === 'agent:ada' ? { status: 'finished', finishTick: 1 } : { status: 'dnf' })
    }
    const rebuilt = rebuild(committedReplay(run))
    expect(rebuilt.snapshot()).toEqual(snapshot)
    expect(rebuilt.telemetry().rankings).toEqual(report)
    expect(isReportCompatibleWithConfig(report, config)).toBe(true)
    const standings = buildModeStandingsModel(rebuilt.telemetry().rankings!, config)
    expect(standings.teams[0]).toMatchObject({ label: 'Cobalt Squad', status: 'finished', score: 100, rankText: '1' })
    expect(standings.agents[1]).toMatchObject({ status: 'eliminated', rankText: '=2', detail: 'out t=1 · eliminated' })
  })

  it('retains tied finishers and unplaced teammates when stopped between crossings', () => {
    const { scenario } = COOP_GATE_CONFIGURATION
    const config = parseConfiguration({ ...COOP_GATE_CONFIGURATION,
      scenario: { ...scenario, starts: scenario.starts.map((start, index) => index < 2
        ? { ...start, position: { x: 88, y: 10 + index * 10 } } : start) },
      runtime: { version: 1, ruleset: COOP_GATE_RULESET },
    })
    const run = new Run(config, RUN_ID)
    expect(run.telemetry().rankings?.runId).toBe(RUN_ID)
    run.step()
    const live = run.telemetry().rankings!
    expect(live.summary).toMatchObject({ finished: 2, active: 4, tiedParticipants: 2 })
    const crossings = run.drain().filter(event => event.type === 'goalCrossed')
    expect(crossings).toHaveLength(2)
    run.dispatch({ runId: RUN_ID, sequence: 1, tick: 2, command: { type: 'stop' } })
    run.step()
    const report = run.telemetry().rankings!
    expect(report).toMatchObject({ ended: true, terminalTick: 2, endReason: 'stopped' })
    expect(report.rankings.slice(0, 2)).toEqual(live.rankings.slice(0, 2))
    for (const row of [...report.rankings.slice(2), ...report.teamRankings]) {
      expect(row).toMatchObject({ rank: null, tied: false, finishTick: null, status: 'dnf', incompleteReason: 'manualStop' })
    }
    const replay = rebuild(committedReplay(run))
    expect(replay.snapshot()).toEqual(run.snapshot())
    expect(replay.telemetry().rankings).toEqual(report)
    const results = createRunRecord({
      config, runId: RUN_ID, seed: config.seed, rotation: 0, finalSnapshot: replay.snapshot(),
      events: [...crossings, ...run.drain().filter(event => event.type === 'ended')],
    })
    expect(results).toMatchObject({ status: 'incomplete', endReason: 'stopped', finishedCount: 2, dnfCount: 4,
      tieGroups: [{ rank: 1, finishTick: 1, agentIds: report.rankings.slice(0, 2).map(row => row.agentId) }] })
    for (const row of report.rankings) expect(results.rankByAgent[row.agentId]).toBe(row.rank)
    const model = buildModeStandingsModel(report, config)
    expect(model.agents.map(row => row.rankText)).toEqual(['=1', '=1', '–', '–', '–', '–'])
    expect(model.teams.map(row => row.detail)).toEqual(['manualStop', 'manualStop'])
  })

  it('keeps members eligible for a required all-members checkpoint after reaching the goal first', async () => {
    const base = COOP_GATE_RULESET
    const goal = base.objectives.find(objective => objective.id === 'finish')!
    const config = parseConfiguration({ ...COOP_GATE_CONFIGURATION, runtime: {
      version: 1, ruleset: { ...base, endConditions: { ...base.endConditions, completionCondition: 'allTeamsCompleted' },
        objectives: [
          { ...goal, completeWhen: { op: 'always' } },
          { ...goal, id: 'focus', terminal: false, points: 10,
            completeWhen: { op: 'compareStat', stat: 'focus', cmp: 'eq', value: 1 } },
        ],
      },
      extensions: { ...SCENARIO_EXTENSIONS_BY_ID['coop-gate'], zoneRules: [{
        id: 'training', name: 'Training', reason: 'practice', kind: 'effect', priority: 1,
        when: { op: 'always' }, effects: [{ op: 'changeStat', stat: 'focus', delta: 0.25 }],
        targetObjectId: null, recoveryWindowTicks: null, recoveryCooldownTicks: 0, maxRecoveries: 0,
      }] },
    } })
    const run = new Run(config, RUN_ID)
    run.step()
    expect(run.telemetry().rankings?.summary.active).toBe(config.characters.length)
    expect(run.drain().some(event => event.type === 'goalCrossed')).toBe(false)
    expect(run.snapshot().agents.every(agent => agent.result.status === 'active')).toBe(true)
    run.step()
    const report = run.telemetry().rankings!
    expect(report).toMatchObject({ ended: true, endReason: 'completed', terminalTick: 2 })
    expect(report.teamRankings.map(team => [team.rank, team.tied, team.finishTick, team.score])).toEqual([
      [1, true, 2, 660], [1, true, 2, 660],
    ])
    for (const row of report.rankings) expect(row).toMatchObject({ status: 'finished', finishTick: 2, score: 220 })
    expect(run.drain().filter(event => event.type === 'goalCrossed').map(event => [event.objectiveId, event.tick]))
      .toEqual(config.characters.map(() => ['finish', 2]))
    const client = createHeadlessSimulationClient()
    try {
      await client.restore(committedReplay(run))
      const telemetry = client.runtime.getTelemetry()
      expect(client.getState().snapshot).toEqual(run.snapshot())
      expect(telemetry?.rankings).toEqual(report)
      const summary = deriveRunSummary(client.getState(), config)
      expect(summary).toMatchObject({ finishedCount: 6, tiedCount: 6, dnfCount: 0 })
      const results = podium(summary, telemetry, config)
      const model = buildModeStandingsModel(report, config)
      expect(model.teams.map(team => team.rankText)).toEqual(['=1', '=1'])
      expect(results.map(row => [row.name, row.rank, row.tied])).toEqual(model.teams.map(team => [team.label, 1, true]))
    } finally {
      client.dispose()
    }
  })

  it('replays recovery followed by a lower-priority elimination in the same tick', () => {
    const base = RESOURCE_SURVIVAL_RULESET
    const zone = {
      when: { op: 'always' }, effects: [], targetObjectId: null, recoveryWindowTicks: null,
      recoveryCooldownTicks: 1, maxRecoveries: 1,
    }
    const config = parseConfiguration({ ...RESOURCE_SURVIVAL_CONFIGURATION, runtime: {
      version: 1, ruleset: { ...base, recoveryPolicy: {
        ...base.recoveryPolicy, maxRecoveriesPerParticipant: 1, cooldownTicks: 1, recoverWhen: null,
      } },
      extensions: { ...SCENARIO_EXTENSIONS_BY_ID['resource-survival'], zoneRules: [
        { ...zone, id: 'hazard', name: 'Hazard', reason: 'hazard', kind: 'eliminate', priority: 1 },
        { ...zone, id: 'rescue', name: 'Rescue', reason: 'rescue', kind: 'recover', priority: 2 },
      ] },
    } })
    const run = new Run(config, RUN_ID)
    run.step()
    expect(run.telemetry().rankings?.summary.eliminated).toBe(config.characters.length)
    expect(run.ended).toBe(false)
    run.step()
    const report = run.telemetry().rankings!
    expect(report).toMatchObject({ ended: true, terminalTick: 2, endReason: 'completed' })
    for (const row of report.rankings) {
      expect(row).toMatchObject({ status: 'eliminated', eliminatedAtTick: 2, recoveryCount: 1,
        score: 0, rank: null, tied: false, finishTick: null })
    }
    expect(run.snapshot().agents.every(agent => agent.result.status === 'dnf')).toBe(true)
    const replay = rebuild(committedReplay(run))
    expect(replay.snapshot()).toEqual(run.snapshot())
    expect(replay.telemetry().rankings).toEqual(report)
    expect(buildModeStandingsModel(report, config).agents.every(row => row.rankText === '–')).toBe(true)
  })

  it('keeps recovery boundaries for score and progress overrides after compaction', () => {
    const member = { ...roster4[0]!, runId: RUN_ID }
    const points = { ...member, type: 'scoreAwarded', objectiveId: 'pickup', reason: 'pickup' } as const
    const stage = { ...member, type: 'objectiveProgress', objectiveId: 'route', stageId: null } as const
    const events: ObjectiveEvent[] = Array.from({ length: 260 }, (_, index) => ({
      ...points, tick: index + 1, sequence: index + 1, delta: 1, totalScore: index + 1,
    }))
    events.push(
      { ...stage, tick: 261, sequence: 261, progress: 0.8, delta: 0.8 },
      { ...member, tick: 262, sequence: 262, type: 'participantEliminated', reason: 'out', recoverable: true },
      { ...member, tick: 263, sequence: 263, type: 'participantRecovered', reason: 'rest',
        recoveryCount: 1, scorePreserved: true, progressPreserved: true },
      { ...points, tick: 264, sequence: 264, delta: 5, totalScore: 265 },
      { ...stage, tick: 265, sequence: 265, progress: 0.3, delta: 0.3 },
    )
    const compacted = compactObjectiveEventLog(events, 256)
    expect(compacted.droppedCount).toBeGreaterThan(0)
    for (const log of [events, compacted.events]) {
      for (const preserve of [true, false]) {
        const row = deriveRankings(log, [member], { mode: 'score',
          preserveProgressOnRecovery: preserve, preserveScoreOnRecovery: preserve }).rankings[0]
        expect(row).toMatchObject({ recoveryCount: 1, score: preserve ? 265 : 5, lastScoreTick: 264,
          progress: preserve ? 0.8 : 0.3, lastProgressTick: preserve ? 261 : 265 })
      }
    }
  })

  it('orders fully eliminated teams by last loss, not original team size', () => {
    const events: ObjectiveEvent[] = roster4.slice(0, 3).map((member, index) => ({
      ...member, type: 'participantEliminated', reason: 'out', recoverable: false,
      runId: RUN_ID, tick: index === 0 ? 2 : 5, sequence: index + 1,
    }))
    const report = deriveRankings([...events, { type: 'ended', reason: 'completed', runId: RUN_ID, tick: 5, sequence: 4 }],
      roster4.slice(0, 3), { mode: 'lastActive', winOnZeroActive: 'latestEliminated', teams: [
        { id: 'amber', name: 'Amber', memberIds: ['agent:sol'] },
        { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira'] },
      ] })
    expect(report.rankings.map(row => [row.agentId, row.rank])).toEqual([['agent:mira', 1], ['agent:sol', 1], ['agent:ada', 3]])
    expect(report.teamRankings.map(team => [team.teamId, team.rank, team.tied])).toEqual([['amber', 1, true], ['cobalt', 1, true]])
  })

  it('keeps the first tick at peak progress even if a later goal ends the race', () => {
    const report = deriveRankings([
      { ...roster4[0]!, runId: RUN_ID, tick: 2, sequence: 1, type: 'objectiveProgress', objectiveId: 'p', stageId: null, progress: 1, delta: 1 },
      { runId: RUN_ID, tick: 4, sequence: 2, type: 'goalCrossed', agentId: 'agent:mira', objectiveId: 'finish' },
      { runId: RUN_ID, tick: 6, sequence: 3, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' },
    ], roster4.slice(0, 2), { mode: 'progress', progressTieBreaker: 'earlierTick' })
    expect(report.rankings.map(row => [row.agentId, row.lastProgressTick, row.finishTick, row.rank])).toEqual([
      ['agent:ada', 2, 6, 1], ['agent:mira', 4, 4, 2],
    ])
  })

  it('uses team completion time when aggregation itself raises progress to 100%', () => {
    const teams = [
      { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira'] },
      { id: 'amber', name: 'Amber', memberIds: ['agent:sol', 'agent:koda'] },
    ] as const
    const events: ObjectiveEvent[] = teams.map((team, index) => ({
      type: 'teamObjectiveCompleted', teamId: team.id, memberIds: team.memberIds, objectiveId: 'gate',
      runId: RUN_ID, tick: index + 2, sequence: index + 1, points: 0, aggregation: 'allMembers',
    }))
    const report = deriveRankings(events, roster4, { mode: 'progress', teams, progressTieBreaker: 'earlierTick' })
    expect(report.teamRankings.map(team => [team.teamId, team.progress, team.rank, team.tied])).toEqual([
      ['cobalt', 1, 1, false], ['amber', 1, 2, false],
    ])
  })

  it('requires recovery before a crossing can finish an eliminated participant, including after compaction', () => {
    const member = roster4[0]!
    const events: ObjectiveEvent[] = Array.from({ length: 260 }, (_, index) => ({
      ...member, runId: RUN_ID, tick: index + 1, sequence: index + 1, type: 'scoreAwarded',
      objectiveId: 'pickup', delta: 1, totalScore: index + 1, reason: 'pickup',
    }))
    events.push(
      { ...member, runId: RUN_ID, tick: 261, sequence: 261, type: 'participantEliminated', reason: 'out', recoverable: true },
      { runId: RUN_ID, tick: 262, sequence: 262, type: 'goalCrossed', agentId: member.agentId, objectiveId: 'finish' },
    )
    expect(deriveRankings(events, [member], { mode: 'completionOrder' }).rankings[0]).toMatchObject({
      status: 'eliminated', eliminatedAtTick: 261, finishTick: null, rank: null,
    })
    events.push(
      { ...member, runId: RUN_ID, tick: 263, sequence: 263, type: 'participantRecovered', reason: 'rest',
        recoveryCount: 1, scorePreserved: false, progressPreserved: false },
      { ...member, runId: RUN_ID, tick: 264, sequence: 264, type: 'scoreAwarded', objectiveId: 'pickup',
        delta: 5, totalScore: 5, reason: 'pickup' },
      { runId: RUN_ID, tick: 265, sequence: 265, type: 'goalCrossed', agentId: member.agentId, objectiveId: 'finish' },
      { runId: RUN_ID, tick: 265, sequence: 266, type: 'ended', reason: 'completed' },
    )
    for (const log of [events, compactObjectiveEventLog(events, 256).events]) {
      expect(deriveRankings(log, [member], { mode: 'completionOrder' }).rankings[0]).toMatchObject({
        status: 'finished', eliminatedAtTick: null, recoveryCount: 1, finishTick: 265, rank: 1, score: 5,
      })
    }
  })

  it('preserves canonical obstacle-course digest with runtime omitted', () => {
    const run = new Run(OBSTACLE_COURSE_CONFIGURATION, 'run:v3-mvp-parity')
    const events = []
    for (let tick = 1; tick <= 1800 && !run.ended; tick += 1) {
      run.step()
      events.push(...run.drain())
    }
    expect(run.tick).toBe(390)
    expect(events).toHaveLength(279)
    expect(historyHash(events, 'run:v3-mvp-parity')).toBe(
      'd61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b',
    )
  }, 60_000)

  it('keeps live run, replay rebuild, and event-derived ranking digests identical across ruleset modes', () => {
    const cases = [
      {
        name: 'coop-gate',
        config: parseConfiguration({
          ...COOP_GATE_CONFIGURATION,
          runtime: { version: 1, ruleset: COOP_GATE_RULESET, extensions: SCENARIO_EXTENSIONS_BY_ID['coop-gate'] },
        }),
        maxTicks: 1800,
      },
      {
        name: 'maze-puzzle',
        config: parseConfiguration({
          ...MAZE_PUZZLE_CONFIGURATION,
          runtime: { version: 1, ruleset: MAZE_PUZZLE_RULESET, extensions: SCENARIO_EXTENSIONS_BY_ID['maze-puzzle'] },
        }),
        maxTicks: 2400,
      },
      {
        name: 'resource-survival',
        config: parseConfiguration({
          ...RESOURCE_SURVIVAL_CONFIGURATION,
          runtime: { version: 1, ruleset: RESOURCE_SURVIVAL_RULESET, extensions: SCENARIO_EXTENSIONS_BY_ID['resource-survival'] },
        }),
        maxTicks: 120,
      },
      {
        name: 'resource-competition',
        config: parseConfiguration({
          ...RESOURCE_COMPETITION_CONFIGURATION,
          runtime: { version: 1, ruleset: RESOURCE_COMPETITION_RULESET, extensions: SCENARIO_EXTENSIONS_BY_ID['resource-competition'] },
        }),
        maxTicks: 2400,
      },
      {
        name: 'long-term-progression',
        config: parseConfiguration({
          ...LONG_TERM_PROGRESSION_CONFIGURATION,
          runtime: { version: 1, ruleset: LONG_TERM_PROGRESSION_RULESET, extensions: SCENARIO_EXTENSIONS_BY_ID['long-term-progression'] },
        }),
        maxTicks: 120,
      },
    ] as const

    for (const item of cases) {
      const run = new Run(item.config, `run:v3-${item.name}`)
      expect(run.objectives.report).toBeDefined()
      for (let i = 0; i < item.maxTicks && !run.ended; i += 1) {
        run.step()
        run.drain()
      }
      const rebuilt = rebuild(committedReplay(run))
      expect(computeRankingDigest(rebuilt.objectives.report!)).toBe(computeRankingDigest(run.objectives.report!))
      expect(rebuilt.snapshot()).toEqual(run.snapshot())

      if (item.name === 'coop-gate') {
        expect(run.objectives.report!.teamRankings.map(team => [team.finishTick, team.score])).toEqual([[205, 750], [280, 750]])
        expect(run.objectives.report!.teamRankings.map(t => [t.teamId, t.status, t.rank])).toEqual([
          ['cobalt', 'finished', 1],
          ['amber', 'finished', 2],
        ])
      }
      if (item.name === 'resource-competition') {
        expect(run.objectives.report!.rankings.map(row => [row.rank, row.score])).toEqual([
          [1, 230], [1, 230], [1, 230], [1, 230], [1, 230], [6, 180],
        ])
        expect(run.objectives.report!.summary.finished).toBe(6)
        expect(run.objectives.report!.teamRankings.every(t => t.status === 'finished' && t.finishTick !== null)).toBe(true)
      }
    }
  }, 120_000)

  it('finalizes objective report at a short scenario tickLimit with replay parity and handles unparsed limit mismatches', () => {
    const config = parseConfiguration({
      ...CUSTOM_SANDBOX_CONFIGURATION,
      scenario: { ...CUSTOM_SANDBOX_CONFIGURATION.scenario, tickLimit: 8 },
      runtime: {
        version: 1,
        ruleset: {
          ...CUSTOM_SANDBOX_RULESET,
          endConditions: { ...CUSTOM_SANDBOX_RULESET.endConditions, tickLimit: 8 },
        },
        extensions: SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'],
      },
    })
    const run = new Run(config, 'run:v3-short-limit')
    for (let i = 0; i < 20 && !run.ended; i += 1) {
      run.step()
      run.drain()
    }
    const report = run.objectives.report!
    expect(run.ended).toBe(true)
    expect(report.ended).toBe(true)
    expect(report.endReason).toBe('tickLimit')
    expect(report.terminalTick).toBe(8)
    expect(report.summary.active).toBe(0)
    expect(report.summary.dnf).toBe(6)
    expect(report.rankings.every(r => r.incompleteReason === 'timeLimit')).toBe(true)
    expect(report.teamRankings.every(t => t.status === 'dnf' && t.incompleteReason === 'timeLimit')).toBe(true)

    const rebuilt = rebuild(committedReplay(run))
    expect(computeRankingDigest(rebuilt.objectives.report!)).toBe(computeRankingDigest(report))

    // Defense-in-depth: parseConfiguration rejects mismatched tickLimits, but an unparsed config
    // passed directly into Run must still finalize objectives.report at scenario.tickLimit.
    const unparsedMismatched = {
      ...CUSTOM_SANDBOX_CONFIGURATION,
      scenario: { ...CUSTOM_SANDBOX_CONFIGURATION.scenario, tickLimit: 8 },
      runtime: {
        version: 1 as const,
        ruleset: CUSTOM_SANDBOX_RULESET,
        extensions: SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'],
      },
    }
    const mismatchedRun = new Run(unparsedMismatched, 'run:v3-short-limit-unparsed')
    for (let i = 0; i < 20 && !mismatchedRun.ended; i += 1) {
      mismatchedRun.step()
      mismatchedRun.drain()
    }
    const mismatchedReport = mismatchedRun.objectives.report!
    expect(mismatchedRun.ended).toBe(true)
    expect(mismatchedReport.ended).toBe(true)
    expect(mismatchedReport.endReason).toBe('tickLimit')
    expect(mismatchedReport.terminalTick).toBe(8)
    expect(mismatchedReport.summary.active).toBe(0)
    expect(mismatchedReport.summary.dnf).toBe(6)
    expect(mismatchedReport.rankings.every(r => r.incompleteReason === 'timeLimit')).toBe(true)
    expect(mismatchedReport.teamRankings.every(t => t.status === 'dnf' && t.incompleteReason === 'timeLimit')).toBe(true)
  })

  it('keeps optional team objectives in custom-sandbox from falsely marking teams finished', () => {
    const ruleset: ObjectiveRuleset = {
      id: CUSTOM_SANDBOX_RULESET.id,
      name: CUSTOM_SANDBOX_RULESET.name,
      primaryMode: CUSTOM_SANDBOX_RULESET.primaryMode,
      objectives: [
        {
          id: 'opt_gate',
          name: 'Optional Gate',
          mode: 'teamObjective',
          required: false,
          terminal: false,
          completeWhen: { op: 'atObject', objectId: 'cp_mid' },
          points: 50,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'anyMember', quorumCount: null, requireActiveOnly: false },
          eliminationWhen: null,
          lastActiveRule: null,
        },
      ],
      teams: [
        { id: 'cobalt', name: 'Cobalt Squad', memberIds: ['agent:ada', 'agent:mira'] },
        { id: 'amber', name: 'Amber Squad', memberIds: ['agent:sol', 'agent:koda'] },
      ],
      recoveryPolicy: DEFAULT_RECOVERY_POLICY,
      endConditions: { ...DEFAULT_END_CONDITIONS, tickLimit: null, completionCondition: 'never' },
    }
    const state = createObjectiveState(RUN_ID, ruleset, roster4)
    const tick = evaluateObjectivesTick(
      state,
      { tick: 10, actors: [makeActor('agent:ada', 52, 'cobalt'), makeActor('agent:mira', 10, 'cobalt'), makeActor('agent:sol', 10, 'amber'), makeActor('agent:koda', 10, 'amber')], objects: [cpObj, goalObj] },
      ruleset,
    )
    const cobalt = tick.report.teamRankings.find(t => t.teamId === 'cobalt')!
    expect(cobalt.status).toBe('active')
    expect(cobalt.finishTick).toBeNull()
    expect(cobalt.progress).toBe(0)
    expect(cobalt.score).toBe(150)
    expect(cobalt.incompleteReason).toBe('inProgress')
  })

  it('intersects tighter zone recoveryWindowTicks and excludes eliminated actors from active simulation views', () => {
    const baseCfg = RESOURCE_SURVIVAL_CONFIGURATION
    const ext = SCENARIO_EXTENSIONS_BY_ID['resource-survival']
    const tighterConfig = parseConfiguration({
      ...baseCfg,
      runtime: {
        version: 1,
        ruleset: {
          ...RESOURCE_SURVIVAL_RULESET,
          recoveryPolicy: {
            ...RESOURCE_SURVIVAL_RULESET.recoveryPolicy,
            windowTicks: 200,
            cooldownTicks: 0,
            recoverWhen: null,
          },
        },
        extensions: {
          ...ext,
          zoneRules: [
            {
              id: 'exhaustion_elim',
              name: 'Exhaustion',
              kind: 'eliminate',
              priority: 10,
              when: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
              effects: [],
              targetObjectId: null,
              reason: 'energyDepleted',
              maxRecoveries: 0,
              recoveryWindowTicks: null,
              recoveryCooldownTicks: 0,
            },
            {
              id: 'short_shelter',
              name: 'Short Shelter',
              kind: 'recover',
              priority: 5,
              when: { op: 'atObject', objectId: 'rest_west' },
              effects: [{ op: 'changeStat', stat: 'energy', delta: 0.5 }],
              targetObjectId: 'rest_west',
              reason: 'shelterRevival',
              maxRecoveries: 1,
              recoveryWindowTicks: 10,
              recoveryCooldownTicks: 5,
            },
          ],
        },
      },
    })
    const run = new Run(tighterConfig, 'run:v3-zone-window')
    const ada = run.actors.find(a => a.id === 'agent:ada')!
    const restWest = run.objects.get('rest_west')!
    ada.stats = { ...ada.stats, energy: 0 }
    ada.position = { x: restWest.position.x + restWest.width / 2, y: restWest.position.y + restWest.height / 2 }

    // Tick 1: eliminated at tick 1.
    run.objectives.evaluateRoster(1, run.actors, run.objects)
    expect(run.objectives.isActive(ada)).toBe(false)
    expect(run.objectives.actorView(ada).status).toBe('eliminated')
    expect(run.objectives.actorView(ada).eliminatedAtTick).toBe(1)
    expect(buildMessageWorldView(run.actors, [...run.objects.values()], false, a => run.objectives.isActive(a)).activeAgents.has(ada.id)).toBe(false)

    // Tick 15: elapsed 14 > zone rule's tighter recoveryWindowTicks (10), even though policy windowTicks is 200.
    run.objectives.evaluateRoster(15, run.actors, run.objects)
    expect(run.objectives.isActive(ada)).toBe(false)
    expect(ada.stats.energy).toBe(0)

    // Tick 10 on a fresh run (elapsed 9 <= 10 and >= cooldown 5): zone recovery fires and restores energy to 0.5.
    const withinWindow = new Run(tighterConfig, 'run:v3-zone-window-ok')
    const adaOk = withinWindow.actors.find(a => a.id === 'agent:ada')!
    const restWestOk = withinWindow.objects.get('rest_west')!
    adaOk.stats = { ...adaOk.stats, energy: 0 }
    adaOk.position = { x: restWestOk.position.x + restWestOk.width / 2, y: restWestOk.position.y + restWestOk.height / 2 }
    withinWindow.objectives.evaluateRoster(1, withinWindow.actors, withinWindow.objects)
    withinWindow.objectives.evaluateRoster(10, withinWindow.actors, withinWindow.objects)
    expect(withinWindow.objectives.isActive(adaOk)).toBe(true)
    expect(adaOk.stats.energy).toBeCloseTo(0.5)
  })

  it('resolves competition vs dense ties, score/progress tie-breakers, quorum requireActiveOnly, and last-active unequal teams', () => {
    const scoreEvents: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 5, sequence: 1, type: 'objectiveProgress', agentId: 'agent:ada', teamId: 'cobalt', objectiveId: 'p', stageId: 'a', progress: 0.5, delta: 0.5 },
      { runId: RUN_ID, tick: 8, sequence: 2, type: 'objectiveProgress', agentId: 'agent:sol', teamId: 'amber', objectiveId: 'p', stageId: 'a', progress: 0.8, delta: 0.8 },
      { runId: RUN_ID, tick: 10, sequence: 3, type: 'scoreAwarded', agentId: 'agent:ada', teamId: 'cobalt', objectiveId: 's', delta: 50, totalScore: 50, reason: 'r' },
      { runId: RUN_ID, tick: 12, sequence: 4, type: 'scoreAwarded', agentId: 'agent:sol', teamId: 'amber', objectiveId: 's', delta: 50, totalScore: 50, reason: 'r' },
      { runId: RUN_ID, tick: 14, sequence: 5, type: 'scoreAwarded', agentId: 'agent:mira', teamId: 'cobalt', objectiveId: 's', delta: 20, totalScore: 20, reason: 'r' },
      { runId: RUN_ID, tick: 20, sequence: 6, type: 'ended', reason: 'tickLimit' },
    ]
    const teams2 = [
      { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada' as const] },
      { id: 'amber', name: 'Amber', memberIds: ['agent:sol' as const] },
    ]
    const comp = deriveRankings(scoreEvents, roster4.slice(0, 3), { mode: 'score', tiePolicy: 'competition', scoreTieBreaker: 'tie', teams: teams2 })
    expect(comp.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:ada', 1, true],
      ['agent:sol', 1, true],
      ['agent:mira', 3, false],
    ])
    const dense = deriveRankings(scoreEvents, roster4.slice(0, 3), { mode: 'score', tiePolicy: 'dense', scoreTieBreaker: 'tie', teams: teams2 })
    expect(dense.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:ada', 1, true],
      ['agent:sol', 1, true],
      ['agent:mira', 2, false],
    ])
    const byTime = deriveRankings(scoreEvents, roster4.slice(0, 3), { mode: 'score', scoreTieBreaker: 'earlierLastScoreTick', teams: teams2 })
    expect(byTime.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:ada', 1, false],
      ['agent:sol', 2, false],
      ['agent:mira', 3, false],
    ])
    expect(byTime.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['cobalt', 1, false],
      ['amber', 2, false],
    ])
    const byProgress = deriveRankings(scoreEvents, roster4.slice(0, 3), { mode: 'score', scoreTieBreaker: 'higherProgress', teams: teams2 })
    expect(byProgress.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:sol', 1, false],
      ['agent:ada', 2, false],
      ['agent:mira', 3, false],
    ])
    expect(byProgress.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['amber', 1, false],
      ['cobalt', 2, false],
    ])

    // Team progress tie-breaker uses earlierTick.
    const progEvents: readonly ObjectiveEvent[] = [
      { runId: RUN_ID, tick: 4, sequence: 1, type: 'objectiveProgress', agentId: 'agent:ada', teamId: 'cobalt', objectiveId: 'p', stageId: 'a', progress: 0.6, delta: 0.6 },
      { runId: RUN_ID, tick: 9, sequence: 2, type: 'objectiveProgress', agentId: 'agent:sol', teamId: 'amber', objectiveId: 'p', stageId: 'a', progress: 0.6, delta: 0.6 },
      { runId: RUN_ID, tick: 15, sequence: 3, type: 'ended', reason: 'tickLimit' },
    ]
    const progReport = deriveRankings(progEvents, [roster4[0]!, roster4[2]!], {
      mode: 'progress',
      progressTieBreaker: 'earlierTick',
      teams: teams2,
    })
    expect(progReport.rankings.map(r => [r.agentId, r.rank, r.tied])).toEqual([
      ['agent:ada', 1, false],
      ['agent:sol', 2, false],
    ])
    expect(progReport.teamRankings.map(t => [t.teamId, t.rank, t.tied])).toEqual([
      ['cobalt', 1, false],
      ['amber', 2, false],
    ])

    // Quorum requireActiveOnly excludes eliminated members and refuses quorum above eligible size.
    const quorumRuleset: ObjectiveRuleset = {
      id: 'quorum-active',
      name: 'Quorum Active Only',
      primaryMode: 'teamObjective',
      objectives: [
        {
          id: 'team_q',
          name: 'Team Quorum',
          mode: 'teamObjective',
          required: true,
          terminal: true,
          completeWhen: { op: 'atObject', objectId: 'goal_finish' },
          points: 50,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: { aggregation: 'quorum', quorumCount: 2, requireActiveOnly: true },
          eliminationWhen: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
          lastActiveRule: null,
        },
      ],
      teams: [
        { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira', 'agent:lin'] },
      ],
      recoveryPolicy: DEFAULT_RECOVERY_POLICY,
      endConditions: { ...DEFAULT_END_CONDITIONS, completionCondition: 'teamCompleted', tickLimit: 50 },
    }
    const qState = createObjectiveState(RUN_ID, quorumRuleset, [
      { agentId: 'agent:ada', teamId: 'cobalt' },
      { agentId: 'agent:mira', teamId: 'cobalt' },
      { agentId: 'agent:lin', teamId: 'cobalt' },
    ])
    const qTick = evaluateObjectivesTick(
      qState,
      {
        tick: 10,
        actors: [
          makeActor('agent:ada', 105, 'cobalt', 1),
          makeActor('agent:mira', 10, 'cobalt', 0),
          makeActor('agent:lin', 10, 'cobalt', 0),
        ],
        objects: [goalObj],
      },
      quorumRuleset,
    )
    expect(qTick.report.ended).toBe(false)
    expect(qTick.report.teamRankings[0]?.status).toBe('active')

    // Unequal-size teams in lastActive: undefeated smaller team ranks ahead of larger team that lost a member.
    const unequal = deriveRankings([
      { runId: RUN_ID, tick: 10, sequence: 1, type: 'participantEliminated', agentId: 'agent:lin', teamId: 'cobalt', reason: 'out', recoverable: false },
      { runId: RUN_ID, tick: 20, sequence: 2, type: 'ended', reason: 'tickLimit' },
    ], [
      { agentId: 'agent:ada', teamId: 'cobalt' },
      { agentId: 'agent:mira', teamId: 'cobalt' },
      { agentId: 'agent:lin', teamId: 'cobalt' },
      { agentId: 'agent:sol', teamId: 'amber' },
      { agentId: 'agent:koda', teamId: 'amber' },
    ], {
      mode: 'lastActive',
      teams: [
        { id: 'cobalt', name: 'Cobalt', memberIds: ['agent:ada', 'agent:mira', 'agent:lin'] },
        { id: 'amber', name: 'Amber', memberIds: ['agent:sol', 'agent:koda'] },
      ],
    })
    expect(unequal.teamRankings.map(t => [t.teamId, t.rank, t.eliminatedMembers])).toEqual([
      ['amber', 1, 0],
      ['cobalt', 2, 1],
    ])
  })

  it('preserves ranking parity under compaction with cancelling score deltas and stray recovery events', () => {
    const events: ObjectiveEvent[] = []
    let seq = 1
    let total = 0
    for (let i = 1; i <= 300; i += 1) {
      const delta = i % 2 === 1 ? 10 : -10
      total += delta
      events.push({
        runId: RUN_ID,
        tick: i,
        sequence: seq++,
        type: 'scoreAwarded',
        agentId: 'agent:ada',
        teamId: 'cobalt',
        objectiveId: 'osc',
        delta,
        totalScore: total,
        reason: 'osc',
      })
    }
    // Stray recovery while active must not split epoch or alter score.
    events.push({
      runId: RUN_ID,
      tick: 301,
      sequence: seq++,
      type: 'participantRecovered',
      agentId: 'agent:ada',
      teamId: 'cobalt',
      reason: 'stray',
      recoveryCount: 1,
      progressPreserved: false,
      scorePreserved: false,
    })
    events.push({ runId: RUN_ID, tick: 302, sequence: seq++, type: 'ended', reason: 'tickLimit' })

    expect(validateObjectiveEventLog(events).ok).toBe(true)
    const before = deriveRankings(events, roster4.slice(0, 2), { mode: 'score', scoreTieBreaker: 'earlierLastScoreTick' })
    const compacted = compactObjectiveEventLog(events, 256)
    expect(validateObjectiveEventLog(compacted.events).ok).toBe(true)
    const after = deriveRankings(compacted.events, roster4.slice(0, 2), { mode: 'score', scoreTieBreaker: 'earlierLastScoreTick' })
    const normalize = (report: RankingReport): RankingReport => ({
      ...report,
      rankings: report.rankings.map(entry => ({ ...entry, eventCount: 0 })),
    })
    expect(computeRankingDigest(normalize(after))).toBe(computeRankingDigest(normalize(before)))
  })

  it('wires longDuration bounds to messaging, dialogue, episodic buffers and evicts periodic checkpoints safely', () => {
    const base = LONG_TERM_PROGRESSION_CONFIGURATION
    const ext = SCENARIO_EXTENSIONS_BY_ID['long-term-progression']
    const config = parseConfiguration({
      ...base,
      scenario: { ...base.scenario, tickLimit: 240 },
      runtime: {
        version: 1,
        ruleset: {
          ...LONG_TERM_PROGRESSION_RULESET,
          endConditions: { ...LONG_TERM_PROGRESSION_RULESET.endConditions, tickLimit: 240 },
        },
        extensions: {
          ...ext,
          longDuration: {
            ...ext.longDuration,
            enabled: true,
            unlimited: false,
            tickLimit: 240,
            checkpointIntervalTicks: 30,
            maxCheckpoints: 3,
            maxHistoryEntries: 48,
            maxMessageHistory: 40,
            maxEpisodesPerAgent: 20,
          },
        },
      },
    })
    const run = new Run(config, 'run:v3-long-duration-bounds')
    expect(run.social.messaging.config.maxMessageHistory).toBe(40)
    expect(run.social.dialogue.config.maxHistorySize).toBe(40)
    for (const actor of run.actors) {
      expect(actor.learning.config.episodic?.maxCapacity).toBe(20)
      expect(actor.learning.memory.config.maxEventBuffer).toBe(48)
      expect(actor.learning.maxEventBuffer).toBe(48)
    }
    for (let tick = 1; tick <= 180 && !run.ended; tick += 1) {
      run.step()
      run.drain()
    }
    const replay = committedReplay(run)
    expect(replay.checkpoints.length).toBeLessThanOrEqual(3)
    expect(rebuild(replay).snapshot()).toEqual(run.snapshot())
  })
})
