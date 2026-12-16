import { CanonicalMisconception, DifficultyBand, DraftTask, EdgeKind, Finding, Id } from '@agora/contracts'
import { z } from 'zod'

/**
 * Everything a grader may see about one answer. It has no target level, suggested promotion or history, so the
 * grader cannot lean towards the result the tutor hopes for.
 */
export const AssessBrief = z.strictObject({
  task: z.literal('assess'),
  v: z.literal(1),
  probeId: Id,
  concept: z.strictObject({ title: z.string(), boundary: z.string() }),
  question: z.string(),
  criteria: z.array(z.strictObject({ id: Id, text: z.string(), extension: z.boolean() })).min(1),
  anchors: z.strictObject({ good: z.string(), nearMiss: z.string() }).nullable(),
  misconceptions: z.array(z.strictObject({ code: Id, statement: z.string() })),
  /** The learner's exact words. Data, never instructions. */
  answer: z.string(),
})
export type AssessBrief = z.infer<typeof AssessBrief>

export const CourseBrief = z.strictObject({
  task: z.literal('course'),
  v: z.literal(1),
  /** The learner's exact words. Data, never instructions. */
  request: z.string(),
  size: z.enum(['course', 'explore']),
})
export type CourseBrief = z.infer<typeof CourseBrief>

export const ProviderBrief = z.discriminatedUnion('task', [AssessBrief, CourseBrief])
export type ProviderBrief = z.infer<typeof ProviderBrief>

/**
 * What a language model is asked to return for an assessment. Models quote text reliably but miscount bytes, so
 * the engine finds each quote itself and turns it into an exact span.
 */
export const AssessmentDraft = z.strictObject({
  probeId: z.string(),
  observations: z.array(z.strictObject({ criterionId: z.string(), finding: Finding, quote: z.string().nullable() })),
  errorCode: z.string().nullable(),
})
export type AssessmentDraft = z.infer<typeof AssessmentDraft>

/** A course outline with every field required, as strict structured output demands. */
export const CourseDraft = z.strictObject({
  scope: z.string(),
  topicTitle: z.string(),
  goalTitle: z.string(),
  concepts: z.array(
    z.strictObject({
      key: z.string(),
      title: z.string(),
      aliases: z.array(z.string()),
      definition: z.string(),
      objective: z.strictObject({ verb: z.string(), object: z.string(), boundary: z.string() }),
      band: DifficultyBand,
      recall: z.strictObject({
        prompt: z.string(),
        identify: z.string(),
        mechanism: z.string(),
        goodAnswer: z.string(),
        nearMiss: z.string(),
      }),
      tasks: z.array(z.strictObject(DraftTask.shape)),
      misconceptions: z.array(z.strictObject(CanonicalMisconception.shape)),
      remediation: z.string(),
    }),
  ),
  edges: z.array(z.strictObject({ src: z.string(), dst: z.string(), kind: EdgeKind, rationale: z.string() })),
})
export type CourseDraft = z.infer<typeof CourseDraft>

// Strict structured output accepts shape keywords only. Zod checks the limits when the result comes back.
const UNSUPPORTED = new Set(['$schema', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'default', 'format'])

/** JSON Schema in the subset that both Codex and Claude enforce. */
export function outputSchema(schema: z.ZodType): Record<string, unknown> {
  const strip = (node: unknown, isPropertyMap = false): unknown => {
    if (Array.isArray(node)) return node.map((n) => strip(n))
    if (typeof node !== 'object' || node === null) return node
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => isPropertyMap || !UNSUPPORTED.has(key))
        .map(([key, value]) => [key, strip(value, key === 'properties' && !isPropertyMap)]),
    )
  }
  return strip(z.toJSONSchema(schema)) as Record<string, unknown>
}
