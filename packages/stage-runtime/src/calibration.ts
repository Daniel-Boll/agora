/**
 * Holdout recall calibration (§1.1, Phase 3). Pure and deterministic: given forecasts logged before reveal on
 * time-ordered holdout items, report Brier `mean((R_before - recalled)²)`, a fixed-interval baseline, skill,
 * reliability bins, ECE and the Murphy decomposition. Never fed the tutor's own promotion labels.
 */

export interface CalibrationSample {
  /** Forecast recall probability logged before the reveal, in [0, 1]. */
  rBefore: number
  recalled: boolean
  elapsedDays: number
  /** Baseline forecast for this item (e.g. the fixed-interval scheduler's implied recall). */
  fixedBaselineP?: number
}

export interface CalibrationOptions {
  /** Reliability bins, 2–20. Default 10. */
  bins?: number
  /**
   * Constant baseline forecast for samples without `fixedBaselineP`. Defaults to 0.9, the fixed-interval target
   * retention (a scheduler that reviews on a fixed cadence implicitly forecasts its target for every item).
   */
  baselineP?: number
}

export interface ReliabilityBin {
  index: number
  lower: number
  upper: number
  count: number
  /** Null when the bin is empty. */
  meanPredicted: number | null
  observedRate: number | null
  /** |meanPredicted − observedRate|, null when empty. */
  gap: number | null
  meanElapsedDays: number | null
}

export interface CalibrationReport {
  n: number
  recalled: number
  baseRate: number | null
  meanPredicted: number | null
  brier: number | null
  baselineBrier: number | null
  /** baselineBrier − brier. Positive means the model beats the baseline. */
  skillDelta: number | null
  /** 1 − brier / baselineBrier. Null when the baseline is perfect or there is no data. */
  brierSkillScore: number | null
  /** Expected calibration error: Σ (n_k / N) · |f̄_k − ō_k|. */
  ece: number | null
  /** Largest non-empty bin gap. */
  mce: number | null
  /** Murphy decomposition over the bins: brier ≈ reliability − resolution + uncertainty (exact up to within-bin variance). */
  reliability: number | null
  resolution: number | null
  uncertainty: number | null
  bins: ReliabilityBin[]
}

function assertProbability(p: number, what: string): void {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) throw new RangeError(`${what} must be a finite probability in [0, 1]`)
}

/** Kahan-compensated sum, so the result does not depend on accumulated rounding over large holdouts. */
function sum(values: Iterable<number>): number {
  let s = 0,
    c = 0
  for (const v of values) {
    const y = v - c
    const t = s + y
    c = t - s - y
    s = t
  }
  return s
}

export function evaluateCalibration(samples: ReadonlyArray<CalibrationSample>, options: CalibrationOptions = {}): CalibrationReport {
  const binCount = options.bins ?? 10
  if (!Number.isInteger(binCount) || binCount < 2 || binCount > 20) throw new RangeError('bins must be an integer in 2–20')
  const baselineP = options.baselineP ?? 0.9
  assertProbability(baselineP, 'baselineP')

  samples.forEach((s, i) => {
    assertProbability(s.rBefore, `samples[${i}].rBefore`)
    if (typeof s.recalled !== 'boolean') throw new TypeError(`samples[${i}].recalled must be boolean`)
    if (!Number.isFinite(s.elapsedDays) || s.elapsedDays < 0) throw new RangeError(`samples[${i}].elapsedDays must be finite and ≥ 0`)
    if (s.fixedBaselineP !== undefined) assertProbability(s.fixedBaselineP, `samples[${i}].fixedBaselineP`)
  })

  const n = samples.length
  const emptyBins: ReliabilityBin[] = Array.from({ length: binCount }, (_, index) => ({
    index,
    lower: index / binCount,
    upper: (index + 1) / binCount,
    count: 0,
    meanPredicted: null,
    observedRate: null,
    gap: null,
    meanElapsedDays: null,
  }))
  if (n === 0)
    return {
      n: 0,
      recalled: 0,
      baseRate: null,
      meanPredicted: null,
      brier: null,
      baselineBrier: null,
      skillDelta: null,
      brierSkillScore: null,
      ece: null,
      mce: null,
      reliability: null,
      resolution: null,
      uncertainty: null,
      bins: emptyBins,
    }

  const outcome = (s: CalibrationSample) => (s.recalled ? 1 : 0)
  const recalled = samples.filter((s) => s.recalled).length
  const baseRate = recalled / n
  const brier = sum(samples.map((s) => (s.rBefore - outcome(s)) ** 2)) / n
  const baselineBrier = sum(samples.map((s) => ((s.fixedBaselineP ?? baselineP) - outcome(s)) ** 2)) / n

  const groups: CalibrationSample[][] = Array.from({ length: binCount }, () => [])
  for (const s of samples) groups[Math.min(binCount - 1, Math.floor(s.rBefore * binCount))]!.push(s)

  let ece = 0,
    mce = 0,
    reliability = 0,
    resolution = 0
  const bins = groups.map((g, index): ReliabilityBin => {
    const base = emptyBins[index]!
    if (!g.length) return base
    const meanPredicted = sum(g.map((s) => s.rBefore)) / g.length
    const observedRate = g.filter((s) => s.recalled).length / g.length
    const gap = Math.abs(meanPredicted - observedRate)
    const w = g.length / n
    ece += w * gap
    mce = Math.max(mce, gap)
    reliability += w * (meanPredicted - observedRate) ** 2
    resolution += w * (observedRate - baseRate) ** 2
    return { ...base, count: g.length, meanPredicted, observedRate, gap, meanElapsedDays: sum(g.map((s) => s.elapsedDays)) / g.length }
  })

  return {
    n,
    recalled,
    baseRate,
    meanPredicted: sum(samples.map((s) => s.rBefore)) / n,
    brier,
    baselineBrier,
    skillDelta: baselineBrier - brier,
    brierSkillScore: baselineBrier > 0 ? 1 - brier / baselineBrier : null,
    ece,
    mce,
    reliability,
    resolution,
    uncertainty: baseRate * (1 - baseRate),
    bins,
  }
}
