/**
 * Wire shapes for the daemon, transcribed from docs/api-contract.md.
 * Shared domain types come straight from @agora/contracts (type-only, so zod never ships to the browser).
 */
import type {
  ConceptProjection,
  EdgeKind,
  PublicProbe,
  SkillMapSnapshot,
  SocratesMood,
  StageAction,
  StageAnswer,
  TurnCommittedEvent,
} from '@agora/contracts'

export type {
  ConceptProjection,
  EdgeKind,
  PublicProbe,
  SkillMapSnapshot,
  SocratesMood,
  StageAction,
  StageAnswer,
  TurnCommittedEvent,
}

export interface Health {
  ok: true
  version: string
  dbPath: string
  activeProvider: string
}

export interface AuthStatus {
  authenticated: boolean
  pairingRequired: boolean
  csrfToken: string | null
}

export interface AuthGrant {
  authenticated: true
  csrfToken: string
}

export interface SessionSummary {
  id: string
  goalId: string
  goalTitle: string
  phase: string
  openProbeId: string | null
  turnCount: number
  updatedAt: number
}

export interface BrainOverview {
  graphRevision: number
  dueCount: number
  topics: Array<{ id: string; parent: string | null; title: string }>
  goals: Array<{ id: string; title: string; targetCount: number; metCount: number }>
  sessions: SessionSummary[]
  activeProvider: string
}

export interface AtlasConcept {
  id: string
  scope: string
  slug: string
  title: string
  definition: string
  topicIds: string[]
  ver: number
  projection: ConceptProjection
  isGoalTarget: boolean
  targetLevel: number | null
  inFrontier: boolean
}

export interface AtlasEdge {
  src: string
  dst: string
  kind: EdgeKind
  rationale: string
}

export interface BrainAtlas {
  graphRevision: number
  asOf: number
  activeGoalId: string | null
  goals: Array<{ id: string; title: string; targets: Array<{ conceptId: string; ver: number; level: number }> }>
  topics: Array<{ id: string; parent: string | null; title: string }>
  concepts: AtlasConcept[]
  edges: AtlasEdge[]
  frontier: {
    targetsMet: boolean
    frontierConceptIds: string[]
    reviewQueueIds: string[]
    repairQueueIds: string[]
  }
}

export type EvidenceKind = 'check' | 'cue' | 'claim' | 'void'

export interface EvidenceEntry {
  seq: number
  eventId: string
  atMs: number
  kind: EvidenceKind
  outcome?: string
  probeType?: string
  assistance?: string
  summary: string
  voided: boolean
}

export interface ConceptDetail {
  concept: { id: string; scope: string; slug: string; title: string; definition: string; ver: number }
  projection: ConceptProjection
  evidence: EvidenceEntry[]
  analogies: Array<{ conceptId: string; title: string; rationale: string; level: number }>
  prerequisites: Array<{ conceptId: string; title: string; kind: EdgeKind; level: number }>
}

export interface VoidResult {
  ok: true
  conceptId: string
  projection: ConceptProjection
}

/** One reliability bin of `GET /api/brain/calibration`. Null fields mean the bin is empty. */
export interface CalibrationBin {
  index: number
  lower: number
  upper: number
  count: number
  meanPredicted: number | null
  observedRate: number | null
  gap: number | null
  meanElapsedDays: number | null
}

/** Holdout recall calibration. Every metric is null while `sampleCount` is 0. */
export interface RecallCalibration {
  asOf: number
  sampleCount: number
  recalled: number
  baselineP: number
  brier: number | null
  baselineBrier: number | null
  skillDelta: number | null
  skillScore: number | null
  ece: number | null
  mce: number | null
  bins: CalibrationBin[]
}

export type VideoUnlockBody = { probeId: string; predictionText: string } | { probeId: string; requestId: string }

/** The post-checkpoint cut, released only after the prediction is locked on the daemon. */
export interface VideoUnlockResult {
  unlocked: true
  probeId: string
  lockedAt: number
  postCheckpointSrc: string
  postTranscript?: string
}

export type Resolution = { use: string } | 'new'

export interface StartInquiryBody {
  requestId: string
  message: string
  mode?: 'course' | 'explore'
  targetLevel?: 4 | 5
  goalId?: string
  resolutions?: Record<string, Resolution>
}

export interface Ambiguity {
  key: string
  term: string
  candidates: Array<{ conceptId: string; title: string; definition: string }>
}

export interface LearnerMessage {
  text: string
  submittedAt: number
  command?: string
}

export interface SessionDetail {
  id: string
  goalId: string
  goalTitle: string
  sessionRev: number
  phase: string
  mood: SocratesMood
  turns: TurnCommittedEvent[]
  openProbe: PublicProbe | null
  skillMap: SkillMapSnapshot
  focusConceptId: string | null
  learnerMessages: Record<string, LearnerMessage>
}

export type StartInquiryResult =
  | { kind: 'started'; session: SessionDetail }
  | { kind: 'disambiguation'; ambiguities: Ambiguity[] }

export interface ActionReceipt {
  ok: true
  n: number
  atMs: number
}

export type Command =
  | 'show_progress'
  | 'harder'
  | 'easier'
  | 'just_tell_me'
  | 'save_state'
  | 'focus_concept'
  | 'i_dont_recall'

export interface SubmissionBody {
  requestId: string
  probeId?: string | null
  text?: string
  stageAnswer?: StageAnswer
  usedHelp?: boolean
  command?: Command
  focusConceptId?: string
}

export interface SubmissionResult {
  receipt: { requestId: string; receivedAt: number; status: 'done' }
  turn: TurnCommittedEvent
  skillMap: SkillMapSnapshot
  savedState?: string
}

export type ProviderCaps = Record<string, unknown>

export interface ProviderInfo {
  id: string
  label: string
  available: boolean
  caps: ProviderCaps
  note?: string
}

export interface ProvidersResponse {
  active: string
  providers: ProviderInfo[]
}

export type StatusPhase = 'checking' | 'grading' | 'committed'

export interface StatusEvent {
  phase: StatusPhase
  requestId: string
}
