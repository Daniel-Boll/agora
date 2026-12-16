import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { BridgeClient } from '../src/client.ts'
import { createServer as createMcpServer } from '../src/server.ts'

export interface Seen {
  id: string | number
  token: string
  method: string
  params: unknown
}

/** Answers one request line. A string is sent as it is, so a broken daemon can be played too. */
export type Answer = (request: Seen) => unknown

/** Something listening where the daemon would, which records every line it is sent. */
export class FakeDaemon {
  readonly folder = mkdtempSync(join(tmpdir(), 'agora-shim-'))
  readonly socketPath = join(this.folder, 'brain.sock')
  readonly seen: Seen[] = []
  answer: Answer = (r) => ({ jsonrpc: '2.0', id: r.id, result: { matches: [] } })
  #server: Server | null = null

  async listen(mode = 0o600): Promise<this> {
    this.#server = createServer((socket) => {
      let text = ''
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        text += chunk.toString()
        for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
          const request = JSON.parse(text.slice(0, end)) as Seen
          text = text.slice(end + 1)
          this.seen.push(request)
          const reply = this.answer(request)
          if (reply === undefined) continue
          socket.write(typeof reply === 'string' ? reply : `${JSON.stringify(reply)}\n`)
        }
      })
    })
    await new Promise<void>((resolve) => this.#server!.listen(this.socketPath, resolve))
    chmodSync(this.socketPath, mode)
    return this
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()))
    this.#server = null
  }

  async destroy(): Promise<void> {
    await this.close()
    rmSync(this.folder, { recursive: true, force: true })
  }

  /** The shim in process, with an MCP client talking to it. */
  async connect(token = 'agora_mcp_secret', options: { timeoutMs?: number } = {}): Promise<Client> {
    const server = createMcpServer(new BridgeClient({ socketPath: this.socketPath, token, ...options }))
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    await client.connect(b)
    return client
  }
}

export const failure = (id: unknown, reason: string, code = -32002) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message: `refused: ${reason}`, data: { reason } },
})

/** The text of a failed tool result, or the structured content of a good one. */
export function outcome(result: any): { error: string } | { ok: unknown } {
  return result.isError ? { error: result.content.map((c: any) => c.text).join('') } : { ok: result.structuredContent }
}
