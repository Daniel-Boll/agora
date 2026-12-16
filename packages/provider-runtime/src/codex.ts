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

const IDLE_CLOSE_MS = 5 * 60_000
const RPC_TIMEOUT_MS = 20_000
const PROBE_TTL_MS = 60_000
const INTERRUPT_GRACE_MS = 1000

const CAPS: ProviderCaps = {
  // The learner's own ~/.codex/AGENTS.md is still appended to our base instructions.
  instructions: 'append',
  structured: 'schema',
  resume: false,
  cancellation: true,
  // Codex always offers a few tools. We cancel an attempt that touches one, which is weaker than having none.
  toolIsolation: false,
  mcp: 'explicit-list',
}

const NOTE =
  'Uses your local Codex sign-in. Grades in a read-only, offline, empty folder, and any tool use cancels the attempt. Your global Codex instructions still apply.'

/** Turned off for every grading thread. Names Codex does not know only produce a warning. */
const DISABLED_FEATURES = [
  'apps', 'browser_use', 'browser_use_external', 'code_mode_host', 'computer_use', 'goals', 'hooks',
  'image_generation', 'in_app_browser', 'memories', 'multi_agent', 'plugins', 'remote_plugin', 'shell_snapshot',
  'shell_tool', 'sleep_tool', 'tool_suggest', 'unified_exec', 'view_image',
]

/** Items that carry the model's words. Anything else in a turn is the model using a tool. */
const TEXT_ITEMS = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction', 'hookPrompt'])

export interface CodexOptions {
  /** Executable and leading arguments. Defaults to `codex` on the path. */
  command?: readonly [string, ...string[]]
  model?: string
  effort?: string
  env?: NodeJS.ProcessEnv
  idleCloseMs?: number
}

type Json = Record<string, unknown>
const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x)
const get = (x: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), x)

class RpcError extends Error {
  override readonly name = 'RpcError'
}

/** Newline-delimited JSON-RPC with one `codex app-server` process. */
class AppServer {
  readonly child: ProviderChild
  mcpServers: string[] = []
  #id = 0
  readonly #waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>()
  readonly #listeners = new Set<(message: { method: string; params: unknown; isRequest: boolean }) => void>()
  readonly #exitListeners = new Set<(reason: string) => void>()

  constructor(command: readonly [string, ...string[]], env: Record<string, string>) {
    this.child = new ProviderChild({
      command: [...command, 'app-server'],
      env,
      onLine: (line) => this.#receive(line),
      onExit: (reason) => {
        for (const { reject } of this.#waiting.values()) reject(new RpcError(`codex stopped: ${reason}`))
        this.#waiting.clear()
        for (const listener of this.#exitListeners) listener(reason)
      },
    })
  }

  async start(): Promise<void> {
    await this.call('initialize', {
      clientInfo: { name: 'agora', title: 'Agora', version: '0.1.0' },
      capabilities: null,
    })
    this.#send({ method: 'initialized' })
  }

  call(method: string, params: unknown): Promise<unknown> {
    if (this.child.closed) return Promise.reject(new RpcError('codex is not running'))
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      const settle = <T>(then: (value: T) => void) => (value: T) => {
        clearTimeout(timer)
        this.#waiting.delete(id)
        then(value)
      }
      const timer = setTimeout(settle(() => reject(new RpcError(`codex did not answer ${method}`))), RPC_TIMEOUT_MS)
      this.#waiting.set(id, { resolve: settle(resolve), reject: settle(reject) })
      this.#send({ id, method, params })
    })
  }

  listen(
    onMessage: (message: { method: string; params: unknown; isRequest: boolean }) => void,
    onExit: (reason: string) => void,
  ): () => void {
    this.#listeners.add(onMessage)
    this.#exitListeners.add(onExit)
    return () => {
      this.#listeners.delete(onMessage)
      this.#exitListeners.delete(onExit)
    }
  }

  #send(message: Json): void {
    this.child.write(`${JSON.stringify(message)}\n`)
  }

  #receive(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      // A broken frame means the stream can no longer be trusted.
      void this.child.close()
      return
    }
    if (!isObject(message)) return
    const { id, method } = message
    if (typeof method === 'string') {
      const isRequest = id !== undefined
      // Every request from the server asks to run, change or reveal something. The answer is always no.
      if (isRequest) this.#send({ id, error: { code: -32_601, message: 'not available in this session' } })
      for (const listener of this.#listeners) listener({ method, params: message.params, isRequest })
      return
    }
    const waiting = typeof id === 'number' ? this.#waiting.get(id) : undefined
    if (!waiting) return
    if (message.error !== undefined) waiting.reject(new RpcError(String(get(message.error, 'message') ?? 'codex error')))
    else waiting.resolve(message.result)
  }
}

