import type { BrainDiff, ConceptDiff } from '@agora/contracts'
import type { BrainProjection } from './projector.ts'

const change = <T>(from: T, to: T) => (from === to ? null : { from, to })

/** What visibly changed between two projections, with the events that caused each level change. */
export function diffProjections(before: BrainProjection, after: BrainProjection): BrainDiff {
  const concepts: ConceptDiff[] = []
  for (const [key, b] of Object.entries(after.concepts)) {
    const a = before.concepts[key]
    const claimsBefore = new Map(a?.claims.map((c) => [c.code, c.status]))
    const claimsAfter = new Map(b.claims.map((c) => [c.code, c.status]))
    const claims = [...new Set([...claimsBefore.keys(), ...claimsAfter.keys()])].sort().flatMap((code) => {
      const from = claimsBefore.get(code) ?? null
      const to = claimsAfter.get(code) ?? null
      return from === to ? [] : [{ code, from, to }]
    })
    const openBefore = new Set(a?.repairs.filter((r) => r.clearedBy === null).map((r) => r.id))
    const openAfter = new Set(b.repairs.filter((r) => r.clearedBy === null).map((r) => r.id))
    const hintId = (h: { reason: string; via: string }) => `${h.reason}\n${h.via}`
    const hintsBefore = new Set(a?.hints.map(hintId))
    const dueFrom = a?.recallState?.dueAt ?? null
    const dueTo = b.recallState?.dueAt ?? null
    const lapses = b.recallState?.lapses ?? 0
    const level = change(a?.level ?? 0, b.level)
    const diff: ConceptDiff = {
      conceptId: b.conceptId,
      ver: b.ver,
      level,
      peak: change(a?.peak ?? 0, b.peak),
      witnesses: level
        ? b.transitions
            .slice(a?.transitions.length ?? 0)
            .flatMap((t) => (t.witnesses.length > 0 ? t.witnesses : [t.eventId]))
        : [],
      recall:
        dueFrom === dueTo && lapses === (a?.recallState?.lapses ?? 0) ? null : { dueFrom, dueTo, lapses },
      claims,
      repairsOpened: [...openAfter].filter((id) => !openBefore.has(id)),
      repairsCleared: [...openBefore].filter((id) => !openAfter.has(id)),
      hintsAdded: b.hints
        .filter((h) => !hintsBefore.has(hintId(h)))
        .map(({ reason, via }) => ({ reason, via })),
    }
    const changed =
      diff.level ||
      diff.peak ||
      diff.recall ||
      [diff.claims, diff.repairsOpened, diff.repairsCleared, diff.hintsAdded].some((l) => l.length > 0)
    if (changed) concepts.push(diff)
  }
  return {
    graphRevision: after.graphRevision,
    fromSeq: before.throughSeq,
    toSeq: after.throughSeq,
    concepts,
  }
}
