import { z } from 'zod'
import { Id } from './primitives.ts'

export const SIGNAL_MAX_BYTES = 1024

export const SignalReason = z.enum([
  'learner_requested_clarification',
  'learner_repeated_attempts',
  'learner_read_explanation',
])
export type SignalReason = z.infer<typeof SignalReason>

/**
 * The only write an external agent may make. No notes, links, code, timestamps or mastery fields.
 * Principal and time come from the authenticated transport, never from this body.
 */
export const ExternalSignalInput = z
  .strictObject({
    requestId: z.uuid(),
    conceptId: Id.optional(),
    topicLabel: z.string().trim().min(1).max(80).optional(),
    kind: z.enum(['exposure', 'struggle']),
    reason: SignalReason,
  })
  .superRefine((s, ctx) => {
    if ((s.conceptId === undefined) === (s.topicLabel === undefined))
      ctx.addIssue({ code: 'custom', message: 'give exactly one of conceptId or topicLabel' })
    if ((s.kind === 'exposure') !== (s.reason === 'learner_read_explanation'))
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'reason does not support this kind' })
  })
export type ExternalSignalInput = z.infer<typeof ExternalSignalInput>

export const SignalReceipt = z.strictObject({
  requestId: z.uuid(),
  status: z.enum(['accepted', 'coalesced', 'ignored']),
})
export type SignalReceipt = z.infer<typeof SignalReceipt>
