import { normalQuantile, summarize } from '../uncertainty'
import type { ComparisonDirection, DistributionStats, PairedComparisonMetric, PairedMetricSample } from './types'

function linearQuantile(sorted: readonly number[], p: number): number | null {
  const n = sorted.length
  if (n === 0) return null
  if (n === 1) return sorted[0] ?? null
  const pos = (n - 1) * p
  const lower = Math.floor(pos)
  const upper = Math.ceil(pos)
  const lowVal = sorted[lower]
  const highVal = sorted[upper]
  if (lowVal === undefined || highVal === undefined) return null
  if (lower === upper) return lowVal
  return lowVal + (highVal - lowVal) * (pos - lower)
}

/**
 * Compute continuous summary statistics plus linear-interpolated quantiles (p10, p25, p75, p90, IQR).
 * Reuses `summarize` from `packages/analytics/src/uncertainty.ts` for SD, stderr, and normal CI.
 */
export function computeDistribution(values: readonly number[], confidence = 0.95): DistributionStats {
  const base = summarize(values, confidence)
  const clean = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  const p10 = linearQuantile(clean, 0.1)
  const p25 = linearQuantile(clean, 0.25)
  const p75 = linearQuantile(clean, 0.75)
  const p90 = linearQuantile(clean, 0.9)
  const iqr = p25 !== null && p75 !== null ? p75 - p25 : null
  return { ...base, p10, p25, p75, p90, iqr }
}

/**
 * Compute paired difference statistics (`policy - baseline`) matched on `(seed, rotation)`.
 * Uses a normal approximation CI (`z * sd / sqrt(n)`) when `n >= 2`; interpret small `n` cautiously.
 */
export function computePairedComparison(
  samples: readonly PairedMetricSample[],
  metric: string,
  direction: ComparisonDirection,
  confidence = 0.95,
  tieTolerance = 1e-12,
): PairedComparisonMetric {
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError(`Confidence must be strictly between 0 and 1; received ${String(confidence)}.`)
  }
  const deltas: number[] = []
  let policyWins = 0
  let baselineWins = 0
  let ties = 0

  for (const sample of samples) {
    if (
      sample.baseline === null ||
      sample.policy === null ||
      !Number.isFinite(sample.baseline) ||
      !Number.isFinite(sample.policy)
    ) {
      continue
    }
    const delta = sample.policy - sample.baseline
    deltas.push(delta)
    if (Math.abs(delta) <= tieTolerance) {
      ties += 1
    } else if (direction === 'lowerIsBetter') {
      if (delta < 0) policyWins += 1
      else baselineWins += 1
    } else if (direction === 'higherIsBetter') {
      if (delta > 0) policyWins += 1
      else baselineWins += 1
    } else {
      ties += 1
    }
  }

  const nPairs = deltas.length
  if (nPairs === 0) {
    return {
      metric,
      direction,
      confidence,
      nPairs: 0,
      meanDelta: null,
      medianDelta: null,
      sdDelta: null,
      stderrDelta: null,
      lower: null,
      upper: null,
      policyWins: 0,
      baselineWins: 0,
      ties: 0,
      method: 'normal-paired-difference',
    }
  }

  const sorted = [...deltas].sort((a, b) => a - b)
  const meanDelta = deltas.reduce((acc, value) => acc + value, 0) / nPairs
  const medianDelta = linearQuantile(sorted, 0.5)
  if (nPairs < 2) {
    return {
      metric,
      direction,
      confidence,
      nPairs,
      meanDelta,
      medianDelta,
      sdDelta: null,
      stderrDelta: null,
      lower: null,
      upper: null,
      policyWins,
      baselineWins,
      ties,
      method: 'normal-paired-difference',
    }
  }

  let squared = 0
  for (const delta of deltas) {
    const diff = delta - meanDelta
    squared += diff * diff
  }
  const sdDelta = Math.sqrt(squared / (nPairs - 1))
  const stderrDelta = sdDelta / Math.sqrt(nPairs)
  const z = normalQuantile(1 - (1 - confidence) / 2)
  return {
    metric,
    direction,
    confidence,
    nPairs,
    meanDelta,
    medianDelta,
    sdDelta,
    stderrDelta,
    lower: meanDelta - z * stderrDelta,
    upper: meanDelta + z * stderrDelta,
    policyWins,
    baselineWins,
    ties,
    method: 'normal-paired-difference',
  }
}

export function normalizeStartAssignmentsKey(
  assignments: readonly { readonly templateId: string; readonly slot: number }[],
): string {
  return [...assignments]
    .sort((a, b) => (a.slot !== b.slot ? a.slot - b.slot : a.templateId < b.templateId ? -1 : 1))
    .map(entry => `${entry.slot}:${entry.templateId}`)
    .join(',')
}
