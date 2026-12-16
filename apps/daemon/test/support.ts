import { loadOpenProbe } from '@agora/brain-core'
import { StageAction, TurnCommittedEvent, type ProbeSpec } from '@agora/contracts'
import { ProviderRegistry, ReplayProvider, type TutorProvider } from '@agora/provider-runtime'
import { expect } from 'vitest'
import type { z } from 'zod'
import { MINUTE, reply, T0, type Skill } from '../../../packages/tutor-engine/test/support.ts'
import { createDaemonApp, type Daemon, type DaemonOptions } from '../src/app.ts'
import * as S from '../src/schemas.ts'

export const SECRET = 'test-pairing-secret'
export const ORIGIN = 'http://127.0.0.1:4190'

export interface HttpLabOptions extends DaemonOptions {
  start?: number
  /** The only provider, in place of the offline one. */
  model?: TutorProvider
}

/** A daemon in process, with a clock the test moves and a paired browser. */
export class HttpLab {
  readonly daemon: Daemon
  now: number
  cookie = ''
  csrf = ''
  #n = 0

  constructor({ start, model, ...o }: HttpLabOptions = {}) {
    this.now = start ?? T0
    this.daemon = createDaemonApp({
      pairingSecret: SECRET,
      webDist: null,
      now: () => this.now,
      providers: new ProviderRegistry([model ?? new ReplayProvider()]),
      ...o,
      engine: { newSeed: () => `seed-${this.now}-${++this.#n}`, ...o.engine },
    })
  }

  id(): string {
    return `req-${this.now.toString(36)}-${++this.#n}`
  }

  /** A request with exactly these headers. */
  async raw(path: string, init: RequestInit = {}): Promise<Response> {
    return this.daemon.app.request(ORIGIN + path, init)
  }

  async pair(): Promise<this> {
    const res = await this.raw('/api/auth/pair', { method: 'POST', body: JSON.stringify({ secret: SECRET }) })
    expect(res.status).toBe(200)
    this.cookie = cookieOf(res)
    this.csrf = S.AuthGrant.parse(await res.json()).csrfToken
    return this
  }

  headers(): Record<string, string> {
    return { Cookie: this.cookie, 'X-Agora-CSRF': this.csrf, 'Content-Type': 'application/json', Origin: ORIGIN }
  }

  async get<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
    const res = await this.raw(path, { headers: { Cookie: this.cookie } })
    const body = await res.json()
    if (res.status !== 200) throw new Error(`GET ${path}: ${res.status} ${JSON.stringify(body)}`)
    return schema.parse(body)
  }

  post(path: string, body: unknown): Promise<Response> {
    return this.raw(path, { method: 'POST', headers: this.headers(), body: JSON.stringify(body) })
  }

  async send<T extends z.ZodType>(path: string, body: unknown, schema: T): Promise<z.infer<T>> {
    const res = await this.post(path, body)
    const value = await res.json()
    if (res.status !== 200) throw new Error(`POST ${path}: ${res.status} ${JSON.stringify(value)}`)
    return schema.parse(value)
  }

  async start(message: string, extra: Record<string, unknown> = {}): Promise<HttpStudent> {
    const result = await this.send('/api/inquiries', { requestId: this.id(), message, ...extra }, S.InquiryResult)
    if (result.kind !== 'started') throw new Error('expected a session')
    return new HttpStudent(this, result.session.id)
  }
}

export const cookieOf = (res: Response): string => res.headers.get('set-cookie')!.split(';')[0]!

/** A learner who only uses HTTP. The stored question is read to know a right answer from a wrong one. */
export class HttpStudent {
  readonly lab: HttpLab
  readonly sessionId: string

  constructor(lab: HttpLab, sessionId: string) {
    this.lab = lab
    this.sessionId = sessionId
  }

  get path(): string {
    return `/api/sessions/${this.sessionId}`
  }

  get probe(): ProbeSpec | null {
    return loadOpenProbe(this.lab.daemon.db, this.sessionId)
  }

  detail() {
    return this.lab.get(this.path, S.SessionDetail)
  }

  submit(body: Record<string, unknown>) {
    this.lab.now += MINUTE
    return this.lab.send(`${this.path}/submissions`, { requestId: this.lab.id(), probeId: this.probe?.probeId ?? null, ...body }, S.SubmissionResult)
  }

  answer(skill: Skill = 'right') {
    return this.submit(reply(this.lab.daemon.db, this.probe!, skill))
  }

  act(mount: string, action: unknown) {
    return this.lab.send(`${this.path}/actions`, { probeId: this.probe!.probeId, mount, action: StageAction.parse(action) }, S.ActionReceipt)
  }

  async run(skill: (p: ProbeSpec) => Skill, until: (p: ProbeSpec) => boolean = () => false): Promise<TurnCommittedEvent[]> {
    const turns: TurnCommittedEvent[] = []
    while (this.probe && !until(this.probe)) {
      if (turns.length > 80) throw new Error('the session does not end')
      turns.push((await this.answer(skill(this.probe))).turn)
    }
    return turns
  }
}

export interface Frame {
  id?: string
  event?: string
  data?: any
}

/** Reads server-sent events the way a browser does. */
export class EventReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>
  readonly #decoder = new TextDecoder()
  #text = ''

  constructor(res: Response) {
    this.#reader = res.body!.getReader()
  }

  async next(): Promise<Frame> {
    for (;;) {
      const end = this.#text.indexOf('\n\n')
      if (end >= 0) {
        const lines = this.#text.slice(0, end).split('\n')
        this.#text = this.#text.slice(end + 2)
        const fields = Object.fromEntries(lines.filter((l) => !l.startsWith(':')).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trimStart()]))
        if (fields.data !== undefined) return { ...fields, data: JSON.parse(fields.data) }
        continue
      }
      const { value, done } = await this.#reader.read()
      if (done) throw new Error('the stream ended')
      this.#text += this.#decoder.decode(value, { stream: true })
    }
  }

  async take(n: number): Promise<Frame[]> {
    const frames: Frame[] = []
    while (frames.length < n) frames.push(await this.next())
    return frames
  }

  /** Whether the server has ended the stream. */
  async ended(): Promise<boolean> {
    for (;;) if ((await this.#reader.read()).done) return true
  }

  close(): Promise<void> {
    return this.#reader.cancel()
  }
}
