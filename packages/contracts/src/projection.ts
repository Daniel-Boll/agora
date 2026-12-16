import { z } from 'zod'
import { Concept, DiagnosticHint, Edge, Goal, Topic } from './ontology.ts'
import { Assistance, Capability, EpochMs, Id, Level, Rating } from './primitives.ts'

export const FacetSummary = z.strictObject({
  /** Definite graded observations of this facet. Zero means untested, which is not the same as failed. */
  attempts: z.int().nonnegative(),
  /** Passes that qualify as evidence. */
  passes: z.int().nonnegative(),
  /** Passes with help, on a tainted episode, or otherwise ineligible for credit. */
  assistedPasses: z.int().nonnegative(),
  lastResult: z.enum(['pass', 'partial', 'fail']).nullable(),
  lastAssistance: Assistance.nullable(),
  lastAt: EpochMs.nullable(),
})
export type FacetSummary = z.infer<typeof FacetSummary>

export const RecallReviewRecord = z.strictObject({
  eventId: Id,
  seq: z.int().positive(),
  atMs: EpochMs,
  rating: Rating,
  /** R immediately before this review. Null for the first. */
  forecast: z.number().nullable(),
  stability: z.number().positive(),
  difficulty: z.number().min(1).max(10),
  intervalDays: z.int().positive(),
})
export type RecallReviewRecord = z.infer<typeof RecallReviewRecord>

/** Recall of one retrieval objective. It says nothing about the rest of the concept. */
export const RecallStateView = z.strictObject({
  objectiveId: Id,
  profile: z.string(),
  stability: z.number().positive(),
  difficulty: z.number().min(1).max(10),
  lastReviewAt: EpochMs,
  dueAt: EpochMs,
  intervalDays: z.int().positive(),
  lapses: z.int().nonnegative(),
  lastRating: Rating,
  previouslyRecalled: z.boolean(),
  /** Hidden until the first successful retrieval. Until then the clock is only a follow-up schedule. */
  estimatedRecall: z.number().min(0).max(1).nullable(),
  due: z.boolean(),
  stale: z.boolean(),
  history: z.array(RecallReviewRecord),
})
export type RecallStateView = z.infer<typeof RecallStateView>

export const ClaimStatus = z.enum(['suspected', 'active', 'challenged', 'resolved'])
export type ClaimStatus = z.infer<typeof ClaimStatus>

export const MisconceptionView = z.strictObject({
  code: Id,
  statement: z.string(),
  critical: z.boolean(),
  status: ClaimStatus,
  /** Confirmed, critical and unresolved. Blocks levels 4, 5 and completion. */
  blocking: z.boolean(),
  occurrences: z.int().nonnegative(),
  recurrences: z.int().nonnegative(),
  firstSeenAt: EpochMs,
  lastSeenAt: EpochMs,
  resolvedAt: EpochMs.nullable(),
  transitions: z.array(
    z.strictObject({ status: ClaimStatus, eventId: Id, seq: z.int().positive(), atMs: EpochMs }),
  ),
})
export type MisconceptionView = z.infer<typeof MisconceptionView>

export const RepairObjective = z.strictObject({
  id: Id,
  capabilities: z.array(Capability).min(1),
  /** Capabilities still waiting for a direct unaided retest. */
  remaining: z.array(Capability),
  criterionIds: z.array(Id),
  sourceEventId: Id,
  openedAt: EpochMs,
  clearedBy: Id.nullable(),
  clearedAt: EpochMs.nullable(),
})
export type RepairObjective = z.infer<typeof RepairObjective>

export const LevelTransition = z.strictObject({
  eventId: Id,
  seq: z.int().positive(),
  atMs: EpochMs,
  from: Level,
  to: Level,
  reason: z.enum(['promotion', 'failed_review']),
  /** The two checks that earned a promotion. Empty for a demotion. */
  witnesses: z.array(Id),
})
export type LevelTransition = z.infer<typeof LevelTransition>

/** A qualified pass that can still pair with the next one. */
export const PendingWitness = z.strictObject({
  eventId: Id,
  seq: z.int().positive(),
  atMs: EpochMs,
  family: Id,
  capabilities: z.array(Capability),
  cold: z.boolean(),
  strong: z.boolean(),
  assistance: Assistance,
})
export type PendingWitness = z.infer<typeof PendingWitness>

export const Support = z.strictObject({
  /** All graded checks, qualifying or not. */
  checks: z.int().nonnegative(),
  qualifiedPasses: z.int().nonnegative(),
  /** Qualified passes that differ in both episode and family. */
  independentChecks: z.int().nonnegative(),
  coldRecalls: z.int().nonnegative(),
  latestCheckAt: EpochMs.nullable(),
  pendingWitnesses: z.array(PendingWitness),
})
export type Support = z.infer<typeof Support>

export const ConceptProjection = z.strictObject({
  conceptId: Id,
  ver: z.int().positive(),
  throughSeq: z.int().nonnegative(),
  /** False until a direct check is graded. Display "unassessed" rather than zero. */
  assessed: z.boolean(),
  level: Level,
  peak: Level,
  /** A confirmed critical contradiction is open against an earned level. */
  contested: z.boolean(),
  /** Can serve as a satisfied prerequisite at the reference time. */
  ready: z.boolean(),
  /** At the reference time, a fresh recall would count as coming from memory. False soon after related work. */
  recallReady: z.boolean(),
  support: Support,
  facets: z.strictObject({
    recall: FacetSummary,
    explanation: FacetSummary,
    application: FacetSummary,
    critique: FacetSummary,
  }),
  recallState: RecallStateView.nullable(),
  claims: z.array(MisconceptionView),
  repairs: z.array(RepairObjective),
  hints: z.array(DiagnosticHint),
  transitions: z.array(LevelTransition),
  /** Placement checks waiting for their batch to close. */
  pendingPlacement: z.int().nonnegative(),
})
export type ConceptProjection = z.infer<typeof ConceptProjection>

export const SkillMapNode = z.strictObject({
  concept: Concept,
  projection: ConceptProjection,
  /** Last passive mention from another tool. An annotation beside the level, never part of it. */
  encounteredAt: EpochMs.nullable(),
})
export type SkillMapNode = z.infer<typeof SkillMapNode>

export const SkillMapSnapshot = z.strictObject({
  graphRevision: z.int().nonnegative(),
  asOf: EpochMs,
  throughSeq: z.int().nonnegative(),
  topics: z.array(Topic),
  memberships: z.array(z.strictObject({ topicId: Id, conceptId: Id })),
  nodes: z.array(SkillMapNode),
  edges: z.array(Edge),
  goal: Goal.nullable(),
  /** round(100 * sum(level) / (5 * n)) over the goal's targets, or every node without a goal. */
  scaleProgress: z.int().min(0).max(100),
  unsampledCount: z.int().nonnegative(),
})
export type SkillMapSnapshot = z.infer<typeof SkillMapSnapshot>
