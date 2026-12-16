import { describe, expect, it } from 'vitest'
import { evaluateCalibration, type CalibrationSample } from '../src/index.ts'

describe('evaluateCalibration', () => {
  it('computes the exact Brier score mean((r - o)^2)', () => {
    const samples: CalibrationSample[] = [
      { rBefore: 0.9, recalled: true, elapsedDays: 3 },
      { rBefore: 0.8, recalled: false, elapsedDays: 10 },
      { rBefore: 0.6, recalled: true, elapsedDays: 1 },
      { rBefore: 0.3, recalled: false, elapsedDays: 30 },
    ]
    const r = evaluateCalibration(samples)
    // (0.01 + 0.64 + 0.16 + 0.09) / 4 = 0.225
    expect(r.brier).toBeCloseTo(0.225, 12)
    // Constant 0.9 baseline: (0.01 + 0.81 + 0.01 + 0.81) / 4 = 0.41
    expect(r.baselineBrier).toBeCloseTo(0.41, 12)
    expect(r.skillDelta).toBeCloseTo(0.185, 12)
    expect(r.brierSkillScore).toBeCloseTo(1 - 0.225 / 0.41, 12)
    expect(r.n).toBe(4)
    expect(r.recalled).toBe(2)
    expect(r.baseRate).toBe(0.5)
    expect(r.uncertainty).toBe(0.25)
  })

  it('uses per-sample fixed-interval baseline forecasts when given', () => {
    const r = evaluateCalibration([
      { rBefore: 1, recalled: true, elapsedDays: 1, fixedBaselineP: 0.5 },
      { rBefore: 0, recalled: false, elapsedDays: 1, fixedBaselineP: 0.5 },
    ])
    expect(r.brier).toBe(0)
    expect(r.baselineBrier).toBe(0.25)
    expect(r.brierSkillScore).toBe(1)
  })

  it('bins forecasts and computes ECE and MCE', () => {
    const samples: CalibrationSample[] = [
      // bin [0.8, 0.9): mean 0.85, observed 0.5 → gap 0.35
      { rBefore: 0.8, recalled: true, elapsedDays: 2 },
      { rBefore: 0.9 - 1e-9, recalled: false, elapsedDays: 4 },
      // bin [0.2, 0.4) with 5 bins: 0.25 → observed 0 → gap 0.25
      { rBefore: 0.25, recalled: false, elapsedDays: 9 },
      // 1.0 lands in the top bin
      { rBefore: 1, recalled: true, elapsedDays: 0 },
    ]
    const r = evaluateCalibration(samples, { bins: 5 })
    expect(r.bins).toHaveLength(5)
    expect(r.bins.reduce((a, b) => a + b.count, 0)).toBe(4)
    const top = r.bins[4]!
    expect(top.count).toBe(3)
    expect(top.meanPredicted).toBeCloseTo((0.8 + 0.9 - 1e-9 + 1) / 3, 12)
    expect(top.observedRate).toBeCloseTo(2 / 3, 12)
    const low = r.bins[1]!
    expect(low.count).toBe(1)
    expect(low.gap).toBeCloseTo(0.25, 12)
    expect(low.meanElapsedDays).toBe(9)
    const expectedEce = (3 / 4) * Math.abs((2.7 - 1e-9) / 3 - 2 / 3) + (1 / 4) * 0.25
    expect(r.ece).toBeCloseTo(expectedEce, 12)
    expect(r.mce).toBeCloseTo(0.25, 12)
    expect(r.bins.filter((b) => b.count === 0).every((b) => b.meanPredicted === null)).toBe(true)
  })

  it('reports perfect calibration as zero ECE and zero reliability', () => {
    const samples: CalibrationSample[] = []
    for (let i = 0; i < 10; i++) samples.push({ rBefore: 0.75, recalled: i < 7.5 && i !== 7 && i !== 8 && i !== 9 ? true : i === 7 ? true : false, elapsedDays: i })
    // 8 of 10 recalled at forecast 0.75 is off by 0.05; adjust to 0.8 for exactness.
    const exact = samples.map((s) => ({ ...s, rBefore: 0.8 }))
    const r = evaluateCalibration(exact)
    expect(r.ece).toBeCloseTo(0, 12)
    expect(r.reliability).toBeCloseTo(0, 12)
    // Brier = reliability − resolution + uncertainty (+ within-bin variance, zero here).
    expect(r.brier).toBeCloseTo(r.reliability! - r.resolution! + r.uncertainty!, 12)
  })

  it('is deterministic and order-independent', () => {
    const samples: CalibrationSample[] = Array.from({ length: 200 }, (_, i) => ({
      rBefore: ((i * 37) % 100) / 100,
      recalled: (i * 13) % 3 !== 0,
      elapsedDays: i % 30,
    }))
    const a = evaluateCalibration(samples)
    const b = evaluateCalibration([...samples].reverse())
    expect(b.brier).toBeCloseTo(a.brier!, 14)
    expect(b.ece).toBeCloseTo(a.ece!, 14)
    expect(evaluateCalibration(samples)).toEqual(a)
  })

  it('handles empty input and rejects invalid samples', () => {
    const r = evaluateCalibration([])
    expect(r.n).toBe(0)
    expect(r.brier).toBeNull()
    expect(r.bins).toHaveLength(10)
    expect(() => evaluateCalibration([{ rBefore: 1.2, recalled: true, elapsedDays: 1 }])).toThrow(RangeError)
    expect(() => evaluateCalibration([{ rBefore: Number.NaN, recalled: true, elapsedDays: 1 }])).toThrow(RangeError)
    expect(() => evaluateCalibration([{ rBefore: 0.5, recalled: true, elapsedDays: -1 }])).toThrow(RangeError)
    expect(() => evaluateCalibration([], { bins: 1 })).toThrow(RangeError)
  })
})
