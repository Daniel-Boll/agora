import { z } from 'zod'

/** Opaque stable identifier. Never parsed for meaning. */
export const Id = z.string().min(1).max(200)

/** UTC milliseconds, always stamped by the daemon. */
export const EpochMs = z.int().nonnegative()

export const Level = z.int().min(0).max(5)
export type Level = z.infer<typeof Level>

export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 lowercase hex characters')

export const Facet = z.enum(['recall', 'explanation', 'application', 'critique'])
export type Facet = z.infer<typeof Facet>
export const FACETS = Facet.options

/**
 * What a met criterion demonstrates. Promotion gates are written over these, so a criterion names
 * exactly one. A stronger capability implies weaker ones (see `brain-core/gates.ts`), but only `teach_back`
 * satisfies teaching and only `defend` satisfies defense.
 */
export const Capability = z.enum([
  'identify',
  'distinguish',
  'explain',
  'mechanism',
  'apply',
  'transfer',
  'defend',
  'teach_back',
])
export type Capability = z.infer<typeof Capability>

export const DifficultyBand = z.enum(['easy', 'intermediate', 'difficult'])
export type DifficultyBand = z.infer<typeof DifficultyBand>

/** `uncertain` means the provenance of help is unknown. It disqualifies a check from earning credit. */
export const Assistance = z.enum(['none', 'scaffold', 'revealed', 'uncertain'])
export type Assistance = z.infer<typeof Assistance>

export const ResponseKind = z.enum(['constructed', 'options', 'stage'])
export type ResponseKind = z.infer<typeof ResponseKind>

export const Outcome = z.enum(['strong_pass', 'pass', 'partial', 'fail', 'abstain'])
export type Outcome = z.infer<typeof Outcome>

/** FSRS grades: 1 Again, 2 Hard, 3 Good, 4 Easy. */
export const Rating = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
export type Rating = z.infer<typeof Rating>
