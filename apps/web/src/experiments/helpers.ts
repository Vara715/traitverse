import type {
  ExperimentAggregate,
  RateMetric,
  RunRecord,
  RunStatus,
  StartAssignment,
  SummaryStats,
} from '../../../../packages/analytics/src/types'

export interface HistogramBin {
  readonly label: string
  readonly startTick: number
  readonly endTick: number
  readonly count: number
  readonly share: number
}

export interface WinRateDatum {
  readonly agentId: string
  readonly name: string
  readonly color: string
  readonly wins: number
  readonly ties: number
  readonly topTies: number
  readonly runsCompleted: number
  readonly winRatePct: number
  readonly errorRange: readonly [number, number]
  readonly lowerPct: number
  readonly upperPct: number
}

export interface FinishTickDatum {
  readonly agentId: string
  readonly name: string
  readonly color: string
  readonly mean: number
  readonly median: number | null
  readonly min: number | null
  readonly max: number | null
  readonly sd: number | null
  readonly n: number
  readonly errorRange: readonly [number, number]
  readonly lower: number | null
  readonly upper: number | null
}

export interface StartSlotDatum {
  readonly slotLabel: string
  readonly startIndex: number
  readonly runs: number
  readonly wins: number
  readonly winRatePct: number
  readonly errorRange: readonly [number, number]
  readonly finishTickMean: number | null
}

export interface ActionCategoryDatum {
  readonly category: string
  readonly count: number
  readonly sharePct: number
}

export interface ResourceRateDatum {
  readonly id: string
  readonly observedRuns: number
  readonly consumedRuns: number
  readonly ratePct: number
  readonly errorRange: readonly [number, number]
}

