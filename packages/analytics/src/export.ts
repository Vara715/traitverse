import { aggregateExperiment } from './aggregate'
import type {
  ActionCategoryCounts,
  ExperimentAggregate,
  ExperimentBatchResult,
  ExperimentExportOptions,
  RunRecord,
} from './types'

export interface CsvOptions {
  readonly includeIncomplete?: boolean
  readonly includeCancelled?: boolean
  readonly includeFailed?: boolean
  readonly includePartial?: boolean
}

export interface ExperimentJsonExport {
  readonly exportVersion: 1
  readonly kind: 'traitverse.experiment-json'
  readonly generatedAt: string
  readonly metadata: {
    readonly scenario: { readonly id: string; readonly name: string }
    readonly seeds: readonly number[]
    readonly rotations: readonly number[]
    readonly plannedRuns: number
    readonly totalRecords: number
    readonly completedRecords: number
    readonly incompleteRecords: number
    readonly partialRecords: number
    readonly cancelledRecords: number
    readonly failedRecords: number
    readonly denominators: ExperimentAggregate['denominators']
    readonly uncertainty: {
      readonly confidence: number
      readonly proportions: string
      readonly means: string
      readonly denominatorPolicy: string
    }
  }
  readonly aggregate: Omit<ExperimentAggregate, 'runs'>
  readonly records: readonly RunRecord[]
  readonly incompleteRuns: readonly RunRecord[]
  readonly partialRuns: readonly RunRecord[]
  readonly cancelledRuns: readonly RunRecord[]
  readonly failedRuns: readonly RunRecord[]
  readonly sections: {
    readonly completed: { readonly count: number; readonly records: readonly RunRecord[] }
    readonly incomplete: { readonly count: number; readonly records: readonly RunRecord[] }
    readonly partial: { readonly count: number; readonly records: readonly RunRecord[] }
    readonly cancelled: { readonly count: number; readonly records: readonly RunRecord[] }
    readonly failed: { readonly count: number; readonly records: readonly RunRecord[] }
  }
}

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text: string
  if (typeof value === 'string') text = value
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') text = String(value)
  else {
    try {
      text = JSON.stringify(value) ?? ''
    } catch {
      text = String(value)
    }
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function csvRow(values: readonly unknown[]): string {
  return values.map(csvCell).join(',')
}

function selectRuns(records: readonly RunRecord[], options: CsvOptions): RunRecord[] {
  const hasFilters =
    options.includeIncomplete === true ||
    options.includeCancelled === true ||
    options.includeFailed === true ||
    options.includePartial === true
  return records.filter(record => {
    if (record.status === 'completed') return true
    if (!hasFilters) return false
    if (record.status === 'incomplete' && options.includeIncomplete === true) return true
    if (record.status === 'cancelled' && options.includeCancelled === true) return true
    if (record.status === 'failed' && options.includeFailed === true) return true
    if (record.partial && options.includePartial === true) return true
    return false
  })
}

function formatAssignments(record: RunRecord): string {
  return record.startAssignments
    .map(
      assignment =>
        `${assignment.agentId}@${assignment.startIndex}:${assignment.position.x},${assignment.position.y}`,
    )
    .join('|')
}

function formatWinners(record: RunRecord): string {
  return record.winners.join('|')
}

function formatTieGroups(record: RunRecord): string {
  return record.tieGroups
    .map(group => `${group.finishTick}@${group.rank}:${group.agentIds.join('+')}`)
    .join('|')
}

function formatFinishTicks(record: RunRecord): string {
  return Object.entries(record.finishTicks)
    .map(([agentId, tick]) => `${agentId}:${tick === null ? '' : tick}`)
    .join('|')
}

function formatRanks(record: RunRecord): string {
  return Object.entries(record.rankByAgent)
    .map(([agentId, rank]) => `${agentId}:${rank === null ? '' : rank}`)
    .join('|')
}

function formatAgentStatuses(record: RunRecord): string {
  return record.agents.map(agent => `${agent.agentId}:${agent.status}`).join('|')
}

const RUN_CSV_HEADER = [
  'run_id',
  'record_id',
  'index',
  'seed',
  'rotation',
  'status',
  'end_reason',
  'started',
  'terminal',
  'partial',
  'completed',
  'incomplete',
  'cancelled',
  'failed',
  'ticks_simulated',
  'terminal_tick',
  'duration_ms',
  'cancelled_at_tick',
  'scenario_id',
  'scenario_name',
  'tick_limit',
  'finished_count',
  'dnf_count',
  'active_count',
  'not_started_count',
  'winners',
  'winner_count',
  'top_tie',
  'tie_groups',
  'start_assignments',
  'finish_ticks',
  'ranks',
  'agent_statuses',
  'first_goal_tick',
  'last_goal_tick',
  'progress_final_mean',
  'progress_area_mean',
  'energy_final_mean',
  'energy_final_min',
  'energy_min_across_agents',
  'energy_delta_mean',
  'finish_rate',
  'decisions',
  'selections',
  'null_selections',
  'selection_rate',
  'resource_actions',
  'move_actions',
  'rest_actions',
  'wait_actions',
  'switch_actions',
  'puzzle_actions',
  'interact_actions',
  'other_actions',
  'report_observations',
  'alliance_unique_pairs',
  'resources_total',
  'resources_consumed',
  'resources_observed',
  'event_count',
  'error',
] as const

function runRow(record: RunRecord): unknown[] {
  const eventCount = Object.values(record.eventCounts).reduce((sum, count) => sum + count, 0)
  return [
    record.runId,
    record.id,
    record.index,
    record.seed,
    record.rotation,
    record.status,
    record.endReason,
    record.started,
    record.terminal,
    record.partial,
    record.completed,
    record.incomplete,
    record.cancelled,
    record.failed,
    record.ticksSimulated,
    record.terminalTick,
    record.durationMs,
    record.cancelledAtTick,
    record.scenario.id,
    record.scenario.name,
    record.scenario.tickLimit,
    record.finishedCount,
    record.dnfCount,
    record.activeCount,
    record.notStartedCount,
    formatWinners(record),
    record.winners.length,
    record.topTie,
    formatTieGroups(record),
    formatAssignments(record),
    formatFinishTicks(record),
    formatRanks(record),
    formatAgentStatuses(record),
    record.firstGoalTick,
    record.lastGoalTick,
    record.metrics.progressFinalMean,
    record.metrics.progressAreaMean,
    record.metrics.energyFinalMean,
    record.metrics.energyFinalMin,
    record.metrics.energyMinAcrossAgents,
    record.metrics.energyDeltaMean,
    record.metrics.finishRate,
    record.actions.decisions,
    record.actions.selections,
    record.actions.nullSelections,
    record.actions.selectionRate,
    record.actions.resourceActions,
    record.actions.moveActions,
    record.actions.restActions,
    record.actions.waitActions,
    record.actions.switchActions,
    record.actions.puzzleActions,
    record.actions.interactActions,
    record.actions.otherActions,
    record.alliances.reportObservations,
    record.alliances.uniquePairs,
    record.metrics.resourcesTotal,
    record.metrics.resourcesConsumed,
    record.metrics.resourcesObserved,
    eventCount,
    record.error,
  ]
}

export function runsToCsv(records: readonly RunRecord[], options: CsvOptions = {}): string {
  const selected = selectRuns(records, options)
  const lines = [RUN_CSV_HEADER.join(',')]
  for (const record of selected) lines.push(csvRow(runRow(record)))
  return `${lines.join('\n')}\n`
}

const AGENT_CSV_HEADER = [
  'run_id',
  'index',
  'seed',
  'rotation',
  'run_status',
  'end_reason',
  'terminal',
  'partial',
  'cancelled',
  'failed',
  'scenario_id',
  'agent_id',
  'template_id',
  'agent_name',
  'agent_status',
  'start_index',
  'finish_tick',
  'rank',
  'tied',
  'winner',
  'energy_final',
  'energy_min',
  'energy_mean',
  'energy_delta',
  'progress_final',
  'progress_area',
  'distance_traveled',
  'decisions',
  'selections',
  'null_selections',
  'resource_actions',
  'action_counts',
  'category_counts',
  'reports_given',
  'reports_received',
  'run_terminal_tick',
  'ticks_simulated',
  'error',
] as const

function formatActionCounts(counts: Readonly<Record<string, number>>): string {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([id, count]) => `${id}:${count}`)
    .join('|')
}

