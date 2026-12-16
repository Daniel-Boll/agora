import type { Finding, StageAnswer, StageSpec } from '@agora/contracts'

export interface Grading {
  findings: Record<string, Finding>
  /** Set only when the answer is exactly what one known false belief predicts. */
  errorCode: string | null
}

/** One concrete task. `reference` and `grade` never leave the server. */
export interface Scenario<A extends StageAnswer = StageAnswer> {
  title: string
  /** Everything needed to answer without seeing the picture. */
  alt: string
  spec: StageSpec
  reference: A
  grade(answer: A): Grading
}

export interface ScenarioFamily<A extends StageAnswer = StageAnswer> {
  /** The same seed always builds the same scenario. */
  build(seed: string): Scenario<A>
  /** Whether a submitted answer has this family's shape. */
  accepts(answer: StageAnswer): answer is A
}

export const met = (ok: boolean): Finding => (ok ? 'met' : 'missing')

export const sameSet = <T>(a: readonly T[], b: readonly T[]): boolean => {
  const [x, y] = [new Set(a), new Set(b)]
  return x.size === y.size && [...x].every((v) => y.has(v))
}

export const sameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i])

/** Enough of a hash to tell values apart in text. */
export const short = (hash: string): string => hash.slice(0, 10)

export const lines = (...parts: (string | readonly string[])[]): string => parts.flat().join('\n')
