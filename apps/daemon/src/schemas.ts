import {
  Assistance,
  ConceptProjection,
  EdgeKind,
  EpochMs,
  Id,
  Level,
  MediaRef,
  Outcome,
  PublicProbe,
  SkillMapSnapshot,
  SocratesMood,
  StageAction,
  StageAnswer,
  Topic,
  TurnCommittedEvent,
} from '@agora/contracts'
import { GrantScope } from '@agora/brain-mcp/protocol'
import { ProviderCaps } from '@agora/provider-runtime'
import { Command, Resolution } from '@agora/tutor-engine'
import { z } from 'zod'
import { GrantPublicView } from './mcp-grants.ts'

/**
 * The wire shapes of docs/api-contract.md. They type the responses, describe them in the OpenAPI document, and
 * check them in the tests.
 */

const Count = z.int().nonnegative()

export const ErrorBody = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
})

export const Health = z.strictObject({
  ok: z.literal(true),
  version: z.string(),
  dbPath: z.string(),
  activeProvider: z.string(),
})

export const AuthStatus = z.strictObject({
  authenticated: z.boolean(),
  pairingRequired: z.boolean(),
  csrfToken: z.string().nullable(),
})
export const PairBody = z.strictObject({ secret: z.string().min(1).max(200) })
export const AuthGrant = z.strictObject({ authenticated: z.literal(true), csrfToken: z.string() })

export const SessionSummary = z.strictObject({
  id: Id,
  goalId: Id,
  goalTitle: z.string(),
  phase: z.string(),
  openProbeId: Id.nullable(),
  turnCount: Count,
  updatedAt: EpochMs,
})
export const SessionList = z.strictObject({ sessions: z.array(SessionSummary) })

export const Overview = z.strictObject({
  graphRevision: Count,
  dueCount: Count,
  topics: z.array(Topic),
  goals: z.array(z.strictObject({ id: Id, title: z.string(), targetCount: Count, metCount: Count })),
  sessions: z.array(SessionSummary),
  activeProvider: z.string(),
})
export type Overview = z.infer<typeof Overview>

const ConceptHead = {
  id: Id,
  scope: z.string(),
  slug: z.string(),
  title: z.string(),
  definition: z.string(),
}

export const Atlas = z.strictObject({
  graphRevision: Count,
  asOf: EpochMs,
  activeGoalId: Id.nullable(),
  goals: z.array(
    z.strictObject({
      id: Id,
      title: z.string(),
      targets: z.array(z.strictObject({ conceptId: Id, ver: z.int().positive(), level: Level })),
    }),
  ),
  topics: z.array(Topic),
  concepts: z.array(
    z.strictObject({
      ...ConceptHead,
      topicIds: z.array(Id),
      ver: z.int().positive(),
      projection: ConceptProjection,
      isGoalTarget: z.boolean(),
      targetLevel: Level.nullable(),
      inFrontier: z.boolean(),
    }),
  ),
  edges: z.array(z.strictObject({ src: Id, dst: Id, kind: EdgeKind, rationale: z.string() })),
  frontier: z.strictObject({
    targetsMet: z.boolean(),
    frontierConceptIds: z.array(Id),
    reviewQueueIds: z.array(Id),
    repairQueueIds: z.array(Id),
  }),
})
export type Atlas = z.infer<typeof Atlas>

export const EvidenceEntry = z.strictObject({
  seq: z.int().positive(),
  eventId: Id,
  atMs: EpochMs,
  kind: z.enum(['check', 'cue', 'claim', 'void']),
  outcome: Outcome.optional(),
  probeType: z.string().optional(),
  assistance: Assistance.optional(),
  summary: z.string(),
  voided: z.boolean(),
})
export type EvidenceEntry = z.infer<typeof EvidenceEntry>

export const ConceptDetail = z.strictObject({
  concept: z.strictObject({ ...ConceptHead, ver: z.int().positive() }),
  projection: ConceptProjection,
  evidence: z.array(EvidenceEntry),
  analogies: z.array(z.strictObject({ conceptId: Id, title: z.string(), rationale: z.string(), level: Level })),
  prerequisites: z.array(z.strictObject({ conceptId: Id, title: z.string(), kind: EdgeKind, level: Level })),
})
export type ConceptDetail = z.infer<typeof ConceptDetail>

export const VoidBody = z.strictObject({ reason: z.string().trim().min(1).max(2000) })
export const VoidResult = z.strictObject({ ok: z.literal(true), conceptId: Id, projection: ConceptProjection })

/** The request as documented. The engine applies the defaults and checks it again. */
export const InquiryBody = z.strictObject({
  requestId: Id,
  message: z.string().min(1).max(4000),
  mode: z.enum(['course', 'explore']).optional(),
  targetLevel: z.union([z.literal(4), z.literal(5)]).optional(),
  goalId: Id.optional(),
  resolutions: z.record(z.string(), Resolution).optional(),
})

export const SessionDetail = z.strictObject({
  id: Id,
  goalId: Id,
  goalTitle: z.string(),
  sessionRev: Count,
  phase: z.string(),
  mood: SocratesMood,
  turns: z.array(TurnCommittedEvent),
  openProbe: PublicProbe.nullable(),
  skillMap: SkillMapSnapshot,
  focusConceptId: Id.nullable(),
  learnerMessages: z.record(
    z.string(),
    z.strictObject({ text: z.string(), submittedAt: EpochMs, command: z.string().optional() }),
  ),
})