export function formatPct(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(digits)}%`
}

export function formatNum(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

export function formatRateCi(rate: RateMetric, digits = 1): string {
  if (rate.value === null) return `— (0/${rate.denominator})`
  const pct = formatPct(rate.value, digits)
  const low = formatPct(rate.lower, digits)
  const high = formatPct(rate.upper, digits)
  return `${pct} [${low}, ${high}] (${rate.numerator}/${rate.denominator})`
}

export function formatStatsCi(stats: SummaryStats, digits = 1): string {
  if (stats.mean === null) return `— (n=${stats.n})`
  const mean = formatNum(stats.mean, digits)
  if (stats.lower === null || stats.upper === null || stats.sd === null) {
    return `${mean} (n=${stats.n})`
  }
  return `${mean} ± ${formatNum(stats.sd, digits)} [${formatNum(stats.lower, digits)}, ${formatNum(stats.upper, digits)}] (n=${stats.n})`
}

export function confidenceLabel(confidence: number): string {
  return `${Math.round(confidence * 1000) / 10}%`
}

export function formatStartAssignments(assignments: readonly StartAssignment[]): string {
  return assignments
    .map(assignment => `L${assignment.startIndex}:${assignment.name}`)
    .join(' · ')
}

export function runStatusLabel(record: RunRecord): string {
  if (record.status === 'completed') return 'Completed'
  if (record.status === 'incomplete') return 'Incomplete'
  if (record.status === 'cancelled') return record.partial ? 'Cancelled (partial)' : 'Cancelled (queued)'
  return record.partial ? 'Failed (partial)' : 'Failed'
}

export function runStatusTone(status: RunStatus, partial: boolean): string {
  if (status === 'completed') return 'border-emerald-200 bg-emerald-50 text-emerald-900'
  if (status === 'incomplete') return 'border-amber-300 bg-amber-50 text-amber-950'
  if (status === 'cancelled') {
    return partial
      ? 'border-orange-300 bg-orange-50 text-orange-950'
      : 'border-stone-300 bg-stone-100 text-stone-700'
  }
  return 'border-rose-300 bg-rose-50 text-rose-950'
}

export function buildCompletionHistogram(completedRuns: readonly RunRecord[], maxBins = 8): HistogramBin[] {
  const ticks = completedRuns
    .map(run => run.terminalTick)
    .filter((tick): tick is number => tick !== null && Number.isFinite(tick))
  if (ticks.length === 0) return []

  let min = ticks[0]!
  let max = ticks[0]!
  for (const tick of ticks) {
    if (tick < min) min = tick
    if (tick > max) max = tick
  }
  if (min === max) {
    return [
      {
        label: String(min),
        startTick: min,
        endTick: max,
        count: ticks.length,
        share: 1,
      },
    ]
  }

  const binCount = Math.max(2, Math.min(maxBins, ticks.length))
  const width = (max - min) / binCount
  const counts = Array.from({ length: binCount }, () => 0)
  for (const tick of ticks) {
    const rawIndex = Math.floor((tick - min) / width)
    const index = Math.min(binCount - 1, Math.max(0, rawIndex))
    counts[index] = (counts[index] ?? 0) + 1
  }
  return counts.map((count, index) => {
    const startTick = Math.round(min + index * width)
    const endTick = Math.round(index === binCount - 1 ? max : min + (index + 1) * width)
    return {
      label: startTick === endTick ? String(startTick) : `${startTick}-${endTick}`,
      startTick,
      endTick,
      count,
      share: count / ticks.length,
    }
  })
}

export function buildWinRateData(aggregate: ExperimentAggregate): WinRateDatum[] {
  return [...aggregate.agents]
    .sort((a, b) => (b.wins !== a.wins ? b.wins - a.wins : a.agentId.localeCompare(b.agentId)))
    .map((agent) => {
      const val = (agent.winRate.value ?? 0) * 100
      const low = (agent.winRate.lower ?? 0) * 100
      const high = (agent.winRate.upper ?? 0) * 100
      return {
        agentId: agent.agentId,
        name: agent.name ?? agent.agentId,
        color: agent.color ?? '#0f766e',
        wins: agent.wins,
        ties: agent.ties,
        topTies: agent.topTieCount,
        runsCompleted: agent.runsCompleted,
        winRatePct: Number(val.toFixed(2)),
        lowerPct: Number(low.toFixed(2)),
        upperPct: Number(high.toFixed(2)),
        errorRange: [Math.max(0, val - low), Math.max(0, high - val)],
      }
    })
}

export function buildFinishTickData(aggregate: ExperimentAggregate): FinishTickDatum[] {
  return aggregate.agents
    .filter(agent => agent.finishTick.mean !== null)
    .sort((a, b) => (a.finishTick.mean ?? Number.POSITIVE_INFINITY) - (b.finishTick.mean ?? Number.POSITIVE_INFINITY))
    .map((agent) => {
      const mean = agent.finishTick.mean ?? 0
      const lower = agent.finishTick.lower
      const upper = agent.finishTick.upper
      return {
        agentId: agent.agentId,
        name: agent.name ?? agent.agentId,
        color: agent.color ?? '#0f766e',
        mean: Number(mean.toFixed(2)),
        median: agent.finishTick.median,
        min: agent.finishTick.min,
        max: agent.finishTick.max,
        sd: agent.finishTick.sd,
        n: agent.finishTick.n,
        lower,
        upper,
        errorRange:
          lower !== null && upper !== null
            ? [Math.max(0, mean - lower), Math.max(0, upper - mean)]
            : [0, 0],
      }
    })
}

export function buildStartSlotData(aggregate: ExperimentAggregate): StartSlotDatum[] {
  return aggregate.startSlots.map((slot) => {
    const val = (slot.winRate.value ?? 0) * 100
    const low = (slot.winRate.lower ?? 0) * 100
    const high = (slot.winRate.upper ?? 0) * 100
    return {
      slotLabel: `L${slot.startIndex}`,
      startIndex: slot.startIndex,
      runs: slot.runs,
      wins: slot.wins,
      winRatePct: Number(val.toFixed(2)),
      errorRange: [Math.max(0, val - low), Math.max(0, high - val)],
      finishTickMean: slot.finishTick.mean !== null ? Number(slot.finishTick.mean.toFixed(2)) : null,
    }
  })
}

export function buildActionCategoryData(aggregate: ExperimentAggregate): ActionCategoryDatum[] {
  const entries = Object.entries(aggregate.actions.categoryCounts)
  return entries
    .map(([category, count]) => ({
      category,
      count,
      sharePct:
        aggregate.actions.totalSelections > 0
          ? Number(((count / aggregate.actions.totalSelections) * 100).toFixed(2))
          : 0,
    }))
    .filter(entry => entry.count > 0 || entry.category === 'move' || entry.category === 'resource' || entry.category === 'rest')
}

export function buildResourceRateData(aggregate: ExperimentAggregate): ResourceRateDatum[] {
  return aggregate.resources.byResource.map((row) => {
    const val = (row.consumptionRate.value ?? 0) * 100
    const low = (row.consumptionRate.lower ?? 0) * 100
    const high = (row.consumptionRate.upper ?? 0) * 100
    return {
      id: row.id,
      observedRuns: row.observedRuns,
      consumedRuns: row.consumedRuns,
      ratePct: Number(val.toFixed(2)),
      errorRange: [Math.max(0, val - low), Math.max(0, high - val)],
    }
  })
}
