import type { SimulationTelemetry } from '../worker/index'
import type { RunSummary } from '../arena/deriveViewModel'
import type { Configuration, DecisionRecord } from '@traitverse/schema/index'

export function readable(id: string) {
  return id.replace(/^[^:]+:/, '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
}

export function decisionNote(decision: DecisionRecord | null, config: Configuration): string | null {
  if (!decision?.selected) return null
  const selected = decision.alternatives.find(alt => alt.actionId === decision.selected)
  if (!selected?.feasible) return null
  const action = config.actions.find(entry => entry.id === selected.actionId)?.name ?? readable(selected.actionId)
  const strongest = Object.entries(selected.factors).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]
  const factor = strongest && strongest[1] !== 0
    ? ` · largest weight ${readable(strongest[0])} ${strongest[1] > 0 ? '+' : ''}${strongest[1].toFixed(3)}` : ''
  return `Tick ${decision.tick} · ${action} scored ${selected.utility.toFixed(3)}${factor}.`
}

export function characterName(config: Configuration, id: string) {
  return config.characters.find(character => `agent:${character.id}` === id)?.name ?? readable(id)
}

export function traitName(config: Configuration, id: string) {
  return config.traits.find(trait => trait.id === id)?.name ?? readable(id)
}

export function highlights(data: SimulationTelemetry, config: Configuration) {
  const moments: { tick: number; text: string }[] = []
  for (const alliance of data.socialSummary.activeAlliances) {
    const partners = alliance.memberIds.map(id => characterName(config, id))
    moments.push({ tick: alliance.createdTick, text: `${partners.join(' + ')} formed an alliance.` })
  }
  for (const learning of Object.values(data.learningByAgent)) {
    const name = learning.originalTemplate.name
    for (const record of learning.emergence.provenance) {
      const change = record.transition === 'steppedDown' ? 'weakened' : record.transition
      moments.push({ tick: record.tick, text: `${name} · ${traitName(config, record.traitId)} ${change}.` })
    }
    for (const relation of learning.alliances.relations) {
      if (!relation.allied && relation.brokenAtTick !== null) {
        moments.push({ tick: relation.brokenAtTick, text: `${name} broke an alliance with ${characterName(config, relation.counterpartAgentId)}.` })
      }
    }
    for (const event of learning.episodicMemory.episodes) {
      if (event.kind !== 'setback' && event.kind !== 'discovery') continue
      const action = event.actionId ? config.actions.find(a => a.id === event.actionId)?.name ?? readable(event.actionId) : null
      const verb = event.kind === 'setback' ? 'hit a setback' : 'made a discovery'
      moments.push({ tick: event.tick, text: `${name} ${verb}${action ? ' · ' + action : ''}.` })
    }
  }
  return moments.sort((a, b) => b.tick - a.tick)
}

export interface TraitTimelineEntry {
  readonly tick: number
  readonly agentName: string
  readonly traitId: string
  readonly traitName: string
  readonly transition: string
  readonly nextIntensity: number
}

export function traitTimeline(data: SimulationTelemetry, config: Configuration): TraitTimelineEntry[] {
  const entries: TraitTimelineEntry[] = []
  for (const learning of Object.values(data.learningByAgent)) {
    const agentName = learning.originalTemplate.name
    for (const record of learning.emergence.provenance) {
      entries.push({
        tick: record.tick,
        agentName,
        traitId: record.traitId,
        traitName: traitName(config, record.traitId),
        transition: record.transition === 'steppedDown' ? 'weakened' : record.transition,
        nextIntensity: record.nextIntensity,
      })
    }
  }
  return entries.sort((a, b) => a.tick - b.tick || a.agentName.localeCompare(b.agentName) || a.traitName.localeCompare(b.traitName))
}

export interface DimensionDelta {
  readonly dimension: string
  readonly before: number
  readonly after: number
  readonly delta: number
}

export function dimensionDeltas(
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
): DimensionDelta[] {
  const rows: DimensionDelta[] = []
  for (const [dimension, startValue] of Object.entries(before)) {
    const endValue = after[dimension]
    if (endValue === undefined) continue
    const delta = endValue - startValue
    if (Math.abs(delta) < 0.005) continue
    rows.push({ dimension, before: startValue, after: endValue, delta })
  }
  return rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.dimension.localeCompare(b.dimension))
}

export interface ResourceEfficiencySummary {
  readonly energyRemainingPct: number
  readonly energySpentPct: number
  readonly resourceSuccesses: number
  readonly resourceFailures: number
  readonly resourceAttempts: number
}

export function resourceSummary(
  energy: number,
  config: Configuration,
  aggregates: readonly { readonly actionId: string; readonly successCount: number; readonly failureCount: number; readonly totalCount: number }[],
): ResourceEfficiencySummary {
  const clamped = Math.max(0, Math.min(1, energy))
  const resourceActionIds = new Set(
    config.scenario.objects.filter(obj => obj.kind === 'resource').flatMap(obj => obj.actionIds),
  )
  let resourceSuccesses = 0
  let resourceFailures = 0
  let resourceAttempts = 0
  for (const row of aggregates) {
    if (!resourceActionIds.has(row.actionId)) continue
    resourceSuccesses += row.successCount
    resourceFailures += row.failureCount
    resourceAttempts += row.totalCount
  }
  return {
    energyRemainingPct: Math.round(clamped * 100),
    energySpentPct: Math.round((1 - clamped) * 100),
    resourceSuccesses,
    resourceFailures,
    resourceAttempts,
  }
}

export function podium(summary: RunSummary, data: SimulationTelemetry | null, config: Configuration) {
  if (!summary.ended || summary.endReason === 'stopped') return []
  const report = data?.rankings
  if (config.runtime?.ruleset && !report?.ended) return []
  if (!report) {
    return summary.rows.filter(row => row.rank !== null && row.rank <= 3).map(row => ({
      id: row.agentId, name: row.name, color: row.color, rank: row.rank, tied: row.tied, mark: row.finishTime,
    }))
  }
  const participants = report.mode === 'teamObjective' ? report.teamRankings : report.rankings
  return participants.filter(row => row.rank !== null && row.rank <= 3).map(row => {
    const character = 'agentId' in row ? summary.rows.find(item => item.agentId === row.agentId) : null
    const team = 'teamId' in row ? config.runtime?.ruleset?.teams.find(item => item.id === row.teamId) : null
    const id = 'agentId' in row ? row.agentId : row.teamId
    const mark = report.mode === 'score' ? `${row.score} points`
      : report.mode === 'progress' ? `${Math.round(row.progress * 100)}% progress`
        : row.finishTick === null ? row.status : `Tick ${row.finishTick}`
    return { id, name: character?.name ?? team?.name ?? readable(id), color: character?.color ?? '#0e7665', rank: row.rank, tied: row.tied, mark }
  })
}
