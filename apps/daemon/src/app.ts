import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { getConnInfo } from '@hono/node-server/conninfo'
import { currentProjection, loadGraph, openBrain, voidEvidence } from '@agora/brain-core'
import { seedBlockchainDomain } from '@agora/domain-blockchain'
import { ClaudeCliProvider, CodexAppServerProvider, ProviderRegistry, ReplayProvider } from '@agora/provider-runtime'
import { TutorEngine, type TutorEngineOptions } from '@agora/tutor-engine'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import type { z } from 'zod'
import { Auth, loopbackOnly } from './auth.ts'
import { atlas, conceptDetail, overview, voidReason } from './brain-view.ts'
import { calibration } from './calibration.ts'
import { HttpError, toHttpError } from './errors.ts'
import { cursorOf, streamSession } from './events.ts'
import { openInstallation } from './installation.ts'
import { McpBridge, stdioSnippet } from './mcp-bridge.ts'
import { GrantStore, type Grant } from './mcp-grants.ts'
import { openApiDocument } from './openapi.ts'
import { ActionBody, GrantBody, InquiryBody, MuteBody, PairBody, SelectBody, SubmissionBody, VideoUnlockBody, VoidBody } from './schemas.ts'
import { ensureStageTables, StageFrames, VideoCheckpoints } from './stage-store.ts'
import { serveWeb } from './static.ts'

export const VERSION = '0.1.0'

const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url))
const MAX_BODY = 256 * 1024

export interface DaemonOptions {
  /** A file, or `:memory:`. */
  dbPath?: string
  /** Replaces the built-in providers. */
  providers?: ProviderRegistry
  /** Which built-in provider to use when the learner has not chosen one. */
  provider?: string | undefined
  /** A pairing secret that can be used repeatedly. Without it, single-use secrets are made. */
  pairingSecret?: string | undefined
  /** Lets a browser on this computer pair by itself. */
  devAutoPair?: boolean
  /** Folder of the built web app, or null to serve only the API. */
  webDist?: string | null
  /** Unix socket for external agents, or null for none. Beside the database by default, and off for `:memory:`. */
  mcpSocket?: string | null | undefined
  now?: () => number
  onPairingSecret?: (secret: string) => void
  /** Receives unexpected errors. */
  onError?: (error: unknown) => void
  /** Generators and time limits, for tests. */
  engine?: Pick<TutorEngineOptions, 'newId' | 'newSeed' | 'assessTimeoutMs' | 'courseTimeoutMs'>
}

export interface Daemon {
  app: Hono
  db: DatabaseSync
  engine: TutorEngine
  /** Verified Tier 2 scenes, served by `GET /api/stage/frame/:hash`. */
  stageFrames: StageFrames
  /** Tier 3 clips whose post-checkpoint cut waits for a locked prediction. */
  videoCheckpoints: VideoCheckpoints
  /** The secret that pairs a browser right now. */
  readonly pairingSecret: string
  /** Where external agents connect, or null while that is off. */
  readonly mcpSocket: string | null
  /** Settles once answers left over from an earlier process have been dealt with and the MCP socket is open. */
  ready: Promise<void>
  close(): Promise<void>
}

