import { z } from 'zod'
import { ClaimStatus, SkillMapSnapshot } from './projection.ts'
import { PublicProbe } from './learning.ts'
import { EpochMs, Id, Level, Outcome, ResponseKind } from './primitives.ts'
import { StageArtifact } from './stage.ts'

export const SocratesMood = z.enum(['contemplative', 'probing', 'skeptical', 'breakthrough'])
export type SocratesMood = z.infer<typeof SocratesMood>

export const ProgressBlock = z.strictObject({
  type: z.literal('progress'),
  text: z.string().min(1).max(600),
  outcome: Outcome.nullable(),
})
export const ExplanationBlock = z.strictObject({
  type: z.literal('explanation'),
  text: z.string().min(1).max(1200),
  /** Records whether this text gives away a key step, which taints the episode. */
  reveals: z.boolean(),
})
export const StageBlock = z.strictObject({
  type: z.literal('stage'),
  mount: Id,
  artifact: StageArtifact,
  readOnly: z.boolean(),
})
export const SkillMapBlock = z.strictObject({ type: z.literal('skill_map'), snapshot: SkillMapSnapshot })
export const AskBlock = z.strictObject({
  type: z.literal('ask'),
  templateId: Id,
  slots: z.record(z.string(), z.string().max(400)),
  /** Rendered from the template. One task, nothing after it. */
  text: z.string().min(1).max(2000),
  responseKind: ResponseKind,
  probeId: Id,
})
export type AskBlock = z.infer<typeof AskBlock>

export const TurnBlock = z.discriminatedUnion('type', [
  ProgressBlock,
  ExplanationBlock,
  StageBlock,
  SkillMapBlock,
  AskBlock,
])
export type TurnBlock = z.infer<typeof TurnBlock>

/** At most one question, and it ends the turn. */
export const TurnBlocks = z.array(TurnBlock).superRefine((blocks, ctx) => {
  const asks = blocks.flatMap((b, i) => (b.type === 'ask' ? [i] : []))
  if (asks.length > 1) ctx.addIssue({ code: 'custom', message: 'a turn asks at most one question' })
  if (asks.length === 1 && asks[0] !== blocks.length - 1)
    ctx.addIssue({ code: 'custom', path: [asks[0]!], message: 'the question must end the turn' })
})

export const ConceptDiff = z.strictObject({
  conceptId: Id,
  ver: z.int().positive(),
  level: z.strictObject({ from: Level, to: Level }).nullable(),
  peak: z.strictObject({ from: Level, to: Level }).nullable(),
  /** Events that caused the level change. */
  witnesses: z.array(Id),
  recall: z
    .strictObject({ dueFrom: EpochMs.nullable(), dueTo: EpochMs.nullable(), lapses: z.int().nonnegative() })
    .nullable(),
  claims: z.array(
    z.strictObject({ code: Id, from: ClaimStatus.nullable(), to: ClaimStatus.nullable() }),
  ),
  repairsOpened: z.array(Id),
  repairsCleared: z.array(Id),
  hintsAdded: z.array(z.strictObject({ reason: z.string(), via: Id })),
})
export type ConceptDiff = z.infer<typeof ConceptDiff>

export const BrainDiff = z.strictObject({
  graphRevision: z.int().nonnegative(),
  fromSeq: z.int().nonnegative(),
  toSeq: z.int().nonnegative(),
  concepts: z.array(ConceptDiff),
})
export type BrainDiff = z.infer<typeof BrainDiff>

export const TurnCommittedEvent = z
  .strictObject({
    type: z.literal('TurnCommitted'),
    cursor: z.int().positive(),
    sessionId: Id,
    sessionRev: z.int().positive(),
    requestId: Id,
    committedAt: EpochMs,
    blocks: TurnBlocks,
    brainDiff: BrainDiff,
    openProbeId: Id.nullable(),
    openProbe: PublicProbe.nullable(),
    mood: SocratesMood,
  })
  .superRefine((t, ctx) => {
    const ask = t.blocks.find((b) => b.type === 'ask')
    if ((ask?.probeId ?? null) !== t.openProbeId || (t.openProbe?.probeId ?? null) !== t.openProbeId)
      ctx.addIssue({ code: 'custom', path: ['openProbeId'], message: 'question and open probe must match' })
  })
export type TurnCommittedEvent = z.infer<typeof TurnCommittedEvent>

/** The response without the cursor, which the outbox assigns. */
export type TurnResponse = Omit<TurnCommittedEvent, 'cursor'>
