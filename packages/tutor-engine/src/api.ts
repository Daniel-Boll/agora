import { Id, StageAnswer, type PublicProbe, type SkillMapSnapshot, type SocratesMood, type TurnCommittedEvent } from '@agora/contracts'
import { z } from 'zod'

export const Command = z.enum([
  'show_progress',
  'harder',
  'easier',
  'just_tell_me',
  'save_state',
  'focus_concept',
  'i_dont_recall',
])
export type Command = z.infer<typeof Command>

export const Resolution = z.union([z.strictObject({ use: Id }), z.literal('new')])

export const InquiryRequest = z.strictObject({
  requestId: Id,
  /** What the learner wants, in their own words. */
  message: z.string().trim().min(1).max(4000),
  mode: z.enum(['course', 'explore']).default('course'),
  /** 4 is independent use. 5 is full mastery. */
  targetLevel: z.union([z.literal(4), z.literal(5)]).default(4),
  /** Opens an existing goal instead of creating one. */
  goalId: Id.optional(),
  /** Answers to an earlier disambiguation, by concept key. */
  resolutions: z.record(z.string(), Resolution).optional(),
})
export type InquiryRequest = z.infer<typeof InquiryRequest>
export type InquiryRequestInput = z.input<typeof InquiryRequest>

export const SubmissionRequest = z
  .strictObject({
    requestId: Id,
    probeId: Id.nullish(),
    text: z.string().max(16_000).optional(),
    stageAnswer: StageAnswer.optional(),
    /** The learner says they used something outside this conversation. */
    usedHelp: z.boolean().optional(),
    command: Command.optional(),
    focusConceptId: Id.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.command === undefined && r.stageAnswer === undefined && !r.text?.trim())
      ctx.addIssue({ code: 'custom', message: 'send an answer or a command' })
    if (r.command === 'focus_concept' && r.focusConceptId === undefined)
      ctx.addIssue({ code: 'custom', path: ['focusConceptId'], message: 'focus_concept needs a concept' })
  })
export type SubmissionRequest = z.infer<typeof SubmissionRequest>

export interface LearnerMessage {
  text: string
  submittedAt: number
  command?: string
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

export interface Ambiguity {
  key: string
  term: string
  candidates: { conceptId: string; title: string; definition: string }[]
}

export type InquiryResult =
  | { kind: 'started'; session: SessionDetail }
  | { kind: 'disambiguation'; ambiguities: Ambiguity[] }

export interface SubmissionResult {
  receipt: { requestId: string; receivedAt: number; status: 'done' }
  turn: TurnCommittedEvent
  skillMap: SkillMapSnapshot
  savedState?: string
}

/** Progress of one request, for an unobtrusive pending state. Carries no content. */
export interface StatusUpdate {
  sessionId: string
  requestId: string
  phase: 'checking' | 'grading' | 'committed'
}
