import { useSyncExternalStore } from 'react'
import type { RankingEntry, RankingReport, TeamRankingEntry } from '@traitverse/core/objectives/types'
import type { Configuration } from '@traitverse/schema/index'
import { arenaRankings } from '../worker/telemetry'

export interface StandingsRowView {
  readonly key: string
  readonly kind: 'team' | 'agent'
  readonly label: string
  readonly rankText: string
  readonly status: RankingEntry['status']
  readonly score: number
  readonly progressText: string
  readonly detail: string
}

export interface ModeStandingsModel {
  readonly summaryText: string
  readonly statusCountsText: string
  readonly teams: readonly StandingsRowView[]
  readonly agents: readonly StandingsRowView[]
}

export function formatStandingsRank(row: { readonly rank: number | null; readonly tied: boolean }): string {
  if (row.rank === null) return '–'
  return row.tied ? `=${row.rank}` : String(row.rank)
}

export function formatStandingsProgress(progress: number): string {
  if (!Number.isFinite(progress)) return '0%'
  return `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`
}

function formatStandingsDetail(row: RankingEntry | TeamRankingEntry): string {
  if (row.status === 'finished' && row.finishTick !== null) return `t=${row.finishTick}`
  if (row.status === 'eliminated' && 'eliminatedAtTick' in row && row.eliminatedAtTick !== null) {
    return row.incompleteReason ? `out t=${row.eliminatedAtTick} · ${row.incompleteReason}` : `out t=${row.eliminatedAtTick}`
  }
  if (row.incompleteReason !== null) return row.incompleteReason
  return '–'
}

export function isReportCompatibleWithConfig(report: RankingReport, config: Configuration): boolean {
  const ruleset = config.runtime?.ruleset
  if (!ruleset || report.mode !== ruleset.primaryMode || report.tiePolicy !== ruleset.endConditions.tiePolicy) return false
  if (report.rankings.length !== config.characters.length) return false
  const allowedAgents = new Set(config.characters.map(c => `agent:${c.id}`))
  const teamByAgent = new Map<string, string>()
  const teams = new Map(ruleset.teams.map(team => [team.id, team]))
  for (const row of report.teamRankings) {
    const team = teams.get(row.teamId)
    if (!team || row.memberIds.length !== team.memberTemplateIds.length) return false
    const members = new Set(row.memberIds)
    for (const template of team.memberTemplateIds) {
      const agentId = `agent:${template}` as const
      if (!members.has(agentId)) return false
      teamByAgent.set(agentId, team.id)
    }
    teams.delete(row.teamId)
  }
  return teams.size === 0 && report.rankings.every(row =>
    allowedAgents.delete(row.agentId) && row.teamId === (teamByAgent.get(row.agentId) ?? null))
}

export function buildModeStandingsModel(report: RankingReport, config: Configuration): ModeStandingsModel {
  const names = new Map(config.characters.map(c => [`agent:${c.id}`, c.name]))
  const teamNames = new Map((config.runtime?.ruleset?.teams ?? []).map(t => [t.id, t.name]))
  const runState = report.ended
    ? ` · ended (${report.endReason ?? 'completed'}${report.terminalTick !== null ? ` t=${report.terminalTick}` : ''})`
    : ' · live'
  const s = report.summary
  const parts = [`${s.finished} finished`, `${s.active} active`]
  if (s.eliminated > 0) parts.push(`${s.eliminated} eliminated`)
  if (s.dnf > 0) parts.push(`${s.dnf} dnf`)
  if (s.tiedParticipants > 0) parts.push(`${s.tiedParticipants} tied`)

  const teams: StandingsRowView[] = report.teamRankings.map(row => ({
    key: `team:${row.teamId}`,
    kind: 'team',
    label: teamNames.get(row.teamId) ?? row.teamId,
    rankText: formatStandingsRank(row),
    status: row.status,
    score: row.score,
    progressText: formatStandingsProgress(row.progress),
    detail: formatStandingsDetail(row),
  }))

  const agents: StandingsRowView[] = report.rankings.map(row => ({
    key: `agent:${row.agentId}`,
    kind: 'agent',
    label: names.get(row.agentId) ?? row.agentId,
    rankText: formatStandingsRank(row),
    status: row.status,
    score: row.score,
    progressText: formatStandingsProgress(row.progress),
    detail: formatStandingsDetail(row),
  }))

  return {
    summaryText: `Mode standings · ${report.mode} · ${report.tiePolicy} ties${runState}`,
    statusCountsText: parts.join(' · '),
    teams,
    agents,
  }
}

function renderRows(rows: readonly StandingsRowView[]) {
  return rows.map(row => (
    <tr key={row.key} className="border-t">
      <td className="p-1">{row.rankText}</td>
      <th scope="row" className="p-1">{row.label}</th>
      <td className="p-1">{row.status}</td>
      <td className="p-1">{row.score}</td>
      <td className="p-1">{row.progressText}</td>
      <td className="p-1 text-stone-600">{row.detail}</td>
    </tr>
  ))
}

export function ModeStandings({
  config,
  reportOverride,
}: {
  readonly config: Configuration
  readonly reportOverride?: RankingReport | null | undefined
}) {
  const subscribed = useSyncExternalStore(arenaRankings.subscribe, arenaRankings.get, () => null)
  const report = reportOverride !== undefined ? reportOverride : subscribed
  if (!report || !isReportCompatibleWithConfig(report, config)) return null
  const model = buildModeStandingsModel(report, config)
  return (
    <details className="fixed right-3 bottom-3 z-30 max-h-[65vh] max-w-[95vw] overflow-auto rounded-xl border border-stone-300 bg-white p-3 text-xs text-stone-900 shadow-lg">
      <summary className="cursor-pointer font-semibold">{model.summaryText}</summary>
      <p className="mt-1 text-[11px] text-stone-600">{model.statusCountsText}</p>
      <table className="mt-2 text-left">
        <thead>
          <tr>
            {['Rank', 'Team / agent', 'Status', 'Score', 'Progress', 'Detail'].map(h => (
              <th key={h} scope="col" className="p-1">{h}</th>
            ))}
          </tr>
        </thead>
        {model.teams.length > 0 && (
          <tbody>
            <tr className="border-t bg-stone-50 text-[10px] font-semibold uppercase tracking-wide text-stone-600">
              <th colSpan={6} scope="colgroup" className="p-1">Teams</th>
            </tr>
            {renderRows(model.teams)}
          </tbody>
        )}
        {model.agents.length > 0 && (
          <tbody>
            {model.teams.length > 0 && (
              <tr className="border-t bg-stone-50 text-[10px] font-semibold uppercase tracking-wide text-stone-600">
                <th colSpan={6} scope="colgroup" className="p-1">Participants</th>
              </tr>
            )}
            {renderRows(model.agents)}
          </tbody>
        )}
      </table>
    </details>
  )
}
