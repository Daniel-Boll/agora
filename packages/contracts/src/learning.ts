import { z } from 'zod'
import { CriterionSpec, ValidatorRef } from './ontology.ts'
import {
  Assistance,
  DifficultyBand,
  EpochMs,
  Id,
  Outcome,
  Rating,
  ResponseKind,
  Sha256Hex,
} from './primitives.ts'
import { StageAnswer, StageArtifact } from './stage.ts'

export const ProbePhase = z.enum(['placement', 'teaching', 'review', 'challenge', 'final', 'practice'])
export type ProbePhase = z.infer<typeof ProbePhase>

/**
 * The immutable contract of one question, frozen when it is issued. Private to the daemon: it holds the
 * seed, the rubric and the error codes. Send `PublicProbe` to a client.
 */
export const ProbeSpec = z
  .strictObject({
    v: z.literal(1),
    probeId: Id,
    sessionId: Id,
    conceptId: Id,
    ver: z.int().positive(),
    graphRev: z.int().positive(),
    policy: Id,
    family: Id,
    /** Root attempt. A retry, reworded question or follow-up on one scenario keeps its episode. */
    episode: Id,
    /** Identifies the concrete scenario. An instance seen before cannot earn credit again. */
    instance: Id,
    seed: z.string().nullable(),
    phase: ProbePhase,
    placement: z.strictObject({ batchId: Id, closes: z.boolean() }).nullable(),
    /** Integrative problems belong to the course result and never move a concept. */
    courseOnly: z.boolean(),
    band: DifficultyBand,
    /** Beyond the learner's current claim on purpose. A miss cannot demote. */
    stretch: z.boolean(),
    /** Set before asking: this question re-checks an already earned capability. */
    review: z.boolean(),
    targetLevel: z.int().min(1).max(5),
    responseKind: ResponseKind,
    retrieval: z.boolean(),
    recallObjective: Id.nullable(),
    criteria: z.array(CriterionSpec).min(1),
    discriminates: z.array(Id),
    /** Open misconceptions this task is built to test. */
    claimTests: z.array(Id),
    /** Other concepts whose target claim this task gives away. */
    reveals: z.array(Id),
    /** One-hop hard neighbors when the probe was issued. Frozen so a later edge edit cannot change the past. */
    hardNeighbors: z.array(Id),
    validator: ValidatorRef,
    prompt: z.string().min(1),
    stage: StageArtifact.nullable(),
    issuedAt: EpochMs,
  })
  .superRefine((p, ctx) => {
    if ((p.phase === 'placement') !== (p.placement !== null))
      ctx.addIssue({ code: 'custom', path: ['placement'], message: 'placement probes need a batch' })
    if (p.responseKind === 'stage' && !p.stage)
      ctx.addIssue({ code: 'custom', path: ['stage'], message: 'stage responses need an artifact' })
    if (p.recallObjective !== null && !p.retrieval)
      ctx.addIssue({ code: 'custom', path: ['recallObjective'], message: 'only a retrieval can score recall' })
  })
export type ProbeSpec = z.infer<typeof ProbeSpec>

/** What a client may see before the answer is locked. */
export const PublicProbe = z.strictObject({
  probeId: Id,
  conceptId: Id,
  responseKind: ResponseKind,
  prompt: z.string(),
  stage: StageArtifact.nullable(),
})
export type PublicProbe = z.infer<typeof PublicProbe>

export const LearnerSignals = z.strictObject({
  /** Visible self-correction before any feedback. */
  selfCorrected: z.boolean().default(false),
  reportedDifficulty: z.boolean().default(false),
  /** The learner said it was effortless. Never inferred from speed or length. */
  effortless: z.boolean().default(false),
  usedOutsideHelp: z.boolean().default(false),
})
export type LearnerSignals = z.infer<typeof LearnerSignals>

export const SubmissionResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(16_000) }),
  z.strictObject({ kind: z.literal('choice'), choiceIds: z.array(Id).min(1).max(8) }),
  z.strictObject({
    kind: z.literal('stage'),
    answer: StageAnswer,
    /** The frozen action prefix the learner submitted from. */
    prefix: z.strictObject({ mount: Id, through: z.int().nonnegative(), digest: Sha256Hex }).nullable(),
  }),
  z.strictObject({ kind: z.literal('dont_know') }),
])
export type SubmissionResponse = z.infer<typeof SubmissionResponse>

export const SubmissionInput = z.strictObject({
  requestId: Id,
  sessionId: Id,
  probeId: Id,
  baseSessionRev: z.int().nonnegative(),
  response: SubmissionResponse,
  signals: LearnerSignals.default({
    selfCorrected: false,
    reportedDifficulty: false,
    effortless: false,
    usedOutsideHelp: false,
  }),
})
export type SubmissionInput = z.infer<typeof SubmissionInput>

/** Byte offsets into the exact stored UTF-8 input, or a receipt from a trusted runner. */
export const EvidenceRef = z.union([
  z.strictObject({ startByte: z.int().nonnegative(), endByte: z.int().positive() }),
  z.strictObject({ receiptId: Id }),
])
export type EvidenceRef = z.infer<typeof EvidenceRef>

export const Finding = z.enum(['met', 'missing', 'contradicted', 'unclear'])
export type Finding = z.infer<typeof Finding>

