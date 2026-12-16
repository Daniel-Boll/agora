import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { GrantScope } from '@agora/brain-mcp/protocol'
import { EpochMs, Id, Sha256Hex } from '@agora/contracts'
import { z } from 'zod'
import { HttpError } from './errors.ts'
import { writePrivateJson } from './private-file.ts'

const USED_WRITE_MS = 60_000

/** One external installation's permission. It names a connection the learner made, not what the agent says it is. */
export const Grant = z.strictObject({
  id: Id,
  label: z.string(),
  /** The token itself is shown once, at creation, and never stored. */
  tokenHash: Sha256Hex,
  scopes: z.array(GrantScope),
  /** Topic ids, each covering the topics below it. `*` is every subject, present and future. */
  allowedSubjects: z.union([z.literal('*'), z.array(Id)]),
  muted: z.boolean(),
  createdAt: EpochMs,
  revokedAt: EpochMs.nullable(),
  lastUsedAt: EpochMs.nullable(),
})
export type Grant = z.infer<typeof Grant>

export const GrantPublicView = Grant.omit({ tokenHash: true })
export type GrantPublicView = z.infer<typeof GrantPublicView>

const Saved = z.strictObject({ v: z.literal(1), grants: z.array(Grant) })

const hashOf = (token: string) => createHash('sha256').update(token).digest()
const publicView = ({ tokenHash: _, ...rest }: Grant): GrantPublicView => rest

/** Grants live in a private file beside the database, apart from the learner's record. In memory for `:memory:`. */
export class GrantStore {
  readonly #path: string | null
  readonly #now: () => number
  #grants: Grant[] = []
  #usedWrittenAt = 0
  #usedUnsaved = false

  constructor(o: { dbPath: string; now: () => number }) {
    this.#path = o.dbPath === ':memory:' ? null : `${o.dbPath}.mcp-grants.json`
    this.#now = o.now
    if (this.#path !== null && existsSync(this.#path))
      this.#grants = Saved.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).grants
  }

  list(): GrantPublicView[] {
    return this.#grants.map(publicView)
  }

  create(o: Pick<Grant, 'label' | 'scopes' | 'allowedSubjects'>): { grant: GrantPublicView; token: string } {
    const token = `agora_mcp_${randomBytes(32).toString('base64url')}`
    const grant: Grant = {
      id: `grant_${randomUUID()}`,
      label: o.label,
      tokenHash: hashOf(token).toString('hex'),
      scopes: GrantScope.options.filter((s) => o.scopes.includes(s)),
      allowedSubjects: o.allowedSubjects,
      muted: false,
      createdAt: this.#now(),
      revokedAt: null,
      lastUsedAt: null,
    }
    this.#write([...this.#grants, grant])
    this.#grants.push(grant)
    return { grant: publicView(grant), token }
  }

  mute(id: string, muted: boolean): GrantPublicView {
    const grant = this.#find(id)
    if (grant.revokedAt !== null) throw new HttpError(409, 'conflict', 'This connection was revoked. Create a new one.')
    return this.#change(grant, { muted })
  }

  /** Cannot be undone. Repeating it keeps the first time. */
  revoke(id: string): GrantPublicView {
    const grant = this.#find(id)
    return grant.revokedAt === null ? this.#change(grant, { revokedAt: this.#now() }) : publicView(grant)
  }

  /** The grant this token opens right now, or why there is none. Read again for every request. */
  authenticate(token: string): Grant | 'unknown' | 'muted' {
    const hash = hashOf(token)
    const grant = this.#grants.find((g) => timingSafeEqual(Buffer.from(g.tokenHash, 'hex'), hash))
    // A revoked token looks the same as one that never existed.
    if (!grant || grant.revokedAt !== null) return 'unknown'
    if (grant.muted) return 'muted'
    this.#touch(grant)
    return grant
  }

  /** Saves what was only noted in memory. */
  flush(): void {
    if (!this.#usedUnsaved) return
    this.#write(this.#grants)
    this.#usedUnsaved = false
    this.#usedWrittenAt = this.#now()
  }

  #find(id: string): Grant {
    const grant = this.#grants.find((g) => g.id === id)
    if (!grant) throw new HttpError(404, 'not_found', `There is no connection ${id}.`)
    return grant
  }

  /** Closing access takes effect at once, even if the file cannot be written. Opening it waits for the file. */
  #change(grant: Grant, change: Partial<Pick<Grant, 'muted' | 'revokedAt'>>): GrantPublicView {
    const next = { ...grant, ...change }
    const closes = next.muted || next.revokedAt !== null
    if (closes) Object.assign(grant, change)
    this.#write(this.#grants.map((g) => (g.id === grant.id ? next : g)))
    Object.assign(grant, change)
    return publicView(grant)
  }

  #touch(grant: Grant): void {
    const now = this.#now()
    grant.lastUsedAt = now
    this.#usedUnsaved = true
    // A busy agent should not cause a disk write per call.
    if (now - this.#usedWrittenAt >= USED_WRITE_MS) this.flush()
  }

  #write(grants: Grant[]): void {
    if (this.#path !== null) writePrivateJson(this.#path, Saved.parse({ v: 1, grants }))
  }
}
