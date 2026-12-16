import { z } from 'zod'
import { Capability, DifficultyBand, EpochMs, Facet, Id, ResponseKind } from './primitives.ts'

export const Topic = z.strictObject({
  id: Id,
  parent: Id.nullable(),
  title: z.string().min(1),
})
export type Topic = z.infer<typeof Topic>

export const ConceptStatus = z.enum(['active', 'merged', 'split', 'retired'])
export type ConceptStatus = z.infer<typeof ConceptStatus>

export const Concept = z.strictObject({
  id: Id,
  scope: z.string().min(1),
  slug: z.string().min(1),
  status: ConceptStatus,
  redirect: Id.nullable(),
  title: z.string(),
  definition: z.string(),
  /** Latest approved assessment version. */
  ver: z.int().positive(),
})
export type Concept = z.infer<typeof Concept>

export const EdgeKind = z.enum(['hard', 'soft', 'refines', 'analogy', 'contrast'])
export type EdgeKind = z.infer<typeof EdgeKind>

/** `hard(src, dst)` means src is required for the specified assessment of dst. */
export const Edge = z.strictObject({
  src: Id,
  dst: Id,
  kind: EdgeKind,
  /** For a hard edge: one sentence saying what breaks without the prerequisite. */
  rationale: z.string().min(1),
})
export type Edge = z.infer<typeof Edge>

export const CriterionRole = z.enum([
  /** Must be met for a pass. */
  'mandatory',
  /** The rubric's named extension. Every one must be met for a strong pass. Missing it never fails the check. */
  'extension',
])

export const CriterionSpec = z.strictObject({
  id: Id,
  text: z.string().min(1),
  role: CriterionRole,
  facet: Facet,
  capability: Capability,
  /** Part of the core retrieval that the recall clock is scored on. */
  recallCore: z.boolean().default(false),
  /** Concepts this clause explicitly depends on. Routes diagnostic hints, never grants credit. */
  requires: z.array(Id).default([]),
})
export type CriterionSpec = z.infer<typeof CriterionSpec>

export const TaskFamilyKind = z.enum([
  'retrieval',
  'distinguish',
  'trace',
  'application',
  'transfer',
  'defense',
  'teach_back',
])
export type TaskFamilyKind = z.infer<typeof TaskFamilyKind>

export const ValidatorRef = z.strictObject({
  kind: z.enum(['deterministic', 'model_rubric', 'human']),
  id: Id,
  version: z.string().min(1),
})
export type ValidatorRef = z.infer<typeof ValidatorRef>

/** Describes one reasoning task. New numbers, wording or language stay in the same family. */
export const TaskFamily = z.strictObject({
  id: Id,
  title: z.string().min(1),
  kind: TaskFamilyKind,
  band: DifficultyBand,
  /** Highest level a pass on this task can help support. */
  targetLevel: z.int().min(1).max(5),
  responseKind: ResponseKind,
  /** The learner must produce the answer from memory. Required for cold recall. */
  retrieval: z.boolean(),
  validator: ValidatorRef,
  stageKind: z.string().nullable(),
  prompt: z.string().min(1),
  criteria: z.array(CriterionSpec).min(1),
  /** Error codes that a trusted validator can attribute to one specific false belief. */
  discriminates: z.array(Id).default([]),
  anchors: z.strictObject({
    positive: z.array(z.string().min(1)).min(1),
    negative: z.array(z.string().min(1)).min(1),
  }),
})
export type TaskFamily = z.infer<typeof TaskFamily>

export const CanonicalMisconception = z.strictObject({
  code: Id,
  statement: z.string().min(1),
  critical: z.boolean(),
  temptingAnswer: z.string().min(1),
  discriminatingFollowUp: z.string().min(1),
})
export type CanonicalMisconception = z.infer<typeof CanonicalMisconception>

/**
 * A concept's identity. Two labels name the same concept only if this contract would hold for both.
 * Changing the meaning requires a new version.
 */
export const AssessmentContract = z
  .strictObject({
    v: z.literal(1),
    title: z.string().min(1),
    definition: z.string().min(1),
    objective: z.strictObject({
      verb: z.string().min(1),
      object: z.string().min(1),
      boundary: z.string().min(1),
    }),
    exclusions: z.array(z.string().min(1)).default([]),
    /** Domain or version qualifiers. Two contracts with different values for one key are not the same skill. */
    qualifiers: z.record(z.string(), z.string()).default({}),
    band: DifficultyBand,
    /** Level 4 then requires an output checked by a trusted validator. */
    executable: z.boolean(),
    recall: z.strictObject({
      objectiveId: Id,
      prompt: z.string().min(1),
      /** Families whose surface variants retrieve this same objective. */
      families: z.array(Id).min(1),
    }),
    families: z.array(TaskFamily).min(2),
    misconceptions: z.array(CanonicalMisconception).min(1),
    remediation: z.string().min(1),
  })
  .superRefine((c, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message })
    const families = new Map(c.families.map((f) => [f.id, f]))
    if (families.size !== c.families.length) issue(['families'], 'family ids must be unique')
    if (new Set(c.families.map((f) => f.kind)).size < 2)
      issue(['families'], 'needs two materially different task families')
    for (const [i, id] of c.recall.families.entries()) {
      const f = families.get(id)
      if (!f) issue(['recall', 'families', i], `unknown family ${id}`)
      else if (!f.retrieval || f.responseKind !== 'constructed' || !f.criteria.some((x) => x.recallCore))
        issue(['recall', 'families', i], 'recall needs a constructed retrieval with a core criterion')
    }
    const codes = new Set(c.misconceptions.map((m) => m.code))
    if (codes.size !== c.misconceptions.length) issue(['misconceptions'], 'codes must be unique')
    for (const [i, f] of c.families.entries()) {
      if (!f.criteria.some((x) => x.role === 'mandatory'))
        issue(['families', i, 'criteria'], 'needs a mandatory criterion')
      if (new Set(f.criteria.map((x) => x.id)).size !== f.criteria.length)
        issue(['families', i, 'criteria'], 'criterion ids must be unique')
      for (const code of f.discriminates)
        if (!codes.has(code)) issue(['families', i, 'discriminates'], `unknown misconception ${code}`)
    }
  })
export type AssessmentContract = z.infer<typeof AssessmentContract>
export type AssessmentContractInput = z.input<typeof AssessmentContract>

export const GoalTarget = z.strictObject({
  conceptId: Id,
  ver: z.int().positive(),
  level: z.int().min(1).max(5),
})
export type GoalTarget = z.infer<typeof GoalTarget>

export const Goal = z.strictObject({
  id: Id,
  title: z.string().min(1),
  targets: z.array(GoalTarget).min(1),
})
export type Goal = z.infer<typeof Goal>

/** A diagnostic suggestion. It routes the next question and is never a provisional score. */
export const DiagnosticHint = z.strictObject({
  target: Id,
  reason: z.enum(['probe_gap', 'check_assumption', 'probe_differently']),
  /** The concept whose direct evidence raised the hint. */
  via: Id,
  sourceEventId: Id,
  atMs: EpochMs,
  expiresAt: EpochMs,
})
export type DiagnosticHint = z.infer<typeof DiagnosticHint>

