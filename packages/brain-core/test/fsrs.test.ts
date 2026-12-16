import { describe, expect, it } from 'vitest'
import type { Rating } from '@agora/contracts'
import {
  DAY_MS,
  initialDifficulty,
  intervalDays,
  isDue,
  isStale,
  nextStability,
  recallNow,
  retrievability,
  reviewRecall,
  wholeDaysBetween,
} from '../src/index.ts'
import { T0 } from './support.ts'

const close = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThan(1e-6)

describe('forgetting curve', () => {
  it.each([0.5, 3.173, 100])('gives 1, 0.9 and the FSRS-5 value at 0, S and 4S for S = %d', (s) => {
    expect(retrievability(0, s)).toBe(1)
    close(retrievability(s, s), 0.9)
    // The v4 curve gives 0.692308 here, so this tells the two apart.
    close(retrievability(4 * s, s), (1 + (4 * 19) / 81) ** -0.5)
    expect(retrievability(4 * s, s)).toBeCloseTo(0.7183, 4)
  })
})

describe('golden fixture', () => {
  const first = reviewRecall(null, 3, T0)

  it('starts a Good item at three days', () => {
    close(first.item.stability, 3.173)
    close(first.item.difficulty, 5.282434)
    expect(first.item).toMatchObject({ intervalDays: 3, dueAt: T0 + 3 * DAY_MS, lapses: 0 })
    expect(first.forecast).toBeNull()
  })

  it('handles Again on day three', () => {
    const { item, forecast, elapsedDays } = reviewRecall(first.item, 1, T0 + 3 * DAY_MS)
    expect(elapsedDays).toBe(3)
    close(forecast!, 0.904698)
    close(item.stability, 1.055561)
    close(item.difficulty, 6.796933)
    expect(item).toMatchObject({ intervalDays: 1, lapses: 1, dueAt: T0 + 4 * DAY_MS })
  })

  it('handles Good on day three', () => {
    const { item } = reviewRecall(first.item, 3, T0 + 3 * DAY_MS)
    close(item.stability, 10.738926)
    expect(item).toMatchObject({ intervalDays: 11, lapses: 0 })
  })
})

describe('bounds', () => {
  it('keeps a first failure short and free of lapses', () => {
    expect(reviewRecall(null, 1, T0).item).toMatchObject({ intervalDays: 1, lapses: 0 })
  })

  it('never lets a lapse raise stability, and keeps intervals between a day and a year', () => {
    for (const s of [0.01, 0.2, 1, 50, 5000])
      for (const d of [1, 5, 10])
        for (const r of [0.05, 0.5, 0.9, 1]) {
          expect(nextStability(s, d, r, 1)).toBeLessThanOrEqual(s)
          for (const g of [2, 3, 4] as Rating[]) expect(nextStability(s, d, r, g)).toBeGreaterThanOrEqual(s)
        }
    expect(intervalDays(0.01)).toBe(1)
    expect(intervalDays(1e9)).toBe(365)
  })

  it('orders ratings and clamps difficulty', () => {
    const next = ([1, 2, 3, 4] as Rating[]).map((g) => reviewRecall(reviewRecall(null, 3, T0).item, g, T0 + 5 * DAY_MS).item)
    expect(next.map((i) => i.stability)).toEqual(next.map((i) => i.stability).toSorted((a, b) => a - b))
    expect(next.map((i) => i.difficulty)).toEqual(next.map((i) => i.difficulty).toSorted((a, b) => b - a))
    for (const g of [1, 2, 3, 4] as Rating[]) {
      expect(initialDifficulty(g)).toBeGreaterThanOrEqual(1)
      expect(initialDifficulty(g)).toBeLessThanOrEqual(10)
    }
  })

  it('counts whole elapsed days only and refuses to go back in time', () => {
    expect(wholeDaysBetween(T0, T0 + DAY_MS - 1)).toBe(0)
    expect(wholeDaysBetween(T0, T0 + DAY_MS)).toBe(1)
    expect(() => reviewRecall(reviewRecall(null, 3, T0).item, 3, T0 - 1)).toThrow(RangeError)
  })

  it('is due exactly at the due time, and stale only once recall was ever shown', () => {
    const { item } = reviewRecall(null, 3, T0)
    expect([isDue(item, item.dueAt - 1), isDue(item, item.dueAt)]).toEqual([false, true])
    const later = T0 + 30 * DAY_MS
    expect(recallNow(item, later)).toBeLessThan(0.8)
    expect([isStale(item, true, later), isStale(item, false, later)]).toEqual([true, false])
  })
})