export const CriterionObservation = z.strictObject({
  criterionId: Id,
  finding: Finding,
  evidence: EvidenceRef.nullable(),
})
export type CriterionObservation = z.infer<typeof CriterionObservation>

/** A grader's structured opinion. It carries no outcome, level or verdict: the reducer derives those. */
export const AssessmentProposal = z.strictObject({
  probeId: Id,
  observations: z.array(CriterionObservation).min(1).max(32),
  errorCode: Id.nullable(),
  candidates: z
    .array(
      z.strictObject({
        moveId: Id,
        templateId: Id,
        slots: z.record(z.string(), z.string().max(400)),
      }),
    )
    .max(8),
})
export type AssessmentProposal = z.infer<typeof AssessmentProposal>

/** Output of a trusted server-side validator. */
export const GradeReceipt = z.strictObject({
  receiptId: Id,
  validator: ValidatorRef,
  /** Binds the result to the scenario and the exact submitted answer. */
  digest: Sha256Hex,
  observations: z.array(z.strictObject({ criterionId: Id, finding: Finding })).min(1),
  errorCode: Id.nullable(),
})
export type GradeReceipt = z.infer<typeof GradeReceipt>

export const GradedCriterion = CriterionSpec.extend({
  finding: Finding,
  evidence: EvidenceRef.nullable(),
})
export type GradedCriterion = z.infer<typeof GradedCriterion>

export const CheckPayload = z.strictObject({
  kind: z.literal('check'),
  v: z.literal(1),
  sessionId: Id,
  graphRev: z.int().positive(),
  family: Id,
  episode: Id,
  instance: Id,
  inputDigest: z.string().min(1),
  phase: ProbePhase,
  placement: z.strictObject({ batchId: Id, closes: z.boolean() }).nullable(),
  courseOnly: z.boolean(),
  band: DifficultyBand,
  stretch: z.boolean(),
  review: z.boolean(),
  targetLevel: z.int().min(1).max(5),
  responseKind: ResponseKind,
  retrieval: z.boolean(),
  recallObjective: Id.nullable(),
  /** Help visible before this submission. */
  aid: z.array(z.strictObject({ level: Assistance.exclude(['none']), atMs: EpochMs, ref: z.string() })),
  criteria: z.array(GradedCriterion).min(1),
  error: z
    .strictObject({
      code: Id,
      evidence: EvidenceRef.nullable(),
      /** A trusted validator attributed this failure to exactly this belief. */
      discriminating: z.boolean(),
    })
    .nullable(),
  claimTests: z.array(Id),
  reveals: z.array(Id),
  hardNeighbors: z.array(Id),
  signals: LearnerSignals,
  validator: ValidatorRef,
  receiptDigest: Sha256Hex.nullable(),
  /** False when the question, output or grading could not be trusted. */
  graded: z.boolean(),
  /** What the reducer concluded at commit time. Audit only: replay derives it again. */
  audit: z
    .strictObject({ outcome: Outcome, cold: z.boolean(), rating: Rating.nullable(), reasons: z.array(z.string()) })
    .nullable(),
})
export type CheckPayload = z.infer<typeof CheckPayload>

export const CuePayload = z.strictObject({
  kind: z.literal('cue'),
  v: z.literal(1),
  cue: z.enum(['taught', 'scaffold', 'revealed', 'solution_opened', 'mention']),
  /** Taints the rest of this episode when the cue gave something away. */
  episode: Id.nullable(),
  family: Id.nullable(),
  /** Other concepts the same material gave away. */
  alsoReveals: z.array(Id),
  ref: z.string().nullable(),
})
export type CuePayload = z.infer<typeof CuePayload>

/**
 * A proposal about a belief. It can open suspicion or mark that a counterexample was posed. Only checks can
 * confirm or resolve a claim.
 */
export const ClaimPayload = z.strictObject({
  kind: z.literal('claim'),
  v: z.literal(1),
  code: Id,
  op: z.enum(['suspect', 'challenge']),
  source: z.enum(['grader', 'curator', 'learner']),
  causeEventId: Id.nullable(),
})
export type ClaimPayload = z.infer<typeof ClaimPayload>

export const VoidPayload = z.strictObject({
  kind: z.literal('void'),
  v: z.literal(1),
  reason: z.enum(['grade_disputed', 'outside_help', 'technical_failure', 'recorded_in_error']),
  actor: z.string().min(1),
  note: z.string().max(400).nullable(),
})
export type VoidPayload = z.infer<typeof VoidPayload>

export const EvidenceEventPayload = z.discriminatedUnion('kind', [
  CheckPayload,
  CuePayload,
  ClaimPayload,
  VoidPayload,
])
export type EvidenceEventPayload = z.infer<typeof EvidenceEventPayload>

/** One row of the append-only ledger. */
export const EvidenceEvent = z.strictObject({
  seq: z.int().positive(),
  eventId: Id,
  conceptId: Id,
  ver: z.int().positive(),
  atMs: EpochMs,
  submissionId: Id.nullable(),
  probeId: Id.nullable(),
  voids: z.int().positive().nullable(),
  policy: Id,
  payload: EvidenceEventPayload,
})
export type EvidenceEvent = z.infer<typeof EvidenceEvent>
