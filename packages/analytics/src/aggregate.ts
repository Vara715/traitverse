import type {
  ActionAggregate,
  ActionCategory,
  ActionCategoryCounts,
  AgentAggregate,
  AgentRunMetrics,
  AlliancePairAggregate,
  BucketAggregate,
  EvolutionPoint,
  ExperimentAggregate,
  MetricEvolution,
  RateMetric,
  RunRecord,
  RunStatus,
  StartSlotAggregate,
  SummaryStats,
} from './types'
import { safeRatio, summarize, wilsonInterval } from './uncertainty'

type MutableCategoryCounts = { -readonly [K in keyof ActionCategoryCounts]: ActionCategoryCounts[K] }

const CATEGORY_KEYS: readonly ActionCategory[] = [
  'move',
  'wait',
  'rest',
  'resource',
  'puzzle',
  'switch',
  'interact',
  'other',
]

export interface AggregateOptions {
  readonly planned?: number
  readonly generatedAtMs?: number
  readonly confidence?: number
}

export type AggregateInput =
  | readonly RunRecord[]
  | {
      readonly records: readonly RunRecord[]
      readonly planned?: number
      readonly plan?: { readonly runCount: number }
    }

function extractInput(input: AggregateInput, options: AggregateOptions): {
  records: readonly RunRecord[]
  planned: number
  confidence: number
} {
  if (Array.isArray(input)) {
    const records = input as readonly RunRecord[]
    return { records, planned: options.planned ?? records.length, confidence: options.confidence ?? 0.95 }
  }
  const object = input as {
    readonly records: readonly RunRecord[]
    readonly planned?: number
    readonly plan?: { readonly runCount: number }
  }
  return {
    records: object.records,
    planned: options.planned ?? object.planned ?? object.plan?.runCount ?? object.records.length,
    confidence: options.confidence ?? 0.95,
  }
}

function makeRate(numerator: number, denominator: number, denominatorName: string, confidence: number): RateMetric {
  return wilsonInterval(numerator, denominator, confidence, denominatorName)
}

function finiteValues(values: readonly (number | null)[]): number[] {
  return values.filter((value): value is number => value !== null && Number.isFinite(value))
}

function emptyMutableCategories(): MutableCategoryCounts {
  return {
    move: 0,
    wait: 0,
    rest: 0,
    resource: 0,
    puzzle: 0,
    switch: 0,
    interact: 0,
    other: 0,
  }
}

function addCategoryCounts(target: MutableCategoryCounts, source: ActionCategoryCounts): void {
  for (const key of CATEGORY_KEYS) target[key] += source[key]
}

function summarizeOptional(values: readonly (number | null)[], confidence: number): SummaryStats {
  return summarize(finiteValues(values), confidence)
}

