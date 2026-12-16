import { capture, EventQueue, findExecutable, ProviderChild, providerEnv } from './process.ts'
import type {
  BoundRequest,
  EventBody,
  ProviderCaps,
  ProviderErrorCode,
  ProviderEvent,
  ProviderHandle,
  ProviderStatus,
  TutorProvider,
} from './types.ts'

const PROBE_TTL_MS = 60_000

const CAPS: ProviderCaps = {
  instructions: 'replace',
  structured: 'schema',
  resume: false,
  cancellation: true,
  toolIsolation: true,
  mcp: 'none',
}

/** The only tool Claude Code offers here. It is how the binary returns schema-checked output. */
const OUTPUT_TOOL = 'StructuredOutput'

export interface ClaudeOptions {
  /** Executable and leading arguments. Defaults to `claude` on the path. */
  command?: readonly [string, ...string[]]
  model?: string
  effort?: string
  env?: NodeJS.ProcessEnv
}

type Json = Record<string, unknown>
const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x)

const classify = (message: string): ProviderErrorCode => {
  if (/usage limit|rate.?limit|quota|429|credit/i.test(message)) return 'quota'
  if (/not logged in|\/login|authenticat|401|api key/i.test(message)) return 'unauthenticated'
  return 'crash'
}

/**
 * The learner's own `claude` binary in print mode. One short-lived process per attempt, with built-in tools,
 * MCP, settings files, hooks and plugins all switched off.
 */
export class ClaudeCliProvider implements TutorProvider {
  readonly id = 'claude'
  readonly label = 'Claude Code'
  readonly #options: ClaudeOptions
  readonly #children = new Set<ProviderChild>()
  #probe: { at: number; status: Promise<ProviderStatus> } | null = null

  constructor(options: ClaudeOptions = {}) {
    this.#options = options
  }

  probe(): Promise<ProviderStatus> {
    if (!this.#probe || Date.now() - this.#probe.at > PROBE_TTL_MS)
      this.#probe = { at: Date.now(), status: this.#check() }
    return this.#probe.status
  }

  async #check(): Promise<ProviderStatus> {
    const command = this.#command()
    const unavailable = (note: string, binaryVersion: string | null = null): ProviderStatus => ({
      available: false,
      binaryVersion,
      caps: CAPS,
      note,
    })
    if (!command) return unavailable('Claude Code is not installed. Install it and run `claude auth login`.')
    const version = await capture([...command, '--version'], this.#env())
    if (!version.ok) return unavailable('The Claude Code binary did not start.')
    const binaryVersion = version.output.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? null
    const auth = await capture([...command, 'auth', 'status'], this.#env())
    try {
      // Only the yes or no is read. The account details stay where they are.
      if ((JSON.parse(auth.output) as { loggedIn?: unknown }).loggedIn === true)
        return {
          available: true,
          binaryVersion,
          caps: CAPS,
          note: 'Uses your local Claude Code sign-in, with no tools, MCP servers or project files.',
        }
    } catch {
      // Treated as signed out.
    }
    return unavailable('Claude Code is signed out. Run `claude auth login`.', binaryVersion)
  }

  async open(policyHash: string): Promise<ProviderHandle> {
    return { id: crypto.randomUUID(), policyHash }
  }

  async close(): Promise<void> {}

  async dispose(): Promise<void> {
    await Promise.all([...this.#children].map((child) => child.close()))
  }

  async *run(_handle: ProviderHandle, request: BoundRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const queue = new EventQueue<ProviderEvent>()
    const emit = (event: EventBody) => queue.push({ ...event, attemptId: request.attemptId })
    let settled = false
    const finish = (status: 'completed' | 'failed' | 'cancelled') => {
      if (settled) return
      settled = true
      emit({ type: 'terminal', status })
      queue.end()
    }
    const fail = (code: ProviderErrorCode, message: string) => {
      if (settled) return
      emit({ type: 'error', code, message })
      finish(code === 'cancelled' ? 'cancelled' : 'failed')
    }
    const command = this.#command()
    if (!command || signal.aborted) {
      if (signal.aborted) fail('cancelled', 'the attempt was cancelled')
      else fail('unavailable', 'claude is not installed')
      yield* queue
      return
    }

    const onMessage = (message: Json) => {
      if (message.type === 'system' && message.subtype === 'init') {
        // Managed settings can add things back. Check what this process really has.
        const tools = Array.isArray(message.tools) ? message.tools : []
        const extra = [...tools.filter((t) => t !== OUTPUT_TOOL), ...(Array.isArray(message.mcp_servers) ? message.mcp_servers : [])]
        if (extra.length > 0) return fail('denied_tool', 'claude started with tools enabled')
        emit({ type: 'ready', binaryVersion: String(message.claude_code_version ?? '') || null })
      } else if (message.type === 'assistant') {
        const content = isObject(message.message) && Array.isArray(message.message.content) ? message.message.content : []
        for (const part of content.filter(isObject)) {
          if (part.type === 'text' && typeof part.text === 'string') emit({ type: 'textDelta', text: part.text })
          if (part.type === 'tool_use' && part.name !== OUTPUT_TOOL) {
            emit({ type: 'deniedTool', tool: String(part.name) })
            return finish('failed')
          }
        }
      } else if (message.type === 'result') {
        if (isObject(message.usage))
          emit({
            type: 'usage',
            inputTokens:
              Number(message.usage.input_tokens ?? 0) +
              Number(message.usage.cache_creation_input_tokens ?? 0) +
              Number(message.usage.cache_read_input_tokens ?? 0),
            outputTokens: Number(message.usage.output_tokens ?? 0),
          })
        if (message.is_error === true || message.subtype !== 'success') {
          const detail = String(message.result ?? message.subtype ?? 'claude failed')
          return fail(classify(detail), detail.slice(0, 400))
        }
        if (message.structured_output == null) return fail('malformed', 'claude returned no structured output')
        emit({ type: 'result', value: message.structured_output })
        finish('completed')
      }
    }

    const child = new ProviderChild({
      command: [
        ...command,
        '-p',
        '--tools', '',
        '--strict-mcp-config',
        '--mcp-config', '{"mcpServers":{}}',
        '--safe-mode',
        '--setting-sources', '',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--output-format', 'stream-json',
        '--verbose',
        '--model', this.#options.model ?? 'sonnet',
        '--effort', this.#options.effort ?? 'low',
        '--system-prompt', request.instructions,
        '--json-schema', JSON.stringify(request.schema),
      ],
      env: this.#env(),
      onLine: (line) => {
        if (settled) return
        let message: unknown
        try {
          message = JSON.parse(line)
        } catch {
          return fail('malformed', 'claude wrote a line that is not JSON')
        }
        if (isObject(message)) onMessage(message)
      },
      onExit: (reason) => fail(classify(reason), reason.slice(0, 400)),
    })
    this.#children.add(child)
    const cancel = () => fail('cancelled', 'the attempt was cancelled')
    signal.addEventListener('abort', cancel, { once: true })
    child.end(JSON.stringify(request.data))
    try {
      yield* queue
    } finally {
      signal.removeEventListener('abort', cancel)
      await child.close()
      this.#children.delete(child)
    }
  }

  #command(): readonly [string, ...string[]] | null {
    if (this.#options.command) return this.#options.command
    const file = findExecutable('claude', this.#options.env?.PATH)
    return file ? [file] : null
  }

  #env(): Record<string, string> {
    return providerEnv(['CLAUDE_CONFIG_DIR'], this.#options.env)
  }
}
