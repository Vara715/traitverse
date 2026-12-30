import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  COOP_GATE_CONFIGURATION,
  COOP_GATE_RULESET,
  OBSTACLE_COURSE_CONFIGURATION,
  RESOURCE_SURVIVAL_CONFIGURATION,
  RESOURCE_SURVIVAL_RULESET,
} from '@traitverse/content/catalog/index'
import type { RankingReport } from '@traitverse/core/objectives/types'
import { parseConfiguration } from '@traitverse/schema/index'
import {
  ModeStandings,
  buildModeStandingsModel,
  formatStandingsProgress,
  formatStandingsRank,
  isReportCompatibleWithConfig,
} from './ModeStandings'

const fullCoopConfig = parseConfiguration({
  ...COOP_GATE_CONFIGURATION,
  runtime: { version: 1, ruleset: COOP_GATE_RULESET },
})

// Use complete, small rosters for the hand-authored rendering fixtures.
const coopIds = ['ada', 'mira', 'sol']
const coopConfig = parseConfiguration({
  ...fullCoopConfig,
  characters: fullCoopConfig.characters.filter(c => coopIds.includes(c.id)),
  scenario: { ...fullCoopConfig.scenario, starts: fullCoopConfig.scenario.starts.filter(s => coopIds.includes(s.templateId)) },
  runtime: { version: 1, ruleset: { ...COOP_GATE_RULESET, teams: COOP_GATE_RULESET.teams.map(team => ({
    ...team, memberTemplateIds: team.memberTemplateIds.filter(id => coopIds.includes(id)),
  })) } },
})

const survivalIds = ['ada', 'sol']
const survivalConfig = parseConfiguration({
  ...RESOURCE_SURVIVAL_CONFIGURATION,
  characters: RESOURCE_SURVIVAL_CONFIGURATION.characters.filter(c => survivalIds.includes(c.id)),
  scenario: { ...RESOURCE_SURVIVAL_CONFIGURATION.scenario,
    starts: RESOURCE_SURVIVAL_CONFIGURATION.scenario.starts.filter(s => survivalIds.includes(s.templateId)) },
  runtime: { version: 1, ruleset: RESOURCE_SURVIVAL_RULESET },
})

const coopReport: RankingReport = {
  runId: 'run:standings-coop',
  mode: 'teamObjective',
  tiePolicy: 'competition',
  ended: true,
  endReason: 'completed',
  terminalTick: 280,
  rankings: [
    {
      agentId: 'agent:ada',
      teamId: 'cobalt',
      rank: 1,
      tied: true,
      status: 'finished',
      finishTick: 205,
      eliminatedAtTick: null,
      recoveryCount: 0,
      progress: 1,
      lastProgressTick: 205,
      score: 250,
      lastScoreTick: 205,
      completedObjectiveIds: ['finish'],
      incompleteReason: null,
      eventCount: 4,
    },
    {
      agentId: 'agent:sol',
      teamId: 'amber',
      rank: 1,
      tied: true,
      status: 'finished',
      finishTick: 205,
      eliminatedAtTick: null,
      recoveryCount: 0,
      progress: 1,
      lastProgressTick: 205,
      score: 250,
      lastScoreTick: 205,
      completedObjectiveIds: ['finish'],
      incompleteReason: null,
      eventCount: 4,
    },
    {
      agentId: 'agent:mira',
      teamId: 'cobalt',
      rank: null,
      tied: true,
      status: 'dnf',
      finishTick: null,
      eliminatedAtTick: null,
      recoveryCount: 0,
      progress: 1.4,
      lastProgressTick: 120,
      score: 50,
      lastScoreTick: 120,
      completedObjectiveIds: [],
      incompleteReason: 'timeLimit',
      eventCount: 1,
    },
  ],
  teamRankings: [
    {
      teamId: 'cobalt',
      rank: 1,
      tied: false,
      status: 'finished',
      finishTick: 205,
      completedObjectiveIds: ['finish'],
      memberIds: ['agent:ada', 'agent:mira'],
      finishedMembers: 1,
      activeMembers: 0,
      eliminatedMembers: 0,
      progress: 1,
      score: 750,
      incompleteReason: null,
    },
    {
      teamId: 'amber',
      rank: null,
      tied: false,
      status: 'dnf',
      finishTick: null,
      completedObjectiveIds: [],
      memberIds: ['agent:sol'],
      finishedMembers: 1,
      activeMembers: 0,
      eliminatedMembers: 0,
      progress: 0.4,
      score: 120,
      incompleteReason: 'manualStop',
    },
  ],
  summary: {
    totalParticipants: 3,
    finished: 2,
    active: 0,
    eliminated: 0,
    dnf: 1,
    tiedParticipants: 2,
    incompleteParticipants: 1,
  },
}

