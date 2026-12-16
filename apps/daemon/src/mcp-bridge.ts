import { createHmac } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { isMainThread } from 'node:worker_threads'
import { BrainError, SIGNAL_LIMITS } from '@agora/brain-core'
import {
  CLI_PATH,
  ERROR_CODES,
  isToolName,
  MAX_REQUEST_BYTES,
  RpcRequest,
  TOOLS,
  type ErrorReason,
  type RpcResponse,
  type ToolName,
} from '@agora/brain-mcp/protocol'
import { SIGNAL_MAX_BYTES } from '@agora/contracts'
import type { z } from 'zod'
import type { Grant, GrantStore } from './mcp-grants.ts'
import { HANDLERS, McpError } from './mcp-tools.ts'

const MINUTE = 60_000
/** Every read replays the ledger, so a looping agent must not keep the daemon busy. */
export const READS_PER_MINUTE = 120
const MAX_CONNECTIONS = 32
const IDLE_MS = 30_000
/** The operating system's limit for a socket address, without its final zero. */
const MAX_PATH_BYTES = process.platform === 'linux' ? 107 : 103

export interface McpBridgeOptions {
  db: DatabaseSync
  grants: GrantStore
  digestKey: string
  now: () => number
  /** Null turns the socket off. */
  socketPath: string | null
  onError: (error: unknown) => void
}

/**
 * The only door for external agents: a private Unix socket, one JSON request per line. Each line is authenticated
 * and authorized on its own, against the grants as they are at that moment.
 */
export class McpBridge {
  readonly #o: McpBridgeOptions
  readonly #sockets = new Set<Socket>()
  readonly #reads = new RateWindow(READS_PER_MINUTE)
  readonly #writes = new RateWindow(SIGNAL_LIMITS.perMinute)
  #server: Server | null = null
  #closed = false
  /** Settles once the socket is open, or is known not to open. Learning goes on without it. */
  readonly ready: Promise<void>

  constructor(options: McpBridgeOptions) {
    this.#o = options
    this.ready = options.socketPath === null ? Promise.resolve() : this.#listen(options.socketPath).catch(options.onError)
  }

  /** Where the socket is, or null while there is none. */
  get socketPath(): string | null {
    return this.#server?.listening ? this.#o.socketPath : null
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.ready
    for (const socket of this.#sockets) socket.destroy()
    const server = this.#server
    if (server?.listening) await new Promise<void>((done) => server.close(() => done()))
  }

  async #listen(path: string): Promise<void> {
    if (Buffer.byteLength(path) > MAX_PATH_BYTES)
      throw new Error(`The MCP socket is off: ${path} is longer than ${MAX_PATH_BYTES} bytes. Set AGORA_MCP_SOCKET to a shorter path.`)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    await clearStale(path)
    if (this.#closed) return
    const server = createServer((socket) => this.#serve(socket))
    server.maxConnections = MAX_CONNECTIONS
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.once('listening', resolve)
      // Node creates the socket file inside this call, so it is private from its first moment.
      const restore = isMainThread ? process.umask(0o177) : null
      try {
        server.listen(path)
      } finally {
        if (restore !== null) process.umask(restore)
      }
    })
    server.on('error', this.#o.onError)
    chmodSync(path, 0o600)
    this.#server = server
  }

  #serve(socket: Socket): void {
    this.#sockets.add(socket)
    socket.on('close', () => this.#sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(IDLE_MS, () => socket.destroy())
    socket.on('drain', () => socket.resume())
    let rest = Buffer.alloc(0)
    let ended = false
    const hangUpWith = (response: RpcResponse) => {
      ended = true
      rest = Buffer.alloc(0)
      socket.end(`${JSON.stringify(response)}\n`)
    }
    socket.on('data', (chunk: Buffer) => {
      if (ended) return
      rest = Buffer.concat([rest, chunk])
      for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
        const line = rest.subarray(0, end)
        rest = rest.subarray(end + 1)
        const { response, hangUp } = this.#answer(line)
        if (hangUp) return hangUpWith(response)
        // A client that does not read its replies is not read from either.
        if (!socket.write(`${JSON.stringify(response)}\n`)) socket.pause()
      }
      if (rest.length > MAX_REQUEST_BYTES) hangUpWith(failure(null, 'invalid_request', TOO_LONG))
    })
  }

