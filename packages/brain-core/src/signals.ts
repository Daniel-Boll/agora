import { createHmac } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ExternalSignalInput, SIGNAL_MAX_BYTES, type SignalReceipt } from '@agora/contracts'
import { all, insert, one, resolveConceptId, run, withWrite } from './db/store.ts'
import { BrainError } from './errors.ts'
import { DAY_MS } from './fsrs.ts'
import { canonicalJson } from './json.ts'
import { normalizeTerm } from './terms.ts'

export const SIGNAL_LIMITS = { perMinute: 10, perPrincipalDay: 50, perDay: 100, retentionMs: 30 * DAY_MS } as const

/**
 * Records one passive mention from an external agent. The caller supplies the authenticated principal and the
 * time. This writes only to `signal`: nothing here can reach the ledger, a level or a recall clock.
 */
export function recordSignal(
  db: DatabaseSync,
  body: unknown,
  context: { principal: string; now: number; digestKey: string },
): SignalReceipt {
  if (Buffer.byteLength(JSON.stringify(body) ?? '') > SIGNAL_MAX_BYTES)
    throw new BrainError('invalid_submission', 'signal is too large')
  const parsed = ExternalSignalInput.safeParse(body)
  if (!parsed.success) throw new BrainError('invalid_submission', 'invalid signal', parsed.error.issues)
  const signal = parsed.data
  const { principal, now } = context
  const keyed = (text: string) => createHmac('sha256', context.digestKey).update(text).digest('hex')
  const receipt = (status: SignalReceipt['status']): SignalReceipt => ({ requestId: signal.requestId, status })

  return withWrite<SignalReceipt>(db, () => {
    const digest = keyed(canonicalJson(signal))
    const prior = one<{ digest: string }>(
      db,
      'SELECT digest FROM signal WHERE principal = ? AND request_id = ?',
      principal,
      signal.requestId,
    )
    if (prior) {
      if (prior.digest !== digest) throw new BrainError('conflict', 'request id reused with different content')
      return receipt('accepted')
    }
    run(db, 'DELETE FROM signal WHERE expires_ms <= ?', now)

    const conceptId = signal.conceptId === undefined ? null : resolveConceptId(db, signal.conceptId)
    if (signal.conceptId !== undefined && conceptId === null) return receipt('ignored')
    // An unknown label is kept only as a keyed digest. It never creates a concept.
    const topicKey = conceptId ?? `label:${keyed(normalizeTerm(signal.topicLabel!))}`
    const day = Math.floor(now / DAY_MS)
    const duplicate = one(
      db,
      'SELECT 1 FROM signal WHERE principal = ? AND topic_key = ? AND kind = ? AND day_utc = ?',
      principal,
      topicKey,
      signal.kind,
      day,
    )
    if (duplicate) return receipt('coalesced')

    const counts = one<{ minute: number; mine: number; everyone: number }>(
      db,
      `SELECT count(*) FILTER (WHERE principal = ?1 AND received_ms > ?2) AS minute,
              count(*) FILTER (WHERE principal = ?1 AND day_utc = ?3) AS mine,
              count(*) FILTER (WHERE day_utc = ?3) AS everyone FROM signal`,
      principal,
      now - 60_000,
      day,
    )!
    const { perMinute, perPrincipalDay, perDay } = SIGNAL_LIMITS
    if (counts.minute >= perMinute || counts.mine >= perPrincipalDay || counts.everyone >= perDay)
      return receipt('ignored')
    insert(db, 'signal', {
      principal,
      request_id: signal.requestId,
      received_ms: now,
      concept_id: conceptId,
      topic_key: topicKey,
      kind: signal.kind,
      day_utc: day,
      digest,
      expires_ms: now + SIGNAL_LIMITS.retentionMs,
    })
    return receipt('accepted')
  })
}

/** Concepts with struggle reported on two separate days in the last week. Each is one optional question. */
export function struggleSuggestions(db: DatabaseSync, now: number): string[] {
  return all<{ id: string }>(
    db,
    `SELECT concept_id AS id FROM signal
     WHERE kind = 'struggle' AND concept_id IS NOT NULL AND received_ms > ? AND received_ms <= ?
     GROUP BY concept_id HAVING count(DISTINCT day_utc) >= 2 ORDER BY concept_id`,
    now - 7 * DAY_MS,
    now,
  ).map((r) => r.id)
}