describe('ModeStandings adapter', () => {
  it('formats ranks safely without emitting =– for unplaced rows and clamps progress percentages', () => {
    expect(formatStandingsRank({ rank: null, tied: false })).toBe('–')
    expect(formatStandingsRank({ rank: null, tied: true })).toBe('–')
    expect(formatStandingsRank({ rank: 1, tied: true })).toBe('=1')
    expect(formatStandingsRank({ rank: 3, tied: false })).toBe('3')

    expect(formatStandingsProgress(0)).toBe('0%')
    expect(formatStandingsProgress(0.456)).toBe('46%')
    expect(formatStandingsProgress(1.4)).toBe('100%')
    expect(formatStandingsProgress(-0.2)).toBe('0%')
    expect(formatStandingsProgress(Number.NaN)).toBe('0%')
  })

  it('rejects stale reports whose mode, roster, or teams do not match the active config', () => {
    expect(isReportCompatibleWithConfig(coopReport, coopConfig)).toBe(true)
    expect(isReportCompatibleWithConfig(coopReport, fullCoopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, rankings: [] }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, rankings: coopReport.rankings.slice(1) }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, rankings: [
      coopReport.rankings[0]!, coopReport.rankings[0]!, coopReport.rankings[2]!,
    ] }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig(coopReport, survivalConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, tiePolicy: 'dense' }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, teamRankings: [] }, OBSTACLE_COURSE_CONFIGURATION)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, teamRankings: [] }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, rankings: [
      { ...coopReport.rankings[0]!, teamId: 'amber' }, ...coopReport.rankings.slice(1),
    ] }, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig({ ...coopReport, teamRankings: [
      { ...coopReport.teamRankings[0]!, memberIds: ['agent:sol'] }, coopReport.teamRankings[1]!,
    ] }, coopConfig)).toBe(false)

    const unknownAgent: RankingReport = {
      ...coopReport,
      rankings: [{ ...coopReport.rankings[0]!, agentId: 'agent:stranger' }, ...coopReport.rankings.slice(1)],
    }
    expect(isReportCompatibleWithConfig(unknownAgent, coopConfig)).toBe(false)

    const unknownTeam: RankingReport = {
      ...coopReport,
      teamRankings: [{ ...coopReport.teamRankings[0]!, teamId: 'crimson' }, coopReport.teamRankings[1]!],
    }
    expect(isReportCompatibleWithConfig(unknownTeam, coopConfig)).toBe(false)
    expect(isReportCompatibleWithConfig(coopReport, OBSTACLE_COURSE_CONFIGURATION)).toBe(false)
    expect(renderToStaticMarkup(createElement(ModeStandings, { config: survivalConfig, reportOverride: coopReport }))).toBe('')
    expect(renderToStaticMarkup(createElement(ModeStandings, { config: OBSTACLE_COURSE_CONFIGURATION, reportOverride: coopReport }))).toBe('')
  })

  it('renders team and individual sections, resolved display names, tie markers, incomplete reasons, and elimination ticks', () => {
    const model = buildModeStandingsModel(coopReport, coopConfig)
    expect(model.summaryText).toBe('Mode standings · teamObjective · competition ties · ended (completed t=280)')
    expect(model.statusCountsText).toBe('2 finished · 0 active · 1 dnf · 2 tied')
    expect(model.teams.map(t => [t.key, t.label, t.rankText, t.detail])).toEqual([
      ['team:cobalt', 'Cobalt Squad', '1', 't=205'],
      ['team:amber', 'Amber Squad', '–', 'manualStop'],
    ])
    expect(model.agents.map(a => [a.key, a.rankText, a.progressText, a.detail])).toEqual([
      ['agent:agent:ada', '=1', '100%', 't=205'],
      ['agent:agent:sol', '=1', '100%', 't=205'],
      ['agent:agent:mira', '–', '100%', 'timeLimit'],
    ])

    const html = renderToStaticMarkup(createElement(ModeStandings, { config: coopConfig, reportOverride: coopReport }))
    expect(html).toContain('Mode standings · teamObjective · competition ties · ended (completed t=280)')
    expect(html).toContain('>Teams<')
    expect(html).toContain('>Participants<')
    expect(html).toContain('Cobalt Squad')
    expect(html).toContain('Amber Squad')
    expect(html).toContain('=1')
    expect(html).not.toContain('=–')
    expect(html).toContain('manualStop')
    expect(html).toContain('timeLimit')

    const survivalReport: RankingReport = {
      runId: 'run:standings-survival',
      mode: 'lastActive',
      tiePolicy: 'competition',
      ended: true,
      endReason: 'completed',
      terminalTick: 90,
      rankings: [
        {
          agentId: 'agent:ada',
          teamId: null,
          rank: 1,
          tied: false,
          status: 'finished',
          finishTick: 90,
          eliminatedAtTick: null,
          recoveryCount: 1,
          progress: 0.4,
          lastProgressTick: 30,
          score: 45,
          lastScoreTick: 30,
          completedObjectiveIds: [],
          incompleteReason: null,
          eventCount: 2,
        },
        {
          agentId: 'agent:sol',
          teamId: null,
          rank: 2,
          tied: false,
          status: 'eliminated',
          finishTick: null,
          eliminatedAtTick: 75,
          recoveryCount: 0,
          progress: 0,
          lastProgressTick: null,
          score: 0,
          lastScoreTick: null,
          completedObjectiveIds: [],
          incompleteReason: 'eliminated',
          eventCount: 1,
        },
      ],
      teamRankings: [],
      summary: {
        totalParticipants: 2,
        finished: 1,
        active: 0,
        eliminated: 1,
        dnf: 0,
        tiedParticipants: 0,
        incompleteParticipants: 1,
      },
    }
    const survivalHtml = renderToStaticMarkup(createElement(ModeStandings, { config: survivalConfig, reportOverride: survivalReport }))
    expect(survivalHtml).toContain('1 finished · 0 active · 1 eliminated')
    expect(survivalHtml).toContain('out t=75 · eliminated')
    expect(survivalHtml).not.toContain('>Teams<')
  })
})