  /** Answers one line. A caller that did not identify itself is disconnected. */
  #answer(line: Buffer): { response: RpcResponse; hangUp: boolean } {
    if (line.length > MAX_REQUEST_BYTES) return { response: failure(null, 'invalid_request', TOO_LONG), hangUp: true }
    let value: unknown
    try {
      value = JSON.parse(line.toString('utf8'))
    } catch {
      return { response: failure(null, 'parse_error', 'The request is not JSON.'), hangUp: true }
    }
    const request = RpcRequest.safeParse(value)
    if (!request.success) return { response: failure(null, 'invalid_request', explain(request.error)), hangUp: true }
    const { id, token, method, params } = request.data
    const grant = this.#o.grants.authenticate(token)
    if (grant === 'unknown') return { response: failure(id, 'unauthorized', 'This token is not valid.'), hangUp: true }
    if (grant === 'muted') return { response: failure(id, 'unauthorized', 'The learner has paused this connection.'), hangUp: true }
    try {
      return { response: { jsonrpc: '2.0', id, result: this.#run(grant, method, params ?? {}) }, hangUp: false }
    } catch (error) {
      if (error instanceof McpError) return { response: failure(id, error.reason, error.message), hangUp: false }
      this.#o.onError(error)
      return { response: failure(id, 'internal', 'Something went wrong in the daemon.'), hangUp: false }
    }
  }

  #run(grant: Grant, method: string, params: unknown): unknown {
    if (!isToolName(method)) throw new McpError('method_not_found', 'There is no such method.')
    const tool = TOOLS[method]
    if (!grant.scopes.includes(tool.scope)) throw new McpError('forbidden', `This connection was not given ${tool.scope}.`)
    const writes = tool.scope === 'write:signal'
    if (writes && Buffer.byteLength(JSON.stringify(params)) > SIGNAL_MAX_BYTES)
      throw new McpError('invalid_params', `A signal is at most ${SIGNAL_MAX_BYTES} bytes.`)
    const input = tool.input.safeParse(params)
    if (!input.success) throw new McpError('invalid_params', explain(input.error))

    const asOf = this.#o.now()
    const receiptId = (requestId: string) =>
      `receipt_${createHmac('sha256', this.#o.digestKey).update(`mcp-receipt\n${grant.id}\n${requestId}`).digest('hex').slice(0, 32)}`
    if (!(writes ? this.#writes : this.#reads).allow(grant.id, asOf)) {
      // Repeats count too, so a retry loop stops here and never reaches the database.
      if (!writes) throw new McpError('rate_limited', 'Too many requests. Wait a minute.')
      return { receiptId: receiptId((input.data as { requestId: string }).requestId), status: 'ignored' }
    }
    const context = { db: this.#o.db, asOf, digestKey: this.#o.digestKey, grant, receiptId }
    let output: unknown
    try {
      output = (HANDLERS[method] as (input: unknown, c: typeof context) => unknown)(input.data, context)
    } catch (error) {
      if (error instanceof BrainError && error.code === 'conflict')
        throw new McpError('conflict', 'This requestId was already used for something else.')
      throw error
    }
    // Last check on the way out: a field that is not in the contract fails the call instead of leaving.
    return checked(method, output)
  }
}

const TOO_LONG = `A request is at most ${MAX_REQUEST_BYTES} bytes.`

const checked = (method: ToolName, output: unknown): unknown => TOOLS[method].output.parse(output)

function failure(id: string | number | null, reason: ErrorReason, message: string): RpcResponse {
  return { jsonrpc: '2.0', id, error: { code: ERROR_CODES[reason], message, data: { reason } } }
}

function explain(error: z.ZodError): string {
  const [first] = error.issues
  const where = first?.path.join('.')
  return `${where ? `${where}: ` : ''}${first?.message ?? 'The request is malformed.'}`.slice(0, 200)
}

/** Allows a number of calls in any minute, per key. Refused calls do not count. */
class RateWindow {
  readonly #limit: number
  readonly #hits = new Map<string, number[]>()

  constructor(limit: number) {
    this.#limit = limit
  }

  allow(key: string, now: number): boolean {
    const recent = (this.#hits.get(key) ?? []).filter((at) => now - at < MINUTE)
    const ok = recent.length < this.#limit
    if (ok) recent.push(now)
    this.#hits.set(key, recent)
    return ok
  }
}

/** Removes the socket a crashed daemon left behind, and nothing else. */
async function clearStale(path: string): Promise<void> {
  const found = lstatSync(path, { throwIfNoEntry: false })
  if (!found) return
  if (!found.isSocket()) throw new Error(`The MCP socket is off: ${path} exists and is not a socket.`)
  if (await answers(path)) throw new Error(`The MCP socket is off: another daemon is using ${path}.`)
  unlinkSync(path)
}

function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path)
    const done = (alive: boolean) => {
      socket.destroy()
      resolve(alive)
    }
    socket.on('connect', () => done(true))
    socket.on('error', () => done(false))
  })
}

/** MCP configuration to paste into an agent. It holds the token, so it is shown once with it. */
export function stdioSnippet(token: string, socketPath: string | null): string {
  const env = { ...(socketPath === null ? {} : { AGORA_MCP_SOCKET: socketPath }), AGORA_MCP_TOKEN: token }
  return JSON.stringify({ mcpServers: { 'agora-brain': { command: process.execPath, args: [CLI_PATH], env } } }, null, 2)
}