export function aggregateExperiment(input: AggregateInput, options: AggregateOptions = {}): ExperimentAggregate {
  const extracted = extractInput(input, options)
  const { records, confidence } = extracted
  const planned = Math.max(options.planned ?? 0, records.length, extracted.planned)
  const generatedAtMs = options.generatedAtMs ?? Date.now()

  const terminalRuns = records.filter(record => record.terminal)
  const completedRuns = records.filter(record => record.status === 'completed')
  const incompleteRuns = records.filter(record => record.status === 'incomplete')
  const cancelledRuns = records.filter(record => record.status === 'cancelled')
  const failedRuns = records.filter(record => record.status === 'failed')
  const partialRuns = records.filter(record => record.partial)
  const startedRuns = records.filter(record => record.started || record.terminal)

  const statusBreakdown: Record<RunStatus, number> = {
    completed: completedRuns.length,
    incomplete: incompleteRuns.length,
    cancelled: cancelledRuns.length,
    failed: failedRuns.length,
  }
  const endReasonBreakdown: Record<string, number> = {}
  for (const record of records) {
    const key = record.endReason ?? (record.failed ? 'failed' : record.partial || record.cancelled ? 'cancelled' : 'none')
    endReasonBreakdown[key] = (endReasonBreakdown[key] ?? 0) + 1
  }

  const rates = {
    started: makeRate(startedRuns.length, planned, 'planned runs', confidence),
    terminal: makeRate(terminalRuns.length, planned, 'planned runs', confidence),
    completed: makeRate(completedRuns.length, planned, 'planned runs', confidence),
    incomplete: makeRate(incompleteRuns.length, planned, 'planned runs', confidence),
    cancelled: makeRate(cancelledRuns.length, planned, 'planned runs', confidence),
    failed: makeRate(failedRuns.length, planned, 'planned runs', confidence),
    partial: makeRate(partialRuns.length, planned, 'planned runs', confidence),
  }

  const agentInfo = new Map<string, { name: string | null; color: string | null }>()
  for (const record of records) {
    for (const agent of record.agents) {
      const previous = agentInfo.get(agent.agentId)
      if (!previous) agentInfo.set(agent.agentId, { name: agent.name, color: agent.color })
      else if (previous.name === null || previous.color === null) {
        agentInfo.set(agent.agentId, {
          name: previous.name ?? agent.name,
          color: previous.color ?? agent.color,
        })
      }
    }
  }
  const terminalAgentRecords: { record: RunRecord; agent: AgentRunMetrics }[] = []
  for (const record of terminalRuns) {
    for (const agent of record.agents) terminalAgentRecords.push({ record, agent })
  }
  const allAgentRecords: { record: RunRecord; agent: AgentRunMetrics }[] = []
  for (const record of records) {
    for (const agent of record.agents) allAgentRecords.push({ record, agent })
  }

  const winnerRows = new Map<string, { wins: number; topTies: number; ties: number }>()
  for (const agentId of agentInfo.keys()) winnerRows.set(agentId, { wins: 0, topTies: 0, ties: 0 })
  for (const record of completedRuns) {
    for (const agent of record.agents) {
      let row = winnerRows.get(agent.agentId)
      if (!row) {
        row = { wins: 0, topTies: 0, ties: 0 }
        winnerRows.set(agent.agentId, row)
      }
      if (agent.rank === 1) row.wins += 1
      if (agent.rank === 1 && record.topTie) row.topTies += 1
      if (agent.tied) row.ties += 1
    }
  }
  const winners = [...winnerRows.entries()]
    .map(([agentId, row]) => ({
      agentId,
      wins: row.wins,
      winRate: makeRate(row.wins, completedRuns.length, 'completed runs', confidence),
      topTies: row.topTies,
      ties: row.ties,
    }))
    .sort((a, b) => (b.wins !== a.wins ? b.wins - a.wins : a.agentId.localeCompare(b.agentId)))

  const completedSlotCount = completedRuns.reduce((sum, run) => sum + run.agents.length, 0)
  const completedFinishedCount = completedRuns.reduce((sum, run) => sum + run.finishedCount, 0)
  const terminalDnfCount = terminalRuns.reduce((sum, run) => sum + run.dnfCount, 0)
  const completedTerminalTicks = finiteValues(completedRuns.map(run => run.terminalTick))

  const agentAggregates: AgentAggregate[] = [...agentInfo.entries()].map(([agentId, info]) => {
    const started = allAgentRecords.filter(entry => entry.agent.agentId === agentId && entry.agent.status !== 'notStarted')
    const terminal = terminalAgentRecords.filter(entry => entry.agent.agentId === agentId)
    const completed = terminal.filter(entry => entry.record.status === 'completed')
    const agentFinishes = terminal.filter(entry => entry.agent.status === 'finished')
    const agentDnf = terminal.filter(entry => entry.agent.status === 'dnf')
    const row = winnerRows.get(agentId) ?? { wins: 0, topTies: 0, ties: 0 }
    const actionCounts: Record<string, number> = {}
    const categories = emptyMutableCategories()
    const reportsGiven: number[] = []
    const reportsReceived: number[] = []
    let decisions = 0
    let selections = 0
    let nullSelections = 0
    let resourceActions: number[] = []
    for (const { record, agent } of terminal) {
      for (const [actionId, count] of Object.entries(agent.actionCounts)) {
        actionCounts[actionId] = (actionCounts[actionId] ?? 0) + count
      }
      addCategoryCounts(categories, agent.categoryCounts)
      decisions += agent.decisions
      selections += agent.selections
      nullSelections += agent.nullSelections
      resourceActions.push(agent.resourceActions)
      reportsGiven.push(record.alliances.givenByAgent[agentId] ?? 0)
      reportsReceived.push(record.alliances.receivedByAgent[agentId] ?? 0)
    }
    const actionRates: Record<string, number> = {}
    for (const [actionId, count] of Object.entries(actionCounts)) {
      actionRates[actionId] = selections > 0 ? count / selections : 0
    }
    const agentStartCount = started.length
    const terminalCount = terminal.length
    const completedCount = completed.length
    const wins = row.wins
    const topTieCount = row.topTies
    const ties = row.ties
    const finishTickValues = finiteValues(agentFinishes.map(entry => entry.agent.finishTick))
    const completionTimeValues = finiteValues(
      agentFinishes.map(entry => (entry.record.status === 'completed' ? entry.record.terminalTick : null)),
    )
    return {
      agentId,
      name: info.name,
      color: info.color,
      runsStarted: agentStartCount,
      runsTerminal: terminalCount,
      runsCompleted: completedCount,
      finishes: agentFinishes.length,
      dnf: agentDnf.length,
      dnfRate: makeRate(agentDnf.length, terminalCount, 'terminal runs containing this agent', confidence),
      wins,
      winRate: makeRate(wins, completedCount, 'completed runs containing this agent', confidence),
      ties,
      topTieCount,
      finishTick: summarize(finishTickValues, confidence),
      rank: summarize(finiteValues(completed.map(entry => entry.agent.rank)), confidence),
      completionTime: summarize(completionTimeValues, confidence),
      progressFinal: summarizeOptional(terminal.map(entry => entry.agent.progressFinal), confidence),
      progressArea: summarizeOptional(terminal.map(entry => entry.agent.progressArea), confidence),
      energyFinal: summarizeOptional(terminal.map(entry => entry.agent.energyFinal), confidence),
      energyMin: summarizeOptional(terminal.map(entry => entry.agent.energyMin), confidence),
      energyDelta: summarizeOptional(terminal.map(entry => entry.agent.energyDelta), confidence),
      resourceActions: summarize(resourceActions, confidence),
      actionCounts,
      categoryCounts: categories,
      actionRates,
      decisions,
      selections,
      nullSelections,
      reportsGiven: reportsGiven.reduce((sum, value) => sum + value, 0),
      reportsReceived: reportsReceived.reduce((sum, value) => sum + value, 0),
    }
  })

  const terminalMetrics = terminalRuns.map(run => run.metrics)
  const completedMetrics = completedRuns.map(run => run.metrics)
  const completedActions = completedRuns.map(run => run.actions)
  const completedTrajectory = completedRuns.map(run => run.trajectory)

  const progress = {
    progressFinalMeanOverCompleted: summarizeOptional(completedMetrics.map(metric => metric.progressFinalMean), confidence),
    progressFinal: summarizeOptional(terminalMetrics.map(metric => metric.progressFinalMean), confidence),
    progressArea: summarizeOptional(terminalMetrics.map(metric => metric.progressAreaMean), confidence),
    energyFinal: summarizeOptional(terminalMetrics.map(metric => metric.energyFinalMean), confidence),
    energyMin: summarizeOptional(terminalMetrics.map(metric => metric.energyMinAcrossAgents), confidence),
    energyDelta: summarizeOptional(terminalMetrics.map(metric => metric.energyDeltaMean), confidence),
    resourceActions: summarize(finiteValues(terminalRuns.map(run => run.actions.resourceActions)), confidence),
    decisionsPerRun: summarize(finiteValues(terminalRuns.map(run => run.actions.decisions)), confidence),
    actionsPerRun: summarize(finiteValues(terminalRuns.map(run => run.actions.selections)), confidence),
    resourcesConsumed: summarizeOptional(
      terminalRuns
        .filter(run => run.metrics.resourcesObserved > 0)
        .map(run => run.metrics.resourcesConsumed),
      confidence,
    ),
  }

  const catalogMap = new Map<
    string,
    { name: string | null; category: ActionCategory; count: number; agentCounts: Record<string, number> }
  >()
  const ensureCatalog = (record: RunRecord, actionId: string, name: string | null, category?: ActionCategory): void => {
    if (catalogMap.has(actionId)) return
    let resolved = category
    if (!resolved) {
      const entry = record.actionCatalog.find(item => item.id === actionId)
      resolved = entry?.category ?? 'other'
      name = name ?? entry?.name ?? null
    }
    catalogMap.set(actionId, { name, category: resolved, count: 0, agentCounts: {} })
  }
  for (const record of records) {
    for (const entry of record.actionCatalog) ensureCatalog(record, entry.id, entry.name, entry.category)
  }
  const aggregateActionCounts: Record<string, number> = {}
  for (const actionId of catalogMap.keys()) aggregateActionCounts[actionId] = 0
  const categoryCounts = emptyMutableCategories()
  let totalDecisions = 0
  let totalSelections = 0
  let totalNullSelections = 0
  let positiveSocialSelections = 0
  let socialUtilitySum = 0
  for (const run of terminalRuns) {
    totalDecisions += run.actions.decisions
    totalSelections += run.actions.selections
    totalNullSelections += run.actions.nullSelections
    positiveSocialSelections += run.actions.positiveSocialSelections
    socialUtilitySum += run.actions.socialUtilitySum
    addCategoryCounts(categoryCounts, run.categoryCounts)
    for (const [actionId, count] of Object.entries(run.actionCounts)) {
      if (!catalogMap.has(actionId)) ensureCatalog(run, actionId, null)
      aggregateActionCounts[actionId] = (aggregateActionCounts[actionId] ?? 0) + count
      const catalogEntry = catalogMap.get(actionId)
      if (catalogEntry) catalogEntry.count += count
    }
    for (const agent of run.agents) {
      for (const [actionId, count] of Object.entries(agent.actionCounts)) {
        if (!catalogMap.has(actionId)) ensureCatalog(run, actionId, null)
        const catalogEntry = catalogMap.get(actionId)
        if (catalogEntry) catalogEntry.agentCounts[agent.agentId] = (catalogEntry.agentCounts[agent.agentId] ?? 0) + count
      }
    }
  }
  const actionAggregates: ActionAggregate[] = [...catalogMap.entries()]
    .map(([actionId, entry]) => ({
      actionId,
      name: entry.name,
      category: entry.category,
      count: entry.count,
      terminalRuns: terminalRuns.length,
      meanPerRun: terminalRuns.length > 0 ? entry.count / terminalRuns.length : 0,
      share: totalSelections > 0 ? entry.count / totalSelections : 0,
      agentCounts: entry.agentCounts,
    }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.actionId.localeCompare(b.actionId)))
  const categoryShares = emptyMutableCategories()
  for (const key of CATEGORY_KEYS) {
    categoryShares[key] = totalSelections > 0 ? categoryCounts[key] / totalSelections : 0
  }
  const actionsSection = {
    terminalRuns: terminalRuns.length,
    totalDecisions,
    totalSelections,
    totalNullSelections,
    selectionRate: safeRatio(totalSelections, totalDecisions),
    catalog: actionAggregates,
    counts: aggregateActionCounts,
    categoryCounts,
    categoryShares,
    utility: {
      selectedUtilityMean: summarizeOptional(terminalRuns.map(run => run.actions.selectedUtilityMean), confidence),
      feasibleAlternativesMean: summarize(finiteValues(terminalRuns.map(run => run.actions.feasibleAlternatives)), confidence),
      positiveSocialSelections,
      socialUtilitySum,
    },
  }

  const resourceRows = new Map<string, { observedRuns: number; consumedRuns: number }>()
  let totalResources = 0
  let resourcesConsumed = 0
  let resourceObservations = 0
  for (const run of terminalRuns) {
    totalResources += run.metrics.resourcesTotal
    resourcesConsumed += run.metrics.resourcesConsumed
    resourceObservations += run.metrics.resourcesObserved
    for (const resource of run.resources) {
      let row = resourceRows.get(resource.id)
      if (!row) {
        row = { observedRuns: 0, consumedRuns: 0 }
        resourceRows.set(resource.id, row)
      }
      if (resource.observed) row.observedRuns += 1
      if (resource.consumed === true) row.consumedRuns += 1
    }
  }
  const resourcesSection = {
    runsObserved: terminalRuns.filter(run => run.metrics.resourcesObserved > 0).length,
    totalResources,
    consumed: resourcesConsumed,
    consumptionRate: makeRate(
      resourcesConsumed,
      resourceObservations,
      'observed resource instances in terminal runs',
      confidence,
    ),
    byResource: [...resourceRows.entries()]
      .map(([id, row]) => ({
        id,
        observedRuns: row.observedRuns,
        consumedRuns: row.consumedRuns,
        consumptionRate: makeRate(
          row.consumedRuns,
          row.observedRuns,
          `terminal runs observing resource ${id}`,
          confidence,
        ),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  }

  const reportRunCount = terminalRuns.filter(run => run.alliances.reportObservations > 0).length
  const totalReports = terminalRuns.reduce((sum, run) => sum + run.alliances.reportObservations, 0)
  const edgeAggregates = new Map<
    string,
    {
      from: string
      to: string
      count: number
      runsWithReport: number
      firstTicks: number[]
      lastTicks: number[]
    }
  >()
  for (const run of terminalRuns) {
    for (const edge of run.alliances.edges) {
      const key = `${edge.from}\u0000${edge.to}`
      let row = edgeAggregates.get(key)
      if (!row) {
        row = {
          from: edge.from,
          to: edge.to,
          count: 0,
          runsWithReport: 0,
          firstTicks: [],
          lastTicks: [],
        }
        edgeAggregates.set(key, row)
      }
      row.count += edge.count
      row.runsWithReport += 1
      row.firstTicks.push(edge.firstTick)
      row.lastTicks.push(edge.lastTick)
    }
  }
  const allianceEdges: AlliancePairAggregate[] = [...edgeAggregates.values()]
    .map(row => ({
      from: row.from,
      to: row.to,
      count: row.count,
      runsWithReport: row.runsWithReport,
      firstTick: summarize(row.firstTicks, confidence),
      lastTick: summarize(row.lastTicks, confidence),
    }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.from.localeCompare(b.from) || a.to.localeCompare(b.to)))
  const alliancesSection = {
    terminalRuns: terminalRuns.length,
    totalReports,
    reportRuns: makeRate(reportRunCount, terminalRuns.length, 'terminal runs', confidence),
    reportsPerRun: summarize(finiteValues(terminalRuns.map(run => run.alliances.reportObservations)), confidence),
    uniquePairs: summarize(finiteValues(terminalRuns.map(run => run.alliances.uniquePairs)), confidence),
    edges: allianceEdges,
  }

  const bucketAggregates: BucketAggregate[] = []
  for (let index = 0; index < 10; index += 1) {
    let decisions = 0
    let selections = 0
    let nullSelections = 0
    let resourceActions = 0
    let moveActions = 0
    let restActions = 0
    let startTickSum = 0
    let endTickSum = 0
    let count = 0
    for (const run of terminalRuns) {
      const bucket = run.actionBuckets[index]
      if (!bucket) continue
      decisions += bucket.decisions
      selections += bucket.selections
      nullSelections += bucket.nullSelections
      resourceActions += bucket.resourceActions
      moveActions += bucket.moveActions
      restActions += bucket.restActions
      startTickSum += bucket.startTick
      endTickSum += bucket.endTick
      count += 1
    }
    bucketAggregates.push({
      index,
      startTick: count > 0 ? Math.round(startTickSum / count) : 0,
      endTick: count > 0 ? Math.round(endTickSum / count) : 0,
      decisions,
      selections,
      nullSelections,
      resourceActions,
      moveActions,
      restActions,
      meanDecisions: count > 0 ? decisions / count : 0,
      meanResourceActions: count > 0 ? resourceActions / count : 0,
      selectionRate: safeRatio(selections, decisions),
    })
  }

  const evolutionMap = new Map<
    number,
    { progressSum: number; progressN: number; energySum: number; energyN: number; finishedSum: number; activeSum: number; runs: number }
  >()
  for (const trajectory of completedTrajectory) {
    for (const point of trajectory) {
      let row = evolutionMap.get(point.tick)
      if (!row) {
        row = { progressSum: 0, progressN: 0, energySum: 0, energyN: 0, finishedSum: 0, activeSum: 0, runs: 0 }
        evolutionMap.set(point.tick, row)
      }
      if (point.progressMean !== null) {
        row.progressSum += point.progressMean
        row.progressN += 1
      }
      if (point.energyMean !== null) {
        row.energySum += point.energyMean
        row.energyN += 1
      }
      row.finishedSum += point.finishedShare
      row.activeSum += point.activeShare
      row.runs += 1
    }
  }
  const evolution: EvolutionPoint[] = [...evolutionMap.entries()]
    .map(([tick, row]) => ({
      tick,
      progressMean: row.progressN > 0 ? row.progressSum / row.progressN : null,
      energyMean: row.energyN > 0 ? row.energySum / row.energyN : null,
      finishedShare: row.runs > 0 ? row.finishedSum / row.runs : 0,
      activeShare: row.runs > 0 ? row.activeSum / row.runs : 0,
      runs: row.runs,
    }))
    .sort((a, b) => a.tick - b.tick)

  const metricEvolution: MetricEvolution = {
    progressFinal: summarizeOptional(completedMetrics.map(metric => metric.progressFinalMean), confidence),
    progressArea: summarizeOptional(completedMetrics.map(metric => metric.progressAreaMean), confidence),
    energyFinal: summarizeOptional(completedMetrics.map(metric => metric.energyFinalMean), confidence),
    energyMin: summarizeOptional(completedMetrics.map(metric => metric.energyMinAcrossAgents), confidence),
    resourceActions: summarize(finiteValues(completedRuns.map(run => run.actions.resourceActions)), confidence),
    actionsPerRun: summarize(finiteValues(completedActions.map(action => action.selections)), confidence),
    decisionsPerRun: summarize(finiteValues(completedActions.map(action => action.decisions)), confidence),
  }

  const slotRows = new Map<number, { runs: number; wins: number; finishTicks: number[]; progressFinals: number[] }>()
  for (const run of completedRuns) {
    for (const agent of run.agents) {
      let row = slotRows.get(agent.startIndex)
      if (!row) {
        row = { runs: 0, wins: 0, finishTicks: [], progressFinals: [] }
        slotRows.set(agent.startIndex, row)
      }
      row.runs += 1
      if (agent.rank === 1) row.wins += 1
      if (agent.finishTick !== null && Number.isFinite(agent.finishTick)) row.finishTicks.push(agent.finishTick)
      if (agent.progressFinal !== null && Number.isFinite(agent.progressFinal)) row.progressFinals.push(agent.progressFinal)
    }
  }
  const startSlots: StartSlotAggregate[] = [...slotRows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([startIndex, row]) => ({
      startIndex,
      runs: row.runs,
      wins: row.wins,
      winRate: makeRate(row.wins, row.runs, `completed agent starts in slot ${startIndex}`, confidence),
      finishTick: summarize(row.finishTicks, confidence),
      progressFinal: summarize(row.progressFinals, confidence),
    }))
  const confidencePct = `${Math.round(confidence * 1000) / 10}%`

  return {
    generatedAtMs,
    counts: {
      planned,
      records: records.length,
      started: startedRuns.length,
      terminal: terminalRuns.length,
      completed: completedRuns.length,
      incomplete: incompleteRuns.length,
      cancelled: cancelledRuns.length,
      failed: failedRuns.length,
      partial: partialRuns.length,
    },
    statusBreakdown,
    endReasonBreakdown,
    rates,
    denominators: {
      completed: 'completed runs (status = completed)',
      terminal: 'terminal runs (status = completed or incomplete)',
      planned: 'planned runs',
      terminalRuns: terminalRuns.length,
      completedRuns: completedRuns.length,
      incompleteRuns: incompleteRuns.length,
      cancelledRuns: cancelledRuns.length,
      failedRuns: failedRuns.length,
    },
    outcome: {
      finishedAgents: completedFinishedCount,
      dnfAgents: terminalDnfCount,
      completedRunWinRate: makeRate(
        completedRuns.filter(run => run.winners.length > 0).length,
        completedRuns.length,
        'completed runs',
        confidence,
      ),
      completedRunTieRate: makeRate(
        completedRuns.filter(run => run.tieGroups.length > 0).length,
        completedRuns.length,
        'completed runs',
        confidence,
      ),
      completedRunTopTieRate: makeRate(
        completedRuns.filter(run => run.topTie).length,
        completedRuns.length,
        'completed runs',
        confidence,
      ),
      completedRunFinishRate: makeRate(
        completedFinishedCount,
        completedSlotCount,
        'agent slots in completed runs',
        confidence,
      ),
      completionTime: summarize(completedTerminalTicks, confidence),
      winners,
    },
    agents: agentAggregates,
    progress,
    actions: actionsSection,
    resources: resourcesSection,
    alliances: alliancesSection,
    buckets: bucketAggregates,
    evolution,
    metricEvolution,
    startSlots,
    runs: [...records],
    limitations: [
      `Rates use ${confidencePct} Wilson score intervals; continuous summaries use ${confidencePct} normal-approximation intervals with sample standard deviation (n - 1) and are null when n < 2.`,
      'Win, tie, completion-time, start-slot balance, and evolution charts use completed runs only.',
      'Progress, resource, action, alliance, and DNF metrics use terminal runs (completed + incomplete).',
      'Cancelled and failed partial runs are retained in raw/export sections but excluded from aggregate outcome denominators.',
      'Alliance report metrics derive from observation.source.type === "report" events; sight-only core runs record 0 reports.',
      'Planned-run rates use all planned jobs as the denominator; zero-denominator metrics are reported as null.',
    ],
  }
}

export const aggregateRuns = aggregateExperiment