export function createDaemonApp(o: DaemonOptions = {}): Daemon {
  const dbPath = o.dbPath ?? ':memory:'
  const now = o.now ?? Date.now
  const onError = o.onError ?? ((error: unknown) => console.error(error))
  const installation = openInstallation(dbPath)
  const db = openBrain(dbPath)
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600)
  seedBlockchainDomain(db, { now: now() })
  ensureStageTables(db)
  const providers = o.providers ?? builtInProviders(installation.provider ?? o.provider)
  const engine = new TutorEngine({ db, providers, digestKey: installation.key, now, ...o.engine })
  const auth = new Auth({
    key: installation.key,
    now,
    pairingSecret: o.pairingSecret,
    autoPair: o.devAutoPair ?? false,
    onSecret: o.onPairingSecret,
  })
  const grants = new GrantStore({ dbPath, now: () => engine.now() })
  const bridge = new McpBridge({
    db,
    grants,
    digestKey: installation.key,
    now: () => engine.now(),
    socketPath: socketPathOf(o.mcpSocket, dbPath),
    onError,
  })
  const stageFrames = new StageFrames({ db, now: () => engine.now() })
  const videoCheckpoints = new VideoCheckpoints({ db, now: () => engine.now() })
  const closing = new AbortController()
  const document = openApiDocument(VERSION)

  const app = new Hono()
  app.onError((error, c) => {
    const known = toHttpError(error)
    if (!known) onError(error)
    const { status, code, message, details } = known ?? new HttpError(500, 'internal', 'Something went wrong in the daemon. Its terminal has the details.')
    return c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status)
  })
  // Defaults for every response. A route that sets one of these itself (the Stage frame) keeps its own value.
  app.use(
    secureHeaders({
      overwrite: false,
      xFrameOptions: 'DENY',
      referrerPolicy: 'no-referrer',
      strictTransportSecurity: false,
      contentSecurityPolicy: { frameAncestors: ["'none'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"] },
    }),
  )
  app.use(loopbackOnly)
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY,
      onError: () => {
        throw new HttpError(413, 'too_large', 'That request is too large.')
      },
    }),
    async (c, next) => {
      await next()
      if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
    },
  )

  // --- System and auth -----------------------------------------------------

  app.get('/api/health', (c) => c.json({ ok: true, version: VERSION, dbPath, activeProvider: providers.active.id }))
  app.get('/api/openapi.json', (c) => c.json(document))
  app.get('/api/auth/status', (c) => c.json(auth.status(c)))
  app.post('/api/auth/pair', async (c) => c.json(auth.pair(c, (await body(c, PairBody)).secret)))
  app.post('/api/auth/bootstrap', (c) => c.json(auth.bootstrap(c, remoteAddress(c))))

  // --- Brain ---------------------------------------------------------------

  const asOf = () => engine.now()
  app.get('/api/brain/overview', (c) =>
    c.json(overview(db, { asOf: asOf(), sessions: engine.sessions(), activeProvider: providers.active.id })),
  )
  app.get('/api/brain/atlas', (c) =>
    c.json(atlas(db, { asOf: asOf(), goalId: c.req.query('goalId') || (engine.sessions()[0]?.goalId ?? null) })),
  )
  // Concept ids contain a slash, sent either as it is or encoded.
  app.get('/api/brain/concepts/:conceptId{.+}', (c) =>
    c.json(conceptDetail(db, { asOf: asOf(), conceptId: c.req.param('conceptId') })),
  )
  app.get('/api/brain/calibration', (c) => c.json(calibration(db, { asOf: asOf() })))
  app.post('/api/brain/evidence/:eventId/void', auth.required, async (c) => {
    const { reason } = await body(c, VoidBody)
    const eventId = c.req.param('eventId')
    return c.json(await engine.exclusive((at) => voidEvent(db, eventId, reason, at)))
  })

  // --- Sessions ------------------------------------------------------------

  app.get('/api/sessions', (c) => c.json({ sessions: engine.sessions() }))
  app.post('/api/inquiries', auth.required, async (c) => c.json(await engine.startInquiry(await body(c, InquiryBody))))
  app.get('/api/sessions/:sessionId', (c) => c.json(engine.session(c.req.param('sessionId'))))
  app.post('/api/sessions/:sessionId/actions', auth.required, async (c) =>
    c.json({ ok: true, ...engine.recordAction(c.req.param('sessionId'), await body(c, ActionBody)) }),
  )
  app.post('/api/sessions/:sessionId/submissions', auth.required, async (c) =>
    c.json(await engine.submit(c.req.param('sessionId'), await body(c, SubmissionBody))),
  )
  app.post('/api/sessions/:sessionId/video/unlock', auth.required, async (c) =>
    c.json(videoCheckpoints.unlock(c.req.param('sessionId'), await body(c, VideoUnlockBody))),
  )
  app.get('/api/sessions/:sessionId/events', (c) =>
    streamSession(c, engine, c.req.param('sessionId'), cursorOf(c), closing.signal),
  )

  // --- Stage ---------------------------------------------------------------

  // A sandboxed frame document. It may be framed only by the app origin that asked for it, which `loopbackOnly`
  // has already pinned to a loopback Host.
  app.get('/api/stage/frame/:hash', (c) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host
    const stage = stageFrames.frame(c.req.param('hash'), {
      mount: c.req.query('mount'),
      challenge: c.req.query('challenge'),
      appOrigin: `http://${host}`,
    })
    for (const [name, value] of Object.entries(stage.headers)) c.header(name, value)
    c.header('X-Frame-Options', 'SAMEORIGIN')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    return c.html(stage.html)
  })

  // --- Providers -----------------------------------------------------------

  app.get('/api/providers', async (c) => {
    const list = await providers.list()
    return c.json({
      active: providers.active.id,
      providers: list.map(({ id, label, available, caps, note }) => ({ id, label, available, caps, ...(note ? { note } : {}) })),
    })
  })
  app.post('/api/providers/select', auth.required, async (c) => {
    const { providerId } = await body(c, SelectBody)
    const status = await providers.select(providerId)
    if (!status) throw new HttpError(404, 'not_found', `There is no provider ${providerId}.`)
    if (!status.available)
      throw new HttpError(409, 'provider_unavailable', status.note ?? `${providerId} is not available on this computer.`)
    installation.saveProvider(providerId)
    return c.json({ active: providers.active.id })
  })

  // --- External agents -----------------------------------------------------

  app.get('/api/mcp/grants', (c) => c.json({ socketPath: bridge.socketPath, grants: grants.list() }))
  app.post('/api/mcp/grants', auth.required, async (c) => {
    const { label, scopes, allowedSubjects = '*' } = await body(c, GrantBody)
    const { grant, token } = grants.create({ label, scopes, allowedSubjects: knownSubjects(db, allowedSubjects) })
    return c.json({ grant, token, snippet: stdioSnippet(token, bridge.socketPath) })
  })
  app.post('/api/mcp/grants/:grantId/mute', auth.required, async (c) => {
    const { muted } = await body(c, MuteBody)
    return c.json({ ok: true, grant: grants.mute(c.req.param('grantId'), muted) })
  })
  app.delete('/api/mcp/grants/:grantId', auth.required, (c) =>
    c.json({ ok: true, grant: grants.revoke(c.req.param('grantId')) }),
  )

  app.all('/api/*', () => {
    throw new HttpError(404, 'not_found', 'There is no such endpoint.')
  })
  const webDist = o.webDist === undefined ? WEB_DIST : o.webDist
  if (webDist !== null && existsSync(join(webDist, 'index.html'))) app.use('*', serveWeb(resolve(webDist)))
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'There is nothing here.' } }, 404))

  let closed: Promise<void> | null = null
  return {
    app,
    db,
    engine,
    stageFrames,
    videoCheckpoints,
    get pairingSecret() {
      return auth.secret
    },
    get mcpSocket() {
      return bridge.socketPath
    },
    ready: Promise.all([engine.recover(), bridge.ready]).then(() => {}),
    close: () =>
      (closed ??= (async () => {
        closing.abort()
        await bridge.close()
        await engine.idle()
        await providers.dispose()
        db.close()
        grants.flush()
      })()),
  }
}

