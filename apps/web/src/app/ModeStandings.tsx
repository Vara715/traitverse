import { useSyncExternalStore } from 'react'
import type { Configuration } from '@traitverse/schema/index'
import { arenaRankings } from '../worker/telemetry'

export function ModeStandings({ config }: { config: Configuration }) {
  const report = useSyncExternalStore(arenaRankings.subscribe, arenaRankings.get, () => null)
  if (!report) return null
  const names = new Map(config.characters.map(c => [`agent:${c.id}`, c.name]))
  return (
    <details className="fixed right-3 bottom-3 z-30 max-h-[65vh] max-w-[95vw] overflow-auto rounded-xl border border-stone-300 bg-white p-3 text-xs text-stone-900 shadow-lg">
      <summary className="cursor-pointer font-semibold">Mode standings · {report.mode} · {report.tiePolicy} ties</summary>
      <table className="mt-2 text-left">
        <thead><tr>{['Rank', 'Team / agent', 'Status', 'Score', 'Progress'].map(h => <th key={h} className="p-1">{h}</th>)}</tr></thead>
        <tbody>{[...report.teamRankings, ...report.rankings].map(row => {
          const label = 'agentId' in row ? names.get(row.agentId) ?? row.agentId : row.teamId
          return <tr key={'agentId' in row ? row.agentId : row.teamId} className="border-t">
            <td className="p-1">{row.tied && '='}{row.rank ?? '–'}</td><th className="p-1">{label}</th>
            <td className="p-1">{row.status}</td><td className="p-1">{row.score}</td>
            <td className="p-1">{Math.round(row.progress * 100)}%</td>
          </tr>
        })}</tbody>
      </table>
    </details>
  )
}
