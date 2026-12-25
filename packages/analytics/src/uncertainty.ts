import type { RateMetric, SummaryStats } from './types'

export function normalQuantile(probability: number): number {
  if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) {
    throw new RangeError(`Probability must be strictly between 0 and 1; received ${String(probability)}.`)
  }
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const low = 0.02425
  const high = 1 - low
  if (probability < low) {
    const q = Math.sqrt(-2 * Math.log(probability))
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  }
  if (probability <= high) {
    const q = probability - 0.5
    const r = q * q
    return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  }
  const q = Math.sqrt(-2 * Math.log(1 - probability))
  return -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
}

export function wilsonInterval(
  numerator: number,
  denominator: number,
  confidence = 0.95,
  denominatorName = 'trials',
): RateMetric {
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError(`Confidence must be strictly between 0 and 1; received ${String(confidence)}.`)
  }
  if (!Number.isFinite(denominator) || denominator < 0) {
    throw new RangeError(`Denominator must be non-negative; received ${String(denominator)}.`)
  }
  if (!Number.isFinite(numerator) || numerator < 0) {
    throw new RangeError(`Numerator must be non-negative; received ${String(numerator)}.`)
  }
  if (denominator > 0 && numerator > denominator) {
    throw new RangeError(`Numerator ${numerator} cannot exceed denominator ${denominator}.`)
  }
  if (denominator === 0) {
    return {
      numerator,
      denominator,
      denominatorName,
      value: null,
      lower: null,
      upper: null,
      method: 'wilson',
      confidence,
    }
  }
  const z = normalQuantile(1 - (1 - confidence) / 2)
  const p = numerator / denominator
  const z2 = z * z
  const denominatorAdjustment = 1 + z2 / denominator
  const center = (p + z2 / (2 * denominator)) / denominatorAdjustment
  const margin =
    (z * Math.sqrt((p * (1 - p) + z2 / (4 * denominator)) / denominator)) / denominatorAdjustment
  return {
    numerator,
    denominator,
    denominatorName,
    value: p,
    lower: Math.max(0, center - margin),
    upper: Math.min(1, center + margin),
    method: 'wilson',
    confidence,
  }
}

export function summarize(values: readonly number[], confidence = 0.95): SummaryStats {
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError(`Confidence must be strictly between 0 and 1; received ${String(confidence)}.`)
  }
  const clean = values.filter(value => Number.isFinite(value))
  const n = clean.length
  if (n === 0) {
    return { n, mean: null, median: null, min: null, max: null, sd: null, stderr: null, lower: null, upper: null }
  }
  let sum = 0
  let min = clean[0]!
  let max = clean[0]!
  for (const value of clean) {
    sum += value
    if (value < min) min = value
    if (value > max) max = value
  }
  const mean = sum / n
  const sorted = [...clean].sort((a, b) => a - b)
  const middle = Math.floor(n / 2)
  const median = n % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
  if (n < 2) {
    return { n, mean, median, min, max, sd: null, stderr: null, lower: null, upper: null }
  }
  let squared = 0
  for (const value of clean) {
    const delta = value - mean
    squared += delta * delta
  }
  const sd = Math.sqrt(squared / (n - 1))
  const stderr = sd / Math.sqrt(n)
  const z = normalQuantile(1 - (1 - confidence) / 2)
  return {
    n,
    mean,
    median,
    min,
    max,
    sd,
    stderr,
    lower: mean - z * stderr,
    upper: mean + z * stderr,
  }
}

export function createRateMetric(
  numerator: number,
  denominator: number,
  denominatorName: string,
  confidence = 0.95,
): RateMetric {
  return wilsonInterval(numerator, denominator, confidence, denominatorName)
}

export function safeRatio(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null
  return numerator / denominator
}
