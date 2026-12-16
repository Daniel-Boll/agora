import type { Rating } from '@agora/contracts'

export const FSRS_PROFILE = 'agora-fsrs5-day-v1'

/** The 19 upstream FSRS-5 defaults, pinned here so a library upgrade cannot move a due date. */
export const FSRS_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395,
  0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
] as const

const w = FSRS_WEIGHTS
export const DAY_MS = 86_400_000
const F = 19 / 81
const RETENTION = 0.9
const MAX_INTERVAL_DAYS = 365
const MIN_STABILITY = 0.01

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

export interface RecallItem {
  stability: number
  difficulty: number
  lastReviewAt: number
  dueAt: number
  intervalDays: number
  lapses: number
}

export interface RecallUpdate {
  item: RecallItem
  elapsedDays: number
  /** R immediately before the review, or null when there was no prior state. */
  forecast: number | null
}

/** R(t, S) with t in days. Exactly 0.9 at t = S. */
export function retrievability(elapsedDays: number, stability: number): number {
  return (1 + (F * elapsedDays) / stability) ** -0.5
}

export function wholeDaysBetween(fromMs: number, toMs: number): number {
  return Math.floor((toMs - fromMs) / DAY_MS)
}

export function initialDifficulty(g: Rating): number {
  return clamp(w[4] - Math.exp(w[5] * (g - 1)) + 1, 1, 10)
}

export function nextDifficulty(d: number, g: Rating): number {
  const damped = d - (w[6] * (g - 3) * (10 - d)) / 9
  return clamp(w[7] * initialDifficulty(4) + (1 - w[7]) * damped, 1, 10)
}

/** Takes the difficulty and stability from before the review. */
export function nextStability(s: number, d: number, r: number, g: Rating): number {
  if (g === 1) {
    const lapse = w[11] * d ** -w[12] * ((s + 1) ** w[13] - 1) * Math.exp(w[14] * (1 - r))
    return Math.max(MIN_STABILITY, Math.min(s, lapse))
  }
  const modifier = g === 2 ? w[15] : g === 4 ? w[16] : 1
  const growth = Math.exp(w[8]) * (11 - d) * s ** -w[9] * Math.expm1(w[10] * (1 - r)) * modifier
  return Math.max(MIN_STABILITY, s * (1 + growth))
}

export function intervalDays(stability: number): number {
  return clamp(Math.floor((stability / F) * (RETENTION ** -2 - 1) + 0.5), 1, MAX_INTERVAL_DAYS)
}

export function reviewRecall(prior: RecallItem | null, rating: Rating, atMs: number): RecallUpdate {
  let stability: number
  let difficulty: number
  let lapses = 0
  let elapsedDays = 0
  let forecast: number | null = null
  if (!prior) {
    stability = w[(rating - 1) as 0 | 1 | 2 | 3]
    difficulty = initialDifficulty(rating)
  } else {
    if (atMs < prior.lastReviewAt) throw new RangeError('review predates the last review')
    elapsedDays = wholeDaysBetween(prior.lastReviewAt, atMs)
    forecast = retrievability(elapsedDays, prior.stability)
    stability = nextStability(prior.stability, prior.difficulty, forecast, rating)
    difficulty = nextDifficulty(prior.difficulty, rating)
    lapses = prior.lapses + (rating === 1 ? 1 : 0)
  }
  const interval = intervalDays(stability)
  return {
    item: {
      stability,
      difficulty,
      lastReviewAt: atMs,
      dueAt: atMs + interval * DAY_MS,
      intervalDays: interval,
      lapses,
    },
    elapsedDays,
    forecast,
  }
}

export function isDue(item: Pick<RecallItem, 'dueAt'>, now: number): boolean {
  return now >= item.dueAt
}

export function recallNow(item: Pick<RecallItem, 'stability' | 'lastReviewAt'>, now: number): number {
  return retrievability(Math.max(0, wholeDaysBetween(item.lastReviewAt, now)), item.stability)
}

/** Surfaces a review. Never lowers a level. */
export function isStale(
  item: Pick<RecallItem, 'stability' | 'lastReviewAt'>,
  previouslyRecalled: boolean,
  now: number,
  threshold = 0.8,
): boolean {
  return previouslyRecalled && recallNow(item, now) < threshold
}
