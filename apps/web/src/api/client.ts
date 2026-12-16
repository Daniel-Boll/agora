import type {
  ActionReceipt,
  AuthGrant,
  AuthStatus,
  BrainAtlas,
  BrainOverview,
  ConceptDetail,
  Health,
  ProvidersResponse,
  RecallCalibration,
  SessionDetail,
  SessionSummary,
  StageAction,
  StartInquiryBody,
  StartInquiryResult,
  StatusEvent,
  SubmissionBody,
  SubmissionResult,
  TurnCommittedEvent,
  VideoUnlockBody,
  VideoUnlockResult,
  VoidResult,
} from './types.ts'

export const MCP_CLIENTS = ['T3 Code', 'Claude Code', 'Codex', 'Antigravity'] as const
export type McpClientName = (typeof MCP_CLIENTS)[number]
export const MCP_SCOPES = ['read:catalog', 'read:progress', 'write:signal'] as const
export type McpScope = (typeof MCP_SCOPES)[number]

/** One revocable installation grant (§6). Fields beyond `id` are optional so older daemons still render. */
export interface McpGrant {
  id: string
  client?: string
  label?: string | null
  scopes?: string[]
  subjects?: string[] | null
  muted?: boolean
  createdAt?: number | string
  lastUsedAt?: number | string | null
  revokedAt?: number | string | null
  tokenHint?: string | null
}
export interface McpGrantRequest {
  client: McpClientName
  label?: string
  scopes: McpScope[]
  subjects?: string[]
}
export interface McpIssuedGrant {
  grant: McpGrant
  /** Shown once. Null if the daemon did not return it in the body. */
  token: string | null
  snippet?: string | null
}

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(status: number, message: string, body: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export type AuthState =
  | { kind: 'unknown' }
  | { kind: 'ready'; csrfToken: string }
  | { kind: 'pairing' }
  | { kind: 'offline'; message: string }

export const newRequestId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

function messageOf(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>
    if (typeof b.message === 'string') return b.message
    if (typeof b.error === 'string') return b.error
    if (b.error && typeof b.error === 'object' && typeof (b.error as Record<string, unknown>).message === 'string')
      return (b.error as Record<string, string>).message!
  }
  return fallback
}

/**
 * The browser's view of the daemon. Session cookies are HttpOnly and SameSite=Strict, so this client only
 * carries the CSRF token, which every mutating request repeats in `X-Agora-CSRF`.
 */
export class AgoraClient {
  private csrf: string | null = null
  private listeners = new Set<(s: AuthState) => void>()
  state: AuthState = { kind: 'unknown' }

  constructor(private readonly base = '/api') {}