function formatCategoryCounts(counts: ActionCategoryCounts): string {
  return Object.entries(counts)
    .map(([category, count]) => `${category}:${count}`)
    .join('|')
}

export function agentMetricsToCsv(records: readonly RunRecord[], options: CsvOptions = {}): string {
  const selected = selectRuns(records, options)
  const lines = [AGENT_CSV_HEADER.join(',')]
  for (const record of selected) {
    for (const agent of record.agents) {
      lines.push(
        csvRow([
          record.runId,
          record.index,
          record.seed,
          record.rotation,
          record.status,
          record.endReason,
          record.terminal,
          record.partial,
          record.cancelled,
          record.failed,
          record.scenario.id,
          agent.agentId,
          agent.templateId,
          agent.name,
          agent.status,
          agent.startIndex,
          agent.finishTick,
          agent.rank,
          agent.tied,
          agent.rank === 1,
          agent.energyFinal,
          agent.energyMin,
          agent.energyMean,
          agent.energyDelta,
          agent.progressFinal,
          agent.progressArea,
          agent.distanceTraveled,
          agent.decisions,
          agent.selections,
          agent.nullSelections,
          agent.resourceActions,
          formatActionCounts(agent.actionCounts),
          formatCategoryCounts(agent.categoryCounts),
          record.alliances.givenByAgent[agent.agentId] ?? 0,
          record.alliances.receivedByAgent[agent.agentId] ?? 0,
          record.terminalTick,
          record.ticksSimulated,
          record.error,
        ]),
      )
    }
  }
  return `${lines.join('\n')}\n`
}