export const InquiryResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('started'), session: SessionDetail }),
  z.strictObject({
    kind: z.literal('disambiguation'),
    ambiguities: z.array(
      z.strictObject({
        key: z.string(),
        term: z.string(),
        candidates: z.array(z.strictObject({ conceptId: Id, title: z.string(), definition: z.string() })),
      }),
    ),
  }),
])

export const ActionBody = z.strictObject({ probeId: Id, mount: Id, action: StageAction })
export const ActionReceipt = z.strictObject({ ok: z.literal(true), n: z.int().positive(), atMs: EpochMs })

export const SubmissionBody = z.strictObject({
  requestId: Id,
  probeId: Id.nullish(),
  text: z.string().max(16_000).optional(),
  stageAnswer: StageAnswer.optional(),
  usedHelp: z.boolean().optional(),
  command: Command.optional(),
  focusConceptId: Id.optional(),
})
export const SubmissionResult = z.strictObject({
  receipt: z.strictObject({ requestId: Id, receivedAt: EpochMs, status: z.literal('done') }),
  turn: TurnCommittedEvent,
  skillMap: SkillMapSnapshot,
  savedState: z.string().optional(),
})

export const StatusEvent = z.strictObject({ phase: z.enum(['checking', 'grading', 'committed']), requestId: Id })

export const ProviderList = z.strictObject({
  active: z.string(),
  providers: z.array(
    z.strictObject({
      id: z.string(),
      label: z.string(),
      available: z.boolean(),
      caps: ProviderCaps,
      note: z.string().optional(),
    }),
  ),
})
export const SelectBody = z.strictObject({ providerId: z.string().min(1).max(100) })
export const Selected = z.strictObject({ active: z.string() })

export const GrantList = z.strictObject({
  /** Where agents connect. Null while the socket is off. */
  socketPath: z.string().nullable(),
  grants: z.array(GrantPublicView),
})
export const GrantBody = z
  .strictObject({
    label: z.string().trim().min(1).max(60).regex(/^\P{C}*$/u, 'use printable characters'),
    scopes: z.array(GrantScope).min(1).max(GrantScope.options.length),
    allowedSubjects: z
      .union([z.literal('*'), z.array(Id).min(1).max(100)])
      .optional()
      .describe('Topic ids, or "*" for every subject. Required with read:progress. Without it the other scopes cover every subject.'),
  })
  .superRefine((g, ctx) => {
    if (g.scopes.includes('read:progress') && g.allowedSubjects === undefined)
      ctx.addIssue({ code: 'custom', path: ['allowedSubjects'], message: 'choose which subjects this connection may read progress for' })
  })
export const GrantCreated = z.strictObject({
  grant: GrantPublicView,
  token: z.string().describe('Shown only here. The daemon keeps a hash of it.'),
  snippet: z.string().describe('MCP configuration to paste into the agent, with the token in it'),
})
export const MuteBody = z.strictObject({ muted: z.boolean() })
export const GrantChanged = z.strictObject({ ok: z.literal(true), grant: GrantPublicView })

// --- Stage tiers -----------------------------------------------------------

/**
 * A locked prediction releases the post-checkpoint cut: either the prediction text, recorded first and never
 * changed, or the request id of an answer already submitted on the same probe.
 */
export const VideoUnlockBody = z.union([
  z.strictObject({ probeId: Id, predictionText: z.string().trim().min(1).max(2000) }),
  z.strictObject({ probeId: Id, requestId: Id }),
])
export type VideoUnlockBody = z.infer<typeof VideoUnlockBody>
export const VideoUnlockResult = z.strictObject({
  unlocked: z.literal(true),
  probeId: Id,
  lockedAt: EpochMs,
  postCheckpointSrc: MediaRef,
  postTranscript: z.string().max(32_000).optional(),
})
export type VideoUnlockResult = z.infer<typeof VideoUnlockResult>

const Probability = z.number().min(0).max(1)

export const CalibrationBin = z.strictObject({
  index: Count,
  lower: Probability,
  upper: Probability,
  count: Count,
  meanPredicted: Probability.nullable(),
  observedRate: Probability.nullable(),
  gap: Probability.nullable(),
  meanElapsedDays: z.number().nonnegative().nullable(),
})

/** Holdout recall calibration. Every metric is null until a second scored review of some objective exists. */
export const Calibration = z.strictObject({
  asOf: EpochMs,
  sampleCount: Count,
  recalled: Count,
  /** The fixed-interval baseline forecast. */
  baselineP: Probability,
  brier: Probability.nullable(),
  baselineBrier: Probability.nullable(),
  /** baselineBrier − brier. Positive means the FSRS forecast beats the baseline. */
  skillDelta: z.number().min(-1).max(1).nullable(),
  /** 1 − brier / baselineBrier. */
  skillScore: z.number().max(1).nullable(),
  ece: Probability.nullable(),
  mce: Probability.nullable(),
  bins: z.array(CalibrationBin),
})
export type Calibration = z.infer<typeof Calibration>