  onAuth(fn: (s: AuthState) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private setState(s: AuthState) {
    this.state = s
    this.csrf = s.kind === 'ready' ? s.csrfToken : this.csrf
    for (const fn of this.listeners) fn(s)
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const mutating = method !== 'GET'
    const exempt = path === '/auth/pair' || path === '/auth/bootstrap'
    if (mutating && !exempt && this.csrf) headers['X-Agora-CSRF'] = this.csrf
    let res: Response
    try {
      res = await fetch(this.base + path, {
        method,
        headers,
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (e) {
      throw new ApiError(0, 'The Agorá daemon is not reachable on 127.0.0.1:4190.', e)
    }
    const text = await res.text()
    let json: unknown = null
    if (text) {
      try {
        json = JSON.parse(text)
      } catch {
        json = text
      }
    }
    if (!res.ok) {
      if (res.status === 401 && !exempt) {
        // Session expired or cookie cleared: re-run the bootstrap once, then let the caller retry.
        void this.bootstrap()
      }
      throw new ApiError(res.status, messageOf(json, `${method} ${path} failed (${res.status})`), json)
    }
    return json as T
  }

  /** `GET /api/auth/status`, then the loopback bootstrap, then (if refused) the pairing modal. */
  async bootstrap(): Promise<AuthState> {
    let status: AuthStatus
    try {
      status = await this.request<AuthStatus>('GET', '/auth/status')
    } catch (e) {
      const s: AuthState = { kind: 'offline', message: e instanceof Error ? e.message : String(e) }
      this.setState(s)
      return s
    }
    if (status.authenticated && status.csrfToken) {
      const s: AuthState = { kind: 'ready', csrfToken: status.csrfToken }
      this.setState(s)
      return s
    }
    try {
      const grant = await this.request<AuthGrant>('POST', '/auth/bootstrap')
      const s: AuthState = { kind: 'ready', csrfToken: grant.csrfToken }
      this.setState(s)
      return s
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        const s: AuthState = { kind: 'offline', message: e.message }
        this.setState(s)
        return s
      }
      const s: AuthState = { kind: 'pairing' }
      this.setState(s)
      return s
    }
  }

  async pair(secret: string): Promise<AuthState> {
    const grant = await this.request<AuthGrant>('POST', '/auth/pair', { secret })
    const s: AuthState = { kind: 'ready', csrfToken: grant.csrfToken }
    this.setState(s)
    return s
  }

  health = () => this.request<Health>('GET', '/health')

  // --- Brain -------------------------------------------------------------
  overview = () => this.request<BrainOverview>('GET', '/brain/overview')
  atlas = (goalId?: string | null) =>
    this.request<BrainAtlas>('GET', `/brain/atlas${goalId ? `?goalId=${encodeURIComponent(goalId)}` : ''}`)
  concept = (conceptId: string) =>
    this.request<ConceptDetail>('GET', `/brain/concepts/${encodeURIComponent(conceptId)}`)
  voidEvidence = (eventId: string, reason: string) =>
    this.request<VoidResult>('POST', `/brain/evidence/${encodeURIComponent(eventId)}/void`, { reason })
  calibration = () => this.request<RecallCalibration>('GET', '/brain/calibration')

  // --- Sessions ----------------------------------------------------------
  sessions = () => this.request<{ sessions: SessionSummary[] }>('GET', '/sessions')
  startInquiry = (body: StartInquiryBody) => this.request<StartInquiryResult>('POST', '/inquiries', body)
  session = (sessionId: string) => this.request<SessionDetail>('GET', `/sessions/${encodeURIComponent(sessionId)}`)
  sendAction = (sessionId: string, body: { probeId: string; mount: string; action: StageAction }) =>
    this.request<ActionReceipt>('POST', `/sessions/${encodeURIComponent(sessionId)}/actions`, body)
  /** Locks a prediction on a checkpoint clip; only then does the daemon release the rest of it. */
  unlockVideo = (sessionId: string, body: VideoUnlockBody) =>
    this.request<VideoUnlockResult>('POST', `/sessions/${encodeURIComponent(sessionId)}/video/unlock`, body)
  submit = (sessionId: string, body: SubmissionBody) =>
    this.request<SubmissionResult>('POST', `/sessions/${encodeURIComponent(sessionId)}/submissions`, body)

  // --- Stage -------------------------------------------------------------
  /** Same-origin frame document for a verified scene, served with its CSP as a real response header. */
  stageFrameUrl = (hash: string, mount: string, challenge: string): string =>
    `${this.base}/stage/frame/${encodeURIComponent(hash)}?mount=${encodeURIComponent(mount)}&challenge=${encodeURIComponent(challenge)}`

  // --- External MCP grants ----------------------------------------------
  /** Tolerates `{ grants: [...] }` or a bare array while the daemon route settles. */
  mcpGrants = async (): Promise<McpGrant[]> => {
    const res = await this.request<unknown>('GET', '/mcp/grants')
    const list = Array.isArray(res) ? res : res && typeof res === 'object' ? (res as { grants?: unknown }).grants : null
    return Array.isArray(list) ? (list.filter((g) => g && typeof g === 'object' && typeof (g as McpGrant).id === 'string') as McpGrant[]) : []
  }
  issueMcpGrant = async (body: McpGrantRequest): Promise<McpIssuedGrant> => {
    const label = (body.label?.trim() ? `${body.client} — ${body.label.trim()}` : body.client).slice(0, 60)
    const payload: { label: string; scopes: McpScope[]; allowedSubjects?: string[] | '*' } = {
      label,
      scopes: body.scopes,
    }
    if (body.subjects && body.subjects.length > 0) payload.allowedSubjects = body.subjects
    const res = await this.request<Record<string, unknown>>('POST', '/mcp/grants', payload)
    const grant = (res.grant ?? res) as McpGrant
    const token = [res.token, res.secret, (res.grant as Record<string, unknown> | undefined)?.token].find((t) => typeof t === 'string') as string | undefined
    const snippet = typeof res.snippet === 'string' ? res.snippet : null
    return { grant, token: token ?? null, snippet }
  }
  muteMcpGrant = (grantId: string, muted: boolean) =>
    this.request<unknown>('POST', `/mcp/grants/${encodeURIComponent(grantId)}/mute`, { muted })
  revokeMcpGrant = (grantId: string) => this.request<unknown>('DELETE', `/mcp/grants/${encodeURIComponent(grantId)}`)

  // --- Providers ---------------------------------------------------------
  providers = () => this.request<ProvidersResponse>('GET', '/providers')
  selectProvider = (providerId: string) =>
    this.request<{ active: string }>('POST', '/providers/select', { providerId })

  /**
   * Live turns and grading status. `EventSource` reconnects by itself and repeats `Last-Event-ID`; the explicit
   * cursor covers the first connection. Callers dedupe turns by `cursor`, so a replayed outbox entry is harmless.
   */
  subscribe(
    sessionId: string,
    cursor: number,
    handlers: {
      onTurn: (turn: TurnCommittedEvent) => void
      onStatus?: (status: StatusEvent) => void
      onConnection?: (live: boolean) => void
    },
  ): () => void {
    const url = `${this.base}/sessions/${encodeURIComponent(sessionId)}/events?cursor=${cursor}`
    const source = new EventSource(url, { withCredentials: true })
    source.addEventListener('open', () => handlers.onConnection?.(true))
    source.addEventListener('error', () => handlers.onConnection?.(source.readyState === EventSource.OPEN))
    source.addEventListener('TurnCommitted', (e) => {
      try {
        handlers.onTurn(JSON.parse((e as MessageEvent<string>).data) as TurnCommittedEvent)
      } catch {
        /* malformed frame: ignore, the next GET /sessions/:id reconciles */
      }
    })
    source.addEventListener('status', (e) => {
      try {
        handlers.onStatus?.(JSON.parse((e as MessageEvent<string>).data) as StatusEvent)
      } catch {
        /* ignore */
      }
    })
    return () => source.close()
  }
}

export const api = new AgoraClient()
