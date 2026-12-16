import { z } from 'zod'

/**
 * What an adapter can prove about its backend. These are facts to plan around, not settings: a weaker backend
 * stays weaker however it is asked.
 */
export const ProviderCaps = z.strictObject({
  /** `replace`: our instructions are the only ones. `append`: the learner's own global instructions still apply. */
  instructions: z.enum(['replace', 'append', 'input-only']),
  /** `schema`: the backend enforces the output shape. `validated-text`: only we check it. */
  structured: z.enum(['schema', 'validated-text']),
  resume: z.boolean(),
  cancellation: z.boolean(),
  /** True only when the model is offered no tools at all. */
  toolIsolation: z.boolean(),
  mcp: z.enum(['none', 'explicit-list']),
})
export type ProviderCaps = z.infer<typeof ProviderCaps>

export interface ProviderStatus {
  available: boolean
  binaryVersion: string | null
  caps: ProviderCaps
  /** Why it is unavailable, or a limitation the learner should know. */
  note?: string
}

/** One attempt at one job, bound to everything needed to judge whether its output still applies. */
export interface BoundRequest {
  requestId: string
  /** New for every retry. Events from an older attempt are ignored. */
  attemptId: string
  /** Digest of the instructions and grading policy. */
  policyHash: string
  /** Fixed, versioned instruction prefix. Never contains learner text. */
  instructions: string
  /** JSON Schema of the only acceptable output. */
  schema: Record<string, unknown>
  /** The changing context. Learner text appears here as data only. */
  data: unknown
  /** Wall-clock time in ms, after which the result is worthless. */
  deadline: number
}

export type ProviderErrorCode =
  | 'unavailable'
  | 'unauthenticated'
  | 'quota'
  | 'timeout'
  | 'cancelled'
  | 'denied_tool'
  | 'malformed'
  | 'crash'

export type ProviderEvent = { attemptId: string } & (
  | { type: 'ready'; binaryVersion: string | null }
  | { type: 'textDelta'; text: string }
  | { type: 'result'; value: unknown }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'deniedTool'; tool: string }
  | { type: 'error'; code: ProviderErrorCode; message: string }
  /** Always last, exactly once. */
  | { type: 'terminal'; status: 'completed' | 'failed' | 'cancelled' }
)

/** Omit over a union, one member at a time. */
export type EventBody = ProviderEvent extends infer E ? (E extends ProviderEvent ? Omit<E, 'attemptId'> : never) : never

export interface ProviderHandle {
  id: string
  policyHash: string
}

export interface TutorProvider {
  readonly id: string
  readonly label: string
  /** Never throws. A missing, broken or signed-out binary is a status, not an exception. */
  probe(): Promise<ProviderStatus>
  open(policyHash: string, resumeHandle?: string): Promise<ProviderHandle>
  run(handle: ProviderHandle, request: BoundRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>
  close(handle: ProviderHandle): Promise<void>
  /** Reaps every owned process. */
  dispose?(): Promise<void>
}
