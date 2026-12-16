import { Id, SocratesMood, DifficultyBand } from '@agora/contracts'
import { z } from 'zod'

const PlacementSample = z.strictObject({
  conceptId: Id,
  family: Id,
  band: DifficultyBand,
  result: z.enum(['pass', 'miss', 'ungraded']),
})

/** What one root attempt has been through. A follow-up, retry or retest stays inside it. */
export const EpisodeState = z.strictObject({
  id: Id,
  conceptId: Id,
  kind: z.enum(['placement', 'teach', 'repair', 'review', 'challenge', 'practice', 'final', 'integrative']),
  families: z.array(Id),
  misses: z.int().nonnegative(),
  /** The grader could not tell once. A second time counts as a miss. */
  unclear: z.boolean(),
  /** The answer has been given away, so nothing further here can earn credit. */
  revealed: z.boolean(),
})
export type EpisodeState = z.infer<typeof EpisodeState>

/**
 * Where one conversation stands. Levels, reviews and misconceptions are never stored here: they come from the
 * ledger, so two sessions on one goal always agree.
 */
export const SessionState = z.strictObject({
  v: z.literal(1),
  phase: z.enum(['placement', 'teaching', 'final', 'complete']),
  mode: z.enum(['course', 'explore']),
  mood: SocratesMood,
  updatedAt: z.int().nonnegative(),
  turnCount: z.int().nonnegative(),
  /** Concept of the latest question. */
  focus: Id.nullable(),
  /** Concept the learner chose. It stays in front until it is done or has nothing useful left today. */
  pinned: Id.nullable(),
  shift: z.enum(['easier', 'harder']).nullable(),
  /** Unaided passes since the last challenge. */
  passes: z.int().nonnegative(),
  lastPassed: Id.nullable(),
  /** Concept whose last episode ended without a pass. Another one goes first. */
  setAside: Id.nullable(),
  episodesSinceReview: z.int().nonnegative(),
  episode: EpisodeState.nullable(),
  placement: z
    .strictObject({ batchId: Id, samples: z.array(PlacementSample), closed: z.boolean(), redirect: Id.nullable() })
    .nullable(),
  final: z.strictObject({ round: z.int().positive(), done: z.array(Id), later: z.array(Id) }).nullable(),
  finalRounds: z.int().nonnegative(),
  finalPassed: z.boolean(),
  messages: z.record(
    z.string(),
    z.strictObject({ text: z.string(), submittedAt: z.int(), command: z.string().optional(), digest: z.string() }),
  ),
})
export type SessionState = z.infer<typeof SessionState>

export const newSessionState = (o: { mode: 'course' | 'explore'; now: number; batchId: string | null }): SessionState => ({
  v: 1,
  phase: o.batchId === null ? 'teaching' : 'placement',
  mode: o.mode,
  mood: 'contemplative',
  updatedAt: o.now,
  turnCount: 0,
  focus: null,
  pinned: null,
  shift: null,
  passes: 0,
  lastPassed: null,
  setAside: null,
  episodesSinceReview: 0,
  episode: null,
  placement: o.batchId === null ? null : { batchId: o.batchId, samples: [], closed: false, redirect: null },
  final: null,
  finalRounds: 0,
  finalPassed: false,
  messages: {},
})
