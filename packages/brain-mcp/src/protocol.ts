import { fileURLToPath } from 'node:url'
import { ExternalSignalInput, Id, Level } from '@agora/contracts'
import { z } from 'zod'

/**
 * Everything an external agent can ask of the Brain. The daemon answers only the methods in `TOOLS` and the shim
 * offers only those, so a privileged command has nowhere to exist. Both sides check every message against this file.
 */

export const GrantScope = z.enum(['read:catalog', 'read:progress', 'write:signal'])
export type GrantScope = z.infer<typeof GrantScope>

/** The stdio entry point that an agent's MCP configuration starts. */
export const CLI_PATH = fileURLToPath(new URL('./cli.ts', import.meta.url))

// --- What may be said about learning ---------------------------------------

/** How soon a recall is due. The exact time and the memory model behind it stay in the daemon. */
export const DueBand = z.enum(['unscheduled', 'later', 'soon', 'due', 'overdue'])
export type DueBand = z.infer<typeof DueBand>

const Count = z.int().nonnegative()
const SubjectId = Id.describe('A subject id from brain_get_overview')

const ConceptProgress = z.strictObject({
  conceptId: Id,
  title: z.string(),
  /** Null until a direct check was graded, which is not the same as zero. */
  level: Level.nullable(),
  due: DueBand,
})
export type ConceptProgress = z.infer<typeof ConceptProgress>

interface ToolSpec {
  scope: GrantScope
  title: string
  description: string
  input: z.ZodObject
  output: z.ZodObject
}

export const TOOLS = {
  brain_search: {
    scope: 'read:catalog',
    title: 'Search concepts',
    description: 'Find approved concepts by title or alias. Returns at most ten. It does not search conversations or evidence.',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100),
      limit: z.int().min(1).max(10).optional(),
    }),
    output: z.strictObject({
      matches: z.array(z.strictObject({ conceptId: Id, title: z.string(), aliases: z.array(z.string()) })).max(10),
    }),
  },
  brain_get_overview: {
    scope: 'read:progress',
    title: 'Learning overview',
    description: 'For each subject this connection may see: how many concepts it has, how many were checked, at which levels (0 to 5), and how many are due.',
    input: z.strictObject({}),
    output: z.strictObject({
      subjects: z.array(
        z.strictObject({
          subjectId: Id,
          title: z.string(),
          concepts: Count,
          assessed: Count,
          /** Checked concepts at levels 0 to 5. */
          levels: z.array(Count).length(6),
          due: Count,
        }),
      ),
    }),
  },
  brain_get_subject_map: {
    scope: 'read:progress',
    title: 'Subject map',
    description: 'The concepts of one subject with their earned levels, how soon each is due, and the links between them. A null level means never checked.',
    input: z.strictObject({ subjectId: SubjectId }),
    output: z.strictObject({
      subjectId: Id,
      title: z.string(),
      concepts: z.array(ConceptProgress),
      links: z.array(z.strictObject({ from: Id, to: Id, kind: z.enum(['hard', 'soft', 'refines', 'analogy', 'contrast']) })),
    }),
  },
  brain_plan_frontier: {
    scope: 'read:progress',
    title: 'What to learn next',
    description: 'Concepts that are ready to learn, those waiting for a prerequisite, and those that need another look. Agorá decides what to teach. This is only a view of its plan.',
    input: z.strictObject({ subjectId: SubjectId.optional() }),
    output: z.strictObject({
      ready: z.array(z.strictObject({ ...ConceptProgress.shape, reason: z.literal('prerequisites_ready') })),
      blocked: z.array(
        z.strictObject({ ...ConceptProgress.shape, reason: z.literal('prerequisite_needed'), waitingFor: z.array(Id) }),
      ),
      review: z.array(
        z.strictObject({ ...ConceptProgress.shape, reasons: z.array(z.enum(['recheck', 'due', 'stale'])).min(1) }),
      ),
    }),
  },
  brain_find_analogies: {
    scope: 'read:progress',
    title: 'Find analogies',
    description: 'Concepts that Agorá has approved as analogies for this one, with the learner\'s level in each.',
    input: z.strictObject({ conceptId: Id.describe('A concept id from brain_search') }),
    output: z.strictObject({
      conceptId: Id,
      analogies: z.array(z.strictObject({ ...ConceptProgress.shape, reason: z.literal('approved_analogy') })),
    }),
  },
  brain_log_external_exposure: {
    scope: 'write:signal',
    title: 'Mention a topic to Agorá',
    description:
      'Tell Agorá that the learner read an explanation of a topic (kind "exposure", reason "learner_read_explanation"), or had trouble with one ' +
      '(kind "struggle", reason "learner_requested_clarification" or "learner_repeated_attempts"). Give exactly one of conceptId or topicLabel, and a new UUID as requestId. ' +
      'Only the learner\'s own behavior counts, never your retries or a failing build. This never changes a level. It takes no notes, code or links.',
    input: ExternalSignalInput,
    output: z.strictObject({ receiptId: z.string(), status: z.enum(['accepted', 'coalesced', 'ignored']) }),
  },
} as const satisfies Record<string, ToolSpec>

export type ToolName = keyof typeof TOOLS
export type ToolInput<N extends ToolName> = z.infer<(typeof TOOLS)[N]['input']>
export type ToolOutput<N extends ToolName> = z.infer<(typeof TOOLS)[N]['output']>

export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[]
export const isToolName = (name: string): name is ToolName => Object.hasOwn(TOOLS, name)

// --- The socket ------------------------------------------------------------

/** The longest request line the daemon reads, and the longest reply line the shim reads. */
export const MAX_REQUEST_BYTES = 8 * 1024
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

export const ERROR_CODES = {
  parse_error: -32700,
  invalid_request: -32600,
  method_not_found: -32601,
  invalid_params: -32602,
  internal: -32603,
  unauthorized: -32001,
  forbidden: -32002,
  rate_limited: -32003,
  not_found: -32004,
  conflict: -32005,
} as const
export type ErrorReason = keyof typeof ERROR_CODES

const RpcId = z.union([z.string().max(100), z.int()])

/** One line of JSON. The token travels with every request, so revoking it works on the very next one. */
export const RpcRequest = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: RpcId,
  token: z.string().max(200),
  method: z.string().min(1).max(100),
  params: z.unknown().optional(),
})
export type RpcRequest = z.infer<typeof RpcRequest>

export const RpcResponse = z.union([
  z.strictObject({ jsonrpc: z.literal('2.0'), id: RpcId, result: z.unknown() }),
  z.strictObject({
    jsonrpc: z.literal('2.0'),
    id: RpcId.nullable(),
    error: z.strictObject({
      code: z.int(),
      message: z.string(),
      data: z.strictObject({ reason: z.enum(Object.keys(ERROR_CODES) as [ErrorReason, ...ErrorReason[]]) }),
    }),
  }),
])
export type RpcResponse = z.infer<typeof RpcResponse>
