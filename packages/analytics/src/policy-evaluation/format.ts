import { canonicalJson } from '../../../core/src/replay/checksum'
import type { DistributionStats, PairedComparisonMetric, PolicyEvaluationReport } from './types'

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`
  return text
}

function fmt(value: number | null, digits = 3): string {
  if (value === null || !Number.isFinite(value)) return 'n/a'
  return value.toFixed(digits)
}

function fmtPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'n/a'
  return `${(value * 100).toFixed(1)}%`
}

function fmtDist(stats: DistributionStats, digits = 2): string {
  if (stats.n === 0) return 'n=0'
  const ci = stats.lower !== null && stats.upper !== null ? `[${fmt(stats.lower, digits)}, ${fmt(stats.upper, digits)}]` : 'n/a'
  return `mean ${fmt(stats.mean, digits)}, med ${fmt(stats.median, digits)}, IQR [${fmt(stats.p25, digits)}, ${fmt(stats.p75, digits)}], range [${fmt(stats.min, digits)}, ${fmt(stats.max, digits)}], SD ${fmt(stats.sd, digits)}, CI ${ci}`
}

function fmtPaired(metric: PairedComparisonMetric, digits = 3): string {
  const ci = metric.lower !== null && metric.upper !== null ? `[${fmt(metric.lower, digits)}, ${fmt(metric.upper, digits)}]` : 'n/a'
  return `| ${metric.metric} | ${metric.nPairs} | ${fmt(metric.meanDelta, digits)} | ${fmt(metric.medianDelta, digits)} | ${ci} | ${metric.policyWins} / ${metric.baselineWins} / ${metric.ties} |`
}

/** Serialize a PolicyEvaluationReport to canonical deterministic JSON. */
export function policyEvaluationToJson(report: PolicyEvaluationReport): string {
  return canonicalJson(report)
}

/** Export per-run evaluation rows for both baseline and policy conditions as RFC 4180 CSV. */
export function policyEvaluationRunsToCsv(report: PolicyEvaluationReport): string {
  const headers = [
    'condition',
    'run_id',
    'policy_id',
    'policy_version',
    'policy_checksum',
    'baseline_id',
    'baseline_version',
    'seed',
    'rotation',
    'training_seed_hash',
    'eval_seed_hash',
    'status',
    'end_reason',
    'terminal_tick',
    'finish_rate',
    'progress_final_mean',
    'progress_area_mean',
    'energy_final_mean',
    'decisions',
    'policy_selections',
    'fallback_selections',
    'seen_state_decisions',
    'unseen_state_decisions',
    'replay_checksum',
    'envelope_checksum',
  ]
  const rows: string[] = [headers.map(csvCell).join(',')]
  const entries = [...report.runs.baseline, ...report.runs.policy]
  for (const entry of entries) {
    const row = [
      entry.condition,
      entry.record.runId,
      entry.metadata.policy.id,
      entry.metadata.policy.version,
      entry.metadata.policy.artifactChecksum ?? '',
      entry.metadata.baseline.id,
      entry.metadata.baseline.version,
      entry.record.seed,
      entry.record.rotation,
      report.seeds.trainingSeedHash,
      report.seeds.evaluationSeedHash,
      entry.record.status,
      entry.record.endReason ?? '',
      entry.record.terminalTick,
      entry.record.metrics.finishRate,
      entry.record.metrics.progressFinalMean,
      entry.record.metrics.progressAreaMean,
      entry.record.metrics.energyFinalMean,
      entry.record.actions.decisions,
      entry.inference.policySelections,
      entry.inference.fallbackSelections,
      entry.inference.seenStateDecisions,
      entry.inference.unseenStateDecisions,
      entry.replaySummary?.replayChecksum ?? '',
      entry.replaySummary?.envelopeChecksum ?? '',
    ]
    rows.push(row.map(csvCell).join(','))
  }
  return rows.join('\n')
}

/** Render a human-readable Markdown summary of a reproducible policy evaluation report. */
export function policyComparisonToMarkdown(report: PolicyEvaluationReport): string {
  const b = report.baselineSummary
  const p = report.policySummary
  const confidencePct = Math.round(report.confidence * 100)
  const lines: string[] = [
    `# Policy Evaluation Summary: ${report.scenario.name} (${report.scenario.id})`,
    '',
    `> ${report.disclaimer}`,
    '',
    '## Policy & Seed Provenance',
    '',
    `- **Policy**: \`${report.policy.id}@${report.policy.version}\` (artifact checksum \`${report.policy.artifactChecksum ?? 'none'}\`)`,
    `- **Baseline**: \`${report.baseline.id}@${report.baseline.version}\` (heuristic default, no training artifact)`,
    `- **Training seeds** (${report.seeds.trainingSeeds.length}, hash \`${report.seeds.trainingSeedHash}\`): ${report.seeds.trainingSeeds.join(', ')}`,
    `- **Evaluation seeds** (${report.seeds.evaluationSeeds.length}, hash \`${report.seeds.evaluationSeedHash}\`): ${report.seeds.evaluationSeeds.join(', ')}`,
    `- **Seed sets disjoint**: \`${String(report.seeds.disjoint)}\` (overlap: ${report.seeds.overlap.length})`,
    `- **Start rotations**: ${report.rotations.join(', ')}`,
    `- **Budget parity**: \`${String(report.budgets.parityChecks.allMatch)}\` (${report.budgets.policyEvaluation.runCount} matched runs per condition, tickLimit=${report.budgets.policyEvaluation.tickLimit})`,
    `- **Training budget used**: ${report.budgets.training.episodesExecuted}/${report.budgets.training.maxEpisodes} episodes, ${report.budgets.training.decisionUpdatesApplied}/${report.budgets.training.maxDecisionUpdates} decision updates, ${report.budgets.training.ticksExecuted} ticks`,
    '',
    '## Condition Distributions',
    '',
    `- **Baseline completion rate**: ${fmtPct(b.rates.completed.value)} (${confidencePct}% Wilson CI [${fmtPct(b.rates.completed.lower)}, ${fmtPct(b.rates.completed.upper)}], ${b.rates.completed.numerator}/${b.rates.completed.denominator})`,
    `- **Policy completion rate**: ${fmtPct(p.rates.completed.value)} (${confidencePct}% Wilson CI [${fmtPct(p.rates.completed.lower)}, ${fmtPct(p.rates.completed.upper)}], ${p.rates.completed.numerator}/${p.rates.completed.denominator})`,
    `- **Baseline terminal tick (completed)**: ${fmtDist(b.distributions.completionTime)}`,
    `- **Policy terminal tick (completed)**: ${fmtDist(p.distributions.completionTime)}`,
    `- **Baseline progress final (mean/run)**: ${fmtDist(b.distributions.progressFinal, 3)}`,
    `- **Policy progress final (mean/run)**: ${fmtDist(p.distributions.progressFinal, 3)}`,
    `- **Policy inference coverage**: seen ${p.inference.seenStateDecisions}/${p.inference.totalDecisions} (${fmtPct(p.inference.seenStateRate.value)}), fallback ${p.inference.fallbackSelections}/${p.inference.totalDecisions} (${fmtPct(p.inference.fallbackRate.value)}), RNG draws=${p.inference.rngDraws}`,
    '',
    '## Paired Deltas (policy - baseline)',
    '',
    `| Metric | Pairs | Mean Δ | Median Δ | ${confidencePct}% Normal CI | Policy / Baseline / Tie |`,
    '| --- | ---: | ---: | ---: | --- | --- |',
    fmtPaired(report.comparison.metrics.completedRun),
    fmtPaired(report.comparison.metrics.terminalTick, 2),
    fmtPaired(report.comparison.metrics.progressFinalMean),
    fmtPaired(report.comparison.metrics.progressAreaMean),
    fmtPaired(report.comparison.metrics.energyFinalMean),
    fmtPaired(report.comparison.metrics.decisionsPerRun, 2),
    fmtPaired(report.comparison.metrics.finishRate),
    '',
    '## Limitations',
    '',
    ...report.limitations.map(note => `- ${note}`),
  ]
  return lines.join('\n')
}