const classify = (message: string): ProviderErrorCode => {
  if (/usage limit|rate.?limit|quota|429/i.test(message)) return 'quota'
  if (/unauthori[sz]ed|not logged in|sign.?in|log.?in|401/i.test(message)) return 'unauthenticated'
  return 'crash'
}

/**
 * The learner's own `codex` binary, through `codex app-server`. One process stays warm for a few minutes, and
 * every attempt gets a fresh throwaway thread, so no earlier answer can colour a grade.
 */
export class CodexAppServerProvider implements TutorProvider {
  readonly id = 'codex'
  readonly label = 'Codex'
  readonly #options: CodexOptions
  #server: Promise<AppServer> | null = null
  #idle: NodeJS.Timeout | null = null
  #running = 0
  #probe: { at: number; status: Promise<ProviderStatus> } | null = null

  constructor(options: CodexOptions = {}) {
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
    if (!command) return unavailable('Codex is not installed. Install it and run `codex login`.')
    const version = await capture([...command, '--version'], this.#env())
    if (!version.ok) return unavailable('The Codex binary did not start.')
    const binaryVersion = version.output.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? null
    // Answers from local state. Asking the app-server instead can wait on the network for many seconds.
    const login = await capture([...command, 'login', 'status'], this.#env())
    if (!login.ok) return unavailable('Codex is signed out. Run `codex login`.', binaryVersion)
    let server: AppServer | null = null
    try {
      server = new AppServer(command, this.#env())
      await server.start()
      return { available: true, binaryVersion, caps: CAPS, note: NOTE }
    } catch {
      return unavailable('This Codex version does not support `codex app-server`.', binaryVersion)
    } finally {
      await server?.child.close()
    }
  }

  async open(policyHash: string): Promise<ProviderHandle> {
    return { id: crypto.randomUUID(), policyHash }
  }

  async close(): Promise<void> {}

  async dispose(): Promise<void> {
    if (this.#idle) clearTimeout(this.#idle)
    const server = this.#server
    this.#server = null
    await (await server?.catch(() => null))?.child.close()
  }

  async *run(_handle: ProviderHandle, request: BoundRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const queue = new EventQueue<ProviderEvent>()
    const emit = (event: EventBody) => queue.push({ ...event, attemptId: request.attemptId })
    this.#running++
    if (this.#idle) clearTimeout(this.#idle)
    const work = this.#attempt(request, signal, emit)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        emit({ type: 'error', code: signal.aborted ? 'cancelled' : classify(message), message })
        emit({ type: 'terminal', status: signal.aborted ? 'cancelled' : 'failed' })
      })
      .finally(() => {
        queue.end()
        if (--this.#running === 0) {
          this.#idle = setTimeout(() => void this.dispose(), this.#options.idleCloseMs ?? IDLE_CLOSE_MS)
          this.#idle.unref()
        }
      })
    yield* queue
    await work
  }

  async #attempt(request: BoundRequest, signal: AbortSignal, emit: (event: EventBody) => void): Promise<void> {
    const server = await this.#warm()
    signal.throwIfAborted()
    const { cwd } = server.child
    const config = Object.fromEntries([
      ...DISABLED_FEATURES.map((name) => [`features.${name}`, false]),
      ...server.mcpServers.map((name) => [`mcp_servers.${name}.enabled`, false]),
      ['web_search', 'disabled'],
      ['project_doc_max_bytes', 0],
    ])
    const thread = await server.call('thread/start', {
      cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      baseInstructions: request.instructions,
      model: this.#options.model ?? null,
      config,
    })
    const threadId = get(thread, 'thread', 'id')
    if (typeof threadId !== 'string') throw new Error('codex did not start a thread')
    // Managed settings can override what we asked for. Check what is in force.
    if (get(thread, 'sandbox', 'type') !== 'readOnly' || get(thread, 'approvalPolicy') !== 'never')
      throw new Error('codex refused the read-only sandbox')
    emit({ type: 'ready', binaryVersion: null })

    let turnId: string | null = null
    let text: string | null = null
    let denied = false
    const { promise: finished, resolve: finish } = Promise.withResolvers<{ status: string; error: string | null }>()
    const interrupt = () => {
      if (turnId !== null) server.call('turn/interrupt', { threadId, turnId }).catch(() => {})
      // If it ignores the request, take the process down. The next attempt starts a new one.
      setTimeout(() => finish({ status: 'stuck', error: null }), INTERRUPT_GRACE_MS).unref()
    }
    const deny = (tool: string) => {
      if (denied) return
      denied = true
      emit({ type: 'deniedTool', tool })
      interrupt()
    }
    const unlisten = server.listen(
      ({ method, params, isRequest }) => {
        if ((get(params, 'threadId') ?? get(params, 'conversationId')) !== threadId) return
        if (isRequest) return deny(method)
        if (method === 'item/started' || method === 'item/completed') {
          const type = get(params, 'item', 'type')
          if (typeof type === 'string' && !TEXT_ITEMS.has(type)) deny(type)
          else if (type === 'agentMessage' && method === 'item/completed') text = String(get(params, 'item', 'text') ?? '')
        } else if (method === 'item/agentMessage/delta') {
          const delta = get(params, 'delta')
          if (typeof delta === 'string') emit({ type: 'textDelta', text: delta })
        } else if (method === 'thread/tokenUsage/updated') {
          const last = get(params, 'tokenUsage', 'last')
          emit({
            type: 'usage',
            inputTokens: Number(get(last, 'inputTokens') ?? 0),
            outputTokens: Number(get(last, 'outputTokens') ?? 0),
          })
        } else if (method === 'turn/completed') {
          finish({
            status: String(get(params, 'turn', 'status')),
            error: (get(params, 'turn', 'error', 'message') as string | undefined) ?? null,
          })
        }
      },
      (reason) => finish({ status: 'failed', error: reason }),
    )
    signal.addEventListener('abort', interrupt, { once: true })
    try {
      const turn = await server.call('turn/start', {
        threadId,
        input: [{ type: 'text', text: JSON.stringify(request.data), text_elements: [] }],
        effort: this.#options.effort ?? 'low',
        outputSchema: request.schema,
      })
      turnId = String(get(turn, 'turn', 'id'))
      // A tool request can arrive together with this reply, before the turn had an id to interrupt.
      if (signal.aborted || denied) interrupt()
      const { status, error } = await finished
      if (status === 'stuck') {
        this.#server = null
        await server.child.close()
      }
      if (denied) return emit({ type: 'terminal', status: 'failed' })
      if (signal.aborted || status === 'interrupted') {
        emit({ type: 'error', code: 'cancelled', message: 'the attempt was cancelled' })
        return emit({ type: 'terminal', status: 'cancelled' })
      }
      if (status !== 'completed') throw new Error(error ?? `codex turn ${status}`)
      let value: unknown
      try {
        value = JSON.parse(text ?? '')
      } catch {
        emit({ type: 'error', code: 'malformed', message: 'codex returned text that is not JSON' })
        return emit({ type: 'terminal', status: 'failed' })
      }
      emit({ type: 'result', value })
      emit({ type: 'terminal', status: 'completed' })
    } finally {
      unlisten()
      signal.removeEventListener('abort', interrupt)
    }
  }

  #command(): readonly [string, ...string[]] | null {
    if (this.#options.command) return this.#options.command
    const file = findExecutable('codex', this.#options.env?.PATH)
    return file ? [file] : null
  }

  #env(): Record<string, string> {
    return providerEnv(['CODEX_HOME'], this.#options.env)
  }

  async #warm(): Promise<AppServer> {
    const current = await this.#server?.catch(() => null)
    if (current && !current.child.closed) return current
    const command = this.#command()
    if (!command) throw new Error('codex is not installed')
    this.#server = (async () => {
      const server = new AppServer(command, this.#env())
      try {
        await server.start()
        // The learner's MCP servers are named so they can be switched off. Nothing else is read from here.
        const servers = get(await server.call('config/read', { includeLayers: false }), 'config', 'mcp_servers')
        server.mcpServers = isObject(servers) ? Object.keys(servers) : []
        return server
      } catch (error) {
        await server.child.close()
        throw error
      }
    })()
    return this.#server
  }
}
