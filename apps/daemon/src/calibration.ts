import type { DatabaseSync } from 'node:sqlite'
import { projectBrain, wholeDaysBetween } from '@agora/brain-core'
import { evaluateCalibration, type CalibrationSample } from '@agora/stage-runtime'
import type { Calibration } from './schemas.ts'

/** The fixed-interval scheduler's implied recall, which every forecast has to beat. */
export const BASELINE_RECALL = 0.9
export const CALIBRATION_BINS = 10

/**
 * Pre-review FSRS forecasts against what happened, from committed evidence. The projector replays every
 * non-voided check in sequence order and records each scored recall review with `R` as it stood just before the
 * reveal. The first review of an objective has no forecast and is skipped, so a fresh Brain has no samples.
 */
export function recallSamples(db: DatabaseSync, asOf: number): (CalibrationSample & { atMs: number })[] {
  const { concepts } = projectBrain(db, { asOf })
  const samples: (CalibrationSample & { atMs: number })[] = []
  for (const projection of Object.values(concepts)) {
    const history = projection.recallState?.history ?? []
    history.forEach((review, i) => {
      const prior = history[i - 1]
      if (review.forecast === null || !prior) return
      samples.push({
        atMs: review.atMs,
        rBefore: Math.min(1, Math.max(0, review.forecast)),
        recalled: review.rating > 1,
        elapsedDays: Math.max(0, wholeDaysBetween(prior.atMs, review.atMs)),
      })
    })
  }
  return samples.sort((a, b) => a.atMs - b.atMs)
}

export function calibration(db: DatabaseSync, o: { asOf: number }): Calibration {
  const samples = recallSamples(db, o.asOf)
  const report = evaluateCalibration(samples, { bins: CALIBRATION_BINS, baselineP: BASELINE_RECALL })
  return {
    asOf: o.asOf,
    sampleCount: report.n,
    recalled: report.recalled,
    baselineP: BASELINE_RECALL,
    brier: report.brier,
    baselineBrier: report.baselineBrier,
    skillDelta: report.skillDelta,
    skillScore: report.brierSkillScore,
    ece: report.ece,
    mce: report.mce,
    bins: report.bins,
  }
}
