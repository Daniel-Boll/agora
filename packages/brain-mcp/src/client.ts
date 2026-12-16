import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { connect } from 'node:net'
import { MAX_RESPONSE_BYTES, RpcResponse, TOOLS, type ErrorReason, type ToolName, type ToolOutput } from './protocol.ts'

const TIMEOUT_MS = 10_000

/** Why a call failed. `unavailable` means no answer came from a daemon, so nothing is known. */
export class BridgeError extends Error {
  readonly reason: ErrorReason | 'unavailable'

  constructor(reason: ErrorReason | 'unavailable', message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'BridgeError'
    this.reason = reason
  }
}

export interface BridgeClientOptions {
  socketPath: string
  token: string
  timeoutMs?: number
}

/**
 * Talks to the running daemon and to nothing else. Without a daemon every call fails: there is no cache, no queue
 * and no way to the database from here. Each call opens its own connection, so a restarted daemon is found again.
 */
export class BridgeClient {
  readonly #o: BridgeClientOptions

  constructor(options: BridgeClientOptions) {
    this.#o = options
  }

  async call<N extends ToolName>(method: N, params: unknown): Promise<ToolOutput<N>> {
    const response = await this.request(method, params)
    if ('error' in response) throw new BridgeError(response.error.data.reason, response.error.message)
    const result = TOOLS[method].output.safeParse(response.result)
    if (!result.success) throw unavailable('The daemon sent a reply of an unknown shape.')
    return result.data as ToolOutput<N>
  }

  /** One request of any method. The daemon decides which exist. */
  async request(method: string, params: unknown): Promise<RpcResponse> {
    const { socketPath, token } = this.#o
    checkOwner(socketPath)
    const id = randomUUID()
    const line = await exchange(socketPath, JSON.stringify({ jsonrpc: '2.0', id, token, method, params }), this.#o.timeoutMs ?? TIMEOUT_MS)
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (cause) {
      throw unavailable('The daemon sent a reply that is not JSON.', cause)
    }
    const response = RpcResponse.safeParse(value)
    // A null id answers a line the daemon could not read.
    if (!response.success || (response.data.id !== id && response.data.id !== null))
      throw unavailable('The daemon sent a reply to something else.')
    return response.data
  }
}

const unavailable = (detail: string, cause?: unknown) =>
  new BridgeError('unavailable', `Agorá is not available. ${detail}`, { cause })

/** The token goes only to a private socket of the same user, not to whatever listens at that address. */
function checkOwner(path: string): void {
  let info
  try {
    info = statSync(path)
  } catch (cause) {
    throw unavailable('Start it and try again.', cause)
  }
  if (!info.isSocket() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw unavailable('Its socket is not private to this user.')
}

function exchange(path: string, request: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const socket = connect(path)
    const timer = setTimeout(() => fail(unavailable('It did not answer in time.')), timeoutMs)
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
    }
    const fail = (error: BridgeError) => {
      finish()
      reject(error)
    }
    socket.on('connect', () => socket.write(`${request}\n`))
    socket.on('error', (cause) => fail(unavailable('Start it and try again.', cause)))
    socket.on('close', () => fail(unavailable('It closed the connection.')))
    socket.on('data', (chunk: Buffer) => {
      const end = chunk.indexOf(10)
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end))
      size += chunks.at(-1)!.length
      if (size > MAX_RESPONSE_BYTES) return fail(unavailable('Its reply is too large.'))
      if (end < 0) return
      finish()
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
  })
}
