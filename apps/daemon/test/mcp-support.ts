import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { publishDomain, type DomainPack } from '@agora/brain-core'
import { RpcResponse, type GrantScope } from '@agora/brain-mcp/protocol'
import { BLOCKCHAIN_TOPIC_ID } from '@agora/domain-blockchain'
import { contract } from '../../../packages/brain-core/test/support.ts'
import { T0 } from '../../../packages/tutor-engine/test/support.ts'
import * as S from '../src/schemas.ts'
import { HttpLab, type HttpLabOptions } from './support.ts'

export const BLOCKCHAIN = BLOCKCHAIN_TOPIC_ID
export const DIARY = 'topic:diary'
export const HASH = 'bc-hash-commitments'
export const ALL_SCOPES: GrantScope[] = ['read:catalog', 'read:progress', 'write:signal']

/** A second subject that is wired into the first one in every way a leak could follow. */
const DIARY_PACK: DomainPack = {
  scope: 'diary',
  topicId: 'topic:diary/grief',
  topics: [
    { id: DIARY, parent: null, title: 'Private diary' },
    { id: 'topic:diary/grief', parent: DIARY, title: 'Zebra chapter' },
  ],
  concepts: [
    { id: 'zebra-root', slug: 'zebra-root', aliases: ['zebra hash chain'], contract: contract('Zebra root') },
    { id: 'zebra-leaf', slug: 'zebra-leaf', aliases: ['Hash chain'], contract: contract('Zebra leaf') },
  ],
  edges: [
    { src: 'zebra-root', dst: HASH, kind: 'hard', rationale: 'zebra rationale' },
    { src: HASH, dst: 'zebra-leaf', kind: 'hard', rationale: 'zebra rationale' },
    { src: HASH, dst: 'zebra-root', kind: 'analogy', rationale: 'zebra rationale' },
    { src: HASH, dst: 'bc-merkle-proofs', kind: 'analogy', rationale: 'An approved comparison.' },
  ],
  goal: { id: 'goal:zebra', title: 'Zebra goal', targets: [{ conceptId: 'zebra-leaf', level: 4 }] },
}

/** A daemon with a file database and a real socket in its own folder. */
export class McpLab extends HttpLab {
  readonly folder: string
  readonly socketPath: string

  private constructor(folder: string, o: HttpLabOptions) {
    super({ dbPath: join(folder, 'brain.sqlite'), ...o })
    this.folder = folder
    this.socketPath = join(folder, 'brain.sock')
  }

  static async open(o: HttpLabOptions & { folder?: string; diary?: boolean } = {}): Promise<McpLab> {
    const { folder = mkdtempSync(join(tmpdir(), 'agora-mcp-')), diary = true, ...options } = o
    const lab = new McpLab(folder, options)
    const pack = diary
      ? DIARY_PACK
      : { ...DIARY_PACK, concepts: [], topics: [], topicId: BLOCKCHAIN, edges: DIARY_PACK.edges.slice(3), goal: { ...DIARY_PACK.goal, targets: [] } }
    publishDomain(lab.daemon.db, pack, { now: T0, actor: 'test' })
    await lab.daemon.ready
    await lab.pair()
    return lab
  }

  async destroy(): Promise<void> {
    await this.daemon.close()
    rmSync(this.folder, { recursive: true, force: true })
  }

  async grant(scopes: GrantScope[] = ALL_SCOPES, allowedSubjects: string[] | '*' = '*') {
    const created = await this.send('/api/mcp/grants', { label: 'Claude Code', scopes, allowedSubjects }, S.GrantCreated)
    return { ...created, call: (method: string, params: unknown = {}) => rpc(this.socketPath, created.token, method, params) }
  }

  mute(id: string, muted: boolean) {
    return this.send(`/api/mcp/grants/${id}/mute`, { muted }, S.GrantChanged)
  }

  revoke(id: string) {
    return this.raw(`/api/mcp/grants/${id}`, { method: 'DELETE', headers: this.headers() })
  }

  /** Answers placement and some lessons, right and wrong, so there are levels, clocks and a misconception to protect. */
  async learn(): Promise<void> {
    const student = await this.start('Teach me blockchain')
    let n = 0
    await student.run(() => (n++ % 3 === 2 ? 'wrong' : 'right'), () => n >= 40)
  }
}

export const signal = (o: Record<string, unknown> = {}) => ({
  requestId: randomUUID(),
  conceptId: HASH,
  kind: 'struggle',
  reason: 'learner_requested_clarification',
  ...o,
})

/** A connection that sends exactly the given bytes. */
export class Wire {
  readonly socket: Socket
  readonly closed: Promise<void>
  #text = ''
  #waiting: (() => void)[] = []

  constructor(path: string) {
    this.socket = connect(path)
    const wake = () => this.#waiting.splice(0).forEach((f) => f())
    this.socket.on('data', (chunk) => {
      this.#text += chunk.toString()
      wake()
    })
    this.socket.on('error', () => {})
    this.closed = new Promise((resolve) => this.socket.on('close', () => (wake(), resolve())))
  }

  write(text: string | Buffer): void {
    this.socket.write(text)
  }

  async next(): Promise<RpcResponse> {
    for (;;) {
      const end = this.#text.indexOf('\n')
      if (end >= 0) {
        const line = this.#text.slice(0, end)
        this.#text = this.#text.slice(end + 1)
        return RpcResponse.parse(JSON.parse(line))
      }
      if (this.socket.closed) throw new Error('the daemon hung up')
      await new Promise<void>((resolve) => this.#waiting.push(resolve))
    }
  }

  async call(token: string, method: string, params: unknown = {}): Promise<RpcResponse> {
    this.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, token, method, params })}\n`)
    return this.next()
  }
}

export async function rpc(path: string, token: string, method: string, params: unknown = {}): Promise<any> {
  const wire = new Wire(path)
  try {
    const response = await wire.call(token, method, params)
    return 'error' in response ? { refused: response.error.data.reason } : response.result
  } finally {
    wire.socket.destroy()
  }
}

/** Every row of every table except `signal`: what no external agent may ever change. */
export function learningRecord(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'signal' ORDER BY name").all() as { name: string }[]
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()]))
}

export const signalsIn = (db: DatabaseSync) => db.prepare('SELECT * FROM signal ORDER BY received_ms').all() as Record<string, unknown>[]
