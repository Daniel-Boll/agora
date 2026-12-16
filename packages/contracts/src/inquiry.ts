import { z } from 'zod'
import { CanonicalMisconception, EdgeKind } from './ontology.ts'
import { DifficultyBand, Id } from './primitives.ts'

export const StartInquiryRequest = z.strictObject({
  requestId: Id,
  /** What the learner wants, in their own words. */
  message: z.string().min(1).max(4000),
  mode: z.enum(['explore', 'course']).default('course'),
  /** 4 is independent use. 5 is full mastery. */
  targetLevel: z.union([z.literal(4), z.literal(5)]).default(4),
})
export type StartInquiryRequest = z.infer<typeof StartInquiryRequest>

const Key = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase words joined by hyphens').max(80)

export const DraftTask = z.strictObject({
  key: Key,
  title: z.string().min(1).max(160),
  kind: z.enum(['distinguish', 'trace', 'application', 'transfer']),
  band: DifficultyBand,
  prompt: z.string().min(1).max(2000),
  criteria: z.array(z.string().min(1).max(400)).min(1).max(6),
  goodAnswer: z.string().min(1).max(1000),
  nearMiss: z.string().min(1).max(1000),
})
export type DraftTask = z.infer<typeof DraftTask>

/**
 * A chat-minted concept, small enough for one structured model response. `brain-core` compiles it into a full
 * `AssessmentContract`, adding the standard defense and teach-back rubrics.
 */
export const DraftConcept = z.strictObject({
  key: Key,
  title: z.string().min(1).max(160),
  aliases: z.array(z.string().min(1).max(160)).max(12).default([]),
  definition: z.string().min(1).max(1000),
  objective: z.strictObject({
    verb: z.string().min(1).max(80),
    object: z.string().min(1).max(300),
    boundary: z.string().min(1).max(500),
  }),
  exclusions: z.array(z.string().min(1).max(300)).max(8).default([]),
  qualifiers: z.record(z.string(), z.string()).default({}),
  band: DifficultyBand,
  recall: z.strictObject({
    prompt: z.string().min(1).max(1000),
    /** The identifying feature a correct retrieval must name. */
    identify: z.string().min(1).max(400),
    /** Why it works. */
    mechanism: z.string().min(1).max(400),
    goodAnswer: z.string().min(1).max(1000),
    nearMiss: z.string().min(1).max(1000),
  }),
  tasks: z.array(DraftTask).min(1).max(6),
  misconceptions: z.array(CanonicalMisconception).min(1).max(8),
  remediation: z.string().min(1).max(1000),
  /**
   * Set after the learner or curator answers a disambiguation card: an existing concept id, or `new`.
   */
  resolution: z
    .union([z.strictObject({ use: Id }), z.literal('new')])
    .nullable()
    .default(null),
})
export type DraftConcept = z.infer<typeof DraftConcept>

export const CrystallizedTopicProposal = z
  .strictObject({
    v: z.literal(1),
    /** Where terms are unique. Usually the subject, such as `compilers`. */
    scope: Key,
    topic: z.strictObject({ key: Key, title: z.string().min(1).max(160), parent: Id.nullable().default(null) }),
    goal: z.strictObject({
      title: z.string().min(1).max(300),
      targetLevel: z.union([z.literal(4), z.literal(5)]).default(4),
    }),
    concepts: z.array(DraftConcept).min(1).max(10),
    /** Endpoints are a draft key in this proposal or an existing concept id. */
    edges: z
      .array(z.strictObject({ src: Id, dst: Id, kind: EdgeKind, rationale: z.string().min(1).max(400) }))
      .max(60)
      .default([]),
  })
  .superRefine((p, ctx) => {
    if (new Set(p.concepts.map((c) => c.key)).size !== p.concepts.length)
      ctx.addIssue({ code: 'custom', path: ['concepts'], message: 'concept keys must be unique' })
    for (const [i, c] of p.concepts.entries()) {
      if (new Set(c.tasks.map((t) => t.key)).size !== c.tasks.length)
        ctx.addIssue({ code: 'custom', path: ['concepts', i, 'tasks'], message: 'task keys must be unique' })
      if (!c.tasks.some((t) => t.kind === 'application' || t.kind === 'transfer'))
        ctx.addIssue({
          code: 'custom',
          path: ['concepts', i, 'tasks'],
          message: 'needs an application or transfer task, otherwise level 3 is unreachable',
        })
    }
  })
export type CrystallizedTopicProposal = z.infer<typeof CrystallizedTopicProposal>
export type CrystallizedTopicProposalInput = z.input<typeof CrystallizedTopicProposal>