function isRecordList(input: unknown): input is readonly RunRecord[] {
  return Array.isArray(input)
}

function hasAggregate(input: unknown): input is ExperimentAggregate {
  return typeof input === 'object' && input !== null && 'agents' in input && 'runs' in input && 'rates' in input
}

function extractRecordsAndMeta(input: ExperimentAggregate | ExperimentBatchResult | readonly RunRecord[]): {
  records: readonly RunRecord[]
  aggregate: ExperimentAggregate
  planned: number
} {
  if (isRecordList(input)) {
    const aggregate = aggregateExperiment(input)
    return { records: input, aggregate, planned: aggregate.counts.planned }
  }
  if (hasAggregate(input)) {
    return { records: input.runs, aggregate: input, planned: input.counts.planned }
  }
  const batch = input as ExperimentBatchResult
  return { records: batch.records, aggregate: batch.aggregate, planned: batch.plan.runCount }
}

export function experimentToCsv(
  input: ExperimentAggregate | ExperimentBatchResult | readonly RunRecord[],
  options: ExperimentExportOptions = {},
): string {
  const { records } = extractRecordsAndMeta(input)
  return runsToCsv(records, options)
}

export const exportExperimentCsv = experimentToCsv
export const exportRunsCsv = runsToCsv
export const runsCsv = runsToCsv
export const exportAgentsCsv = agentMetricsToCsv
export const agentsCsv = agentMetricsToCsv

const AGENT_SUMMARY_CSV_HEADER = [
  'agent_id',
  'agent_name',
  'runs_started',
  'runs_terminal',
  'runs_completed',
  'finishes',
  'dnf',
  'dnf_rate',
  'dnf_rate_lower',
  'dnf_rate_upper',
  'dnf_denominator',
  'wins',
  'win_rate',
  'win_rate_lower',
  'win_rate_upper',
  'win_rate_denominator',
  'ties',
  'top_ties',
  'finish_tick_n',
  'finish_tick_mean',
  'finish_tick_median',
  'finish_tick_min',
  'finish_tick_max',
  'finish_tick_sd',
  'finish_tick_ci_lower',
  'finish_tick_ci_upper',
  'progress_final_mean',
  'progress_area_mean',
  'energy_final_mean',
  'energy_min_mean',
  'energy_delta_mean',
  'resource_actions_mean',
  'decisions',
  'selections',
  'null_selections',
  'reports_given',
  'reports_received',
  'confidence',
] as const

export function agentAggregatesToCsv(aggregate: ExperimentAggregate): string {
  const lines = [AGENT_SUMMARY_CSV_HEADER.join(',')]
  for (const agent of aggregate.agents) {
    lines.push(
      csvRow([
        agent.agentId,
        agent.name,
        agent.runsStarted,
        agent.runsTerminal,
        agent.runsCompleted,
        agent.finishes,
        agent.dnf,
        agent.dnfRate.value,
        agent.dnfRate.lower,
        agent.dnfRate.upper,
        agent.dnfRate.denominator,
        agent.wins,
        agent.winRate.value,
        agent.winRate.lower,
        agent.winRate.upper,
        agent.winRate.denominator,
        agent.ties,
        agent.topTieCount,
        agent.finishTick.n,
        agent.finishTick.mean,
        agent.finishTick.median,
        agent.finishTick.min,
        agent.finishTick.max,
        agent.finishTick.sd,
        agent.finishTick.lower,
        agent.finishTick.upper,
        agent.progressFinal.mean,
        agent.progressArea.mean,
        agent.energyFinal.mean,
        agent.energyMin.mean,
        agent.energyDelta.mean,
        agent.resourceActions.mean,
        agent.decisions,
        agent.selections,
        agent.nullSelections,
        agent.reportsGiven,
        agent.reportsReceived,
        agent.winRate.confidence,
      ]),
    )
  }
  return `${lines.join('\n')}\n`
}