export function builtInProviders(active?: string | undefined): ProviderRegistry {
  const installed = [new ReplayProvider(), new CodexAppServerProvider(), new ClaudeCliProvider()]
  return new ProviderRegistry(installed, installed.find((p) => p.id === active)?.id ?? 'replay')
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let value: unknown
  try {
    value = await c.req.json()
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'invalid_request', 'The request body is not JSON.')
  }
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const [first] = parsed.error.issues
  const where = first?.path.join('.')
  throw new HttpError(400, 'invalid_request', `${where ? `${where}: ` : ''}${first?.message ?? 'The request is malformed.'}`, parsed.error.issues)
}

function socketPathOf(chosen: string | null | undefined, dbPath: string): string | null {
  if (chosen !== undefined) return chosen === null ? null : resolve(chosen)
  return dbPath === ':memory:' ? null : join(dirname(resolve(dbPath)), 'brain.sock')
}

/** Accepts `blockchain` for `topic:blockchain`. A misspelled subject is refused here instead of silently showing nothing. */
function knownSubjects(db: DatabaseSync, asked: Grant['allowedSubjects']): Grant['allowedSubjects'] {
  if (asked === '*') return asked
  const exists = db.prepare('SELECT 1 FROM topic WHERE id = ?')
  const ids = asked.map((id) => {
    const found = [id, `topic:${id}`].find((x) => exists.get(x))
    if (!found) throw new HttpError(400, 'invalid_request', `allowedSubjects: there is no subject ${id}.`)
    return found
  })
  return [...new Set(ids)]
}

/** Undefined when the app is called in process, without a socket. */
function remoteAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address ?? 'unknown'
  } catch {
    return undefined
  }
}

/** Takes one event out of the calculation. It stays in the ledger, and so does the learner's reason. */
function voidEvent(db: DatabaseSync, eventId: string, reason: string, now: number) {
  const target = db.prepare('SELECT seq, kind, concept_id AS conceptId FROM evidence_event WHERE event_id = ?').get(eventId) as
    | { seq: number; kind: string; conceptId: string }
    | undefined
  if (!target) throw new HttpError(404, 'not_found', `There is no event ${eventId}.`)
  if (target.kind === 'void') throw new HttpError(409, 'conflict', 'A correction cannot itself be voided.')
  if (db.prepare('SELECT 1 FROM evidence_event WHERE voids = ?').get(target.seq))
    throw new HttpError(409, 'conflict', 'This event was already voided.')
  const after = voidEvidence(db, {
    eventId: `void_${randomUUID()}`,
    voidsEventId: eventId,
    reason: voidReason(reason),
    actor: 'learner',
    note: reason.slice(0, 400),
    now,
  })
  const projection = currentProjection(after, loadGraph(db), target.conceptId)
  return { ok: true as const, conceptId: projection?.conceptId ?? target.conceptId, projection }
}
