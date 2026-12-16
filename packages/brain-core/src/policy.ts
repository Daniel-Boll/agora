import { DAY_MS, FSRS_PROFILE, FSRS_WEIGHTS } from './fsrs.ts'
import { digestOf } from './json.ts'

/** Thresholds the reducer applies. Initial product choices, meant to be measured and revised. */
export interface LearningPolicy {
  id: string
  witnessWindowMs: number
  coldGapMs: number
  interveningEpisodes: number
  hintTtlMs: number
  readyLevel: number
  readyEvidenceMs: number
  staleBelow: number
}

export interface PolicyRegistry {
  /** Used for questions about now: readiness, staleness and hint expiry. */
  current: string
  policies: Record<string, LearningPolicy>
}

const V1 = {
  witnessWindowMs: 30 * DAY_MS,
  coldGapMs: DAY_MS,
  interveningEpisodes: 3,
  hintTtlMs: 7 * DAY_MS,
  readyLevel: 3,
  readyEvidenceMs: 30 * DAY_MS,
  staleBelow: 0.8,
}

/**
 * The id carries a digest of every parameter. Editing a number therefore creates a new policy, and events
 * recorded under the old one fail loudly instead of silently replaying under different rules.
 */
export function definePolicy(name: string, values: Omit<LearningPolicy, 'id'>): LearningPolicy {
  const digest = digestOf({ values, fsrs: FSRS_PROFILE, weights: FSRS_WEIGHTS }).slice(0, 12)
  return { id: `${name}@${digest}`, ...values }
}

export const POLICY_V1 = definePolicy('agora-learning-v1', V1)

export const DEFAULT_POLICIES: PolicyRegistry = {
  current: POLICY_V1.id,
  policies: { [POLICY_V1.id]: POLICY_V1 },
}

export function resolvePolicy(registry: PolicyRegistry, id: string): LearningPolicy {
  const policy = registry.policies[id]
  if (!policy) throw new Error(`unknown learning policy ${id}`)
  return policy
}
