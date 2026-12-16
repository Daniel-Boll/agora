import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { HttpError } from './errors.ts'

export const SESSION_COOKIE = 'agora_session'
export const CSRF_HEADER = 'X-Agora-CSRF'

const SESSION_DAYS = 30
const MAX_FAILURES = 10
const FAILURE_WINDOW_MS = 60_000

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost'])

function isLoopbackUrl(url: string): boolean {
  try {
    const { protocol, hostname, username } = new URL(url)
    return (protocol === 'http:' || protocol === 'https:') && username === '' && LOOPBACK_NAMES.has(hostname)
  } catch {
    return false
  }
}

/**
 * Accepts only loopback names. A page on another site that points its own domain at 127.0.0.1 still sends its
 * own name in `Host`, and a cross-site request names its site in `Origin`.
 */
export const loopbackOnly: MiddlewareHandler = async (c, next) => {
  const host = c.req.header('host') ?? new URL(c.req.url).host
  if (!/^[a-z0-9.]+(?::\d{1,5})?$/i.test(host) || !isLoopbackUrl(`http://${host}`))
    throw new HttpError(403, 'bad_host', 'Agorá answers only on 127.0.0.1 and localhost.')
  const origin = c.req.header('origin')
  if (origin !== undefined && !isLoopbackUrl(origin))
    throw new HttpError(403, 'bad_origin', 'Agorá does not accept requests from other sites.')
  await next()
}

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

export interface AuthOptions {
  /** Signs session cookies, so a paired browser stays paired across restarts. */
  key: string
  now: () => number
  /** A secret that works any number of times. Without one, a new single-use secret is made. */
  pairingSecret?: string | undefined
  /** Lets a browser on this computer pair without a secret. Development only. */
  autoPair: boolean
  /** Called with each new single-use secret, so the terminal can show it. */
  onSecret?: ((secret: string) => void) | undefined
}

interface PairedSession {
  token: string
  csrf: string
}

/** Pairs browsers with this daemon and recognizes them afterwards. */
export class Auth {
  readonly #o: AuthOptions
  #singleUse: string | null = null
  #failures: number[] = []

  constructor(options: AuthOptions) {
    this.#o = options
    if (options.pairingSecret === undefined) this.#renew()
  }

  /** The secret that pairs a browser right now. */
  get secret(): string {
    return this.#o.pairingSecret ?? this.#singleUse!
  }

  #renew(): void {
    this.#singleUse = randomBytes(16).toString('base64url')
    this.#o.onSecret?.(this.#singleUse)
  }

  #sign(purpose: string, value: string): string {
    return createHmac('sha256', this.#o.key).update(`${purpose}\n${value}`).digest('base64url')
  }

  #session(c: Context): PairedSession | null {
    const token = getCookie(c, SESSION_COOKIE)
    const [id, issued, signature] = token?.split('.') ?? []
    if (!token || !id || !issued || !signature) return null
    if (!same(signature, this.#sign('session', `${id}.${issued}`))) return null
    const age = this.#o.now() - Number.parseInt(issued, 36)
    return age < SESSION_DAYS * 86_400_000 ? { token, csrf: this.#sign('csrf', token) } : null
  }

  #grant(c: Context): { authenticated: true; csrfToken: string } {
    const head = `${randomBytes(18).toString('base64url')}.${this.#o.now().toString(36)}`
    const token = `${head}.${this.#sign('session', head)}`
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/', maxAge: SESSION_DAYS * 86_400 })
    return { authenticated: true, csrfToken: this.#sign('csrf', token) }
  }

  status(c: Context): { authenticated: boolean; pairingRequired: boolean; csrfToken: string | null } {
    const session = this.#session(c)
    return { authenticated: session !== null, pairingRequired: session === null && !this.#o.autoPair, csrfToken: session?.csrf ?? null }
  }

  pair(c: Context, secret: string): { authenticated: true; csrfToken: string } {
    const now = this.#o.now()
    this.#failures = this.#failures.filter((at) => now - at < FAILURE_WINDOW_MS)
    if (this.#failures.length >= MAX_FAILURES)
      throw new HttpError(429, 'too_many_attempts', 'Too many wrong pairing secrets. Wait a minute and try again.')
    if (!same(secret, this.secret)) {
      this.#failures.push(now)
      throw new HttpError(401, 'bad_secret', 'That pairing secret is wrong or was already used.')
    }
    if (this.#o.pairingSecret === undefined) this.#renew()
    return this.#grant(c)
  }

  bootstrap(c: Context, remoteAddress: string | undefined): { authenticated: true; csrfToken: string } {
    const isLoopback = remoteAddress === undefined || /^(?:127\.|::1$|::ffff:127\.)/.test(remoteAddress)
    if (!this.#o.autoPair || !isLoopback)
      throw new HttpError(403, 'pairing_required', 'Pair this browser with the secret shown in the daemon\'s terminal.')
    return this.#grant(c)
  }

  /** Guards every route that changes something. */
  readonly required: MiddlewareHandler = async (c, next) => {
    const session = this.#session(c)
    if (!session) throw new HttpError(401, 'not_paired', 'Pair this browser first.')
    if (!same(c.req.header(CSRF_HEADER) ?? '', session.csrf))
      throw new HttpError(403, 'bad_csrf', 'The CSRF token is missing or does not belong to this session.')
    await next()
  }
}
