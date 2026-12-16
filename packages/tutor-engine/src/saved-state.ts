import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SkillMapSnapshot } from '@agora/contracts'
import type { SessionState } from './state.ts'

const HEADER = 'AGORA STATE v1'

const sign = (body: string, key: string) => createHmac('sha256', key).update(`saved-state\n${body}`).digest('hex')
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/**
 * A short block a learner can paste elsewhere. It points at this installation's ledger and is signed with its key.
 * It is a summary: pasting it back never grants a level.
 */
export function saveState(sessionId: string, state: SessionState, map: SkillMapSnapshot, key: string): string {
  const targets = new Map(map.goal?.targets.map((t) => [t.conceptId, t.level]))
  const body = [
    HEADER,
    `session ${sessionId}`,
    `goal ${map.goal?.id ?? '-'}`,
    `as-of ${new Date(map.asOf).toISOString()} ledger ${map.throughSeq} graph ${map.graphRevision}`,
    `phase ${state.phase} focus ${state.focus ?? '-'}`,
    ...map.nodes
      .filter((n) => targets.has(n.concept.id))
      .map(({ concept, projection: p }) =>
        [
          `${concept.id}@${concept.ver}`,
          p.assessed ? `L${p.level}/${targets.get(concept.id)}` : 'unsampled',
          ...(p.recallState ? [`due ${day(p.recallState.dueAt)}`] : []),
          ...p.claims.filter((c) => c.status !== 'resolved').map((c) => `!${c.code}`),
        ].join(' '),
      ),
  ].join('\n')
  return `${body}\nsig ${sign(body, key)}`
}

/** Whether this installation wrote the block and nothing in it has changed. */
export function verifyState(block: string, key: string): boolean {
  const at = block.trimEnd().lastIndexOf('\nsig ')
  if (at < 0 || !block.startsWith(HEADER)) return false
  const given = Buffer.from(block.trimEnd().slice(at + 5))
  const wanted = Buffer.from(sign(block.slice(0, at), key))
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}