export const exportAgentAggregatesCsv = agentAggregatesToCsv

export interface JsonExportOptions extends ExperimentExportOptions {
  readonly confidence?: number
}

export function buildExperimentJsonExport(
  input: ExperimentAggregate | ExperimentBatchResult | readonly RunRecord[],
  options: JsonExportOptions = {},
): ExperimentJsonExport {
  const { records, aggregate: originalAggregate } = extractRecordsAndMeta(input)
  const completedRuns = records.filter(record => record.status === 'completed')
  const incompleteRuns = records.filter(record => record.status === 'incomplete')
  const partialRuns = records.filter(record => record.partial)
  const cancelledRuns = records.filter(record => record.status === 'cancelled')
  const failedRuns = records.filter(record => record.status === 'failed')
  const confidence = options.confidence ?? originalAggregate.rates.completed.confidence
  const confidencePct = `${Math.round(confidence * 1000) / 10}%`
  const completedAggregate = aggregateExperiment(completedRuns, {
    planned: completedRuns.length,
    confidence,
    generatedAtMs: options.generatedAt ? Date.parse(options.generatedAt) || Date.now() : Date.now(),
  })
  const { runs: _runs, ...aggregateWithoutRuns } = completedAggregate
  void _runs
  const seeds = [...new Set(records.map(record => record.seed))]
  const rotations = [...new Set(records.map(record => record.rotation))].sort((a, b) => a - b)
  const firstRecord = records[0]
  return {
    exportVersion: 1,
    kind: 'traitverse.experiment-json',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    metadata: {
      scenario: {
        id: firstRecord?.scenario.id ?? 'unknown',
        name: firstRecord?.scenario.name ?? 'Unknown scenario',
      },
      seeds,
      rotations,
      plannedRuns: originalAggregate.counts.planned,
      totalRecords: records.length,
      completedRecords: completedRuns.length,
      incompleteRecords: incompleteRuns.length,
      partialRecords: partialRuns.length,
      cancelledRecords: cancelledRuns.length,
      failedRecords: failedRuns.length,
      denominators: {
        completed: 'completed runs (status = completed)',
        terminal: 'terminal runs (status = completed or incomplete)',
        planned: 'planned runs',
        terminalRuns: completedAggregate.denominators.terminalRuns,
        completedRuns: completedRuns.length,
        incompleteRuns: incompleteRuns.length,
        cancelledRuns: cancelledRuns.length,
        failedRuns: failedRuns.length,
      },
      uncertainty: {
        confidence,
        proportions: `${confidencePct} Wilson score interval`,
        means: `${confidencePct} normal-approximation interval using sample standard deviation (n - 1); null for n < 2`,
        denominatorPolicy:
          'Completed-only metrics use completed runs; JSON metadata retains labelled counts for excluded runs.',
      },
    },
    aggregate: aggregateWithoutRuns,
    records: completedRuns,
    incompleteRuns,
    partialRuns,
    cancelledRuns,
    failedRuns,
    sections: {
      completed: { count: completedRuns.length, records: completedRuns },
      incomplete: { count: incompleteRuns.length, records: incompleteRuns },
      partial: { count: partialRuns.length, records: partialRuns },
      cancelled: { count: cancelledRuns.length, records: cancelledRuns },
      failed: { count: failedRuns.length, records: failedRuns },
    },
  }
}

export const createExperimentJsonExport = buildExperimentJsonExport
export const exportExperimentJsonObject = buildExperimentJsonExport

export function experimentToJson(
  input: ExperimentAggregate | ExperimentBatchResult | readonly RunRecord[],
  options: JsonExportOptions = {},
): string {
  return JSON.stringify(buildExperimentJsonExport(input, options), null, 2)
}

export const exportExperimentJson = experimentToJson
