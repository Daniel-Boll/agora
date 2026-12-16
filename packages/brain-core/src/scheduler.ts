import type { Capability, ConceptProjection, DifficultyBand, Goal } from '@agora/contracts'
import { activeConcepts, closure, contractOf, hardGraph, type GraphSnapshot } from './graph.ts'
import { currentProjection, type BrainProjection } from './projector.ts'

/** Level an internal prerequisite needs when the goal does not name it. */
const PREREQUISITE_LEVEL = 3
const REVIEW_CADENCE = 4

export interface FrontierItem {
  conceptId: string
  level: number
  required: number
}

export interface Frontier {
  /** Unmet concepts whose hard prerequisites are all ready. */
  teach: FrontierItem[]
  /** Unmet concepts still waiting on prerequisites. A learner may still attempt them directly. */
  blocked: (FrontierItem & { waitingFor: string[] })[]
  /** Previously achieved work that needs another look. Kept apart from new teaching. */
  review: { conceptId: string; reasons: ('repair' | 'contested' | 'due' | 'stale')[]; dueAt: number | null }[]
  /** Concepts whose prerequisite was ready once and is not now. Their own history stays. */
  checkPrerequisite: { conceptId: string; prerequisite: string }[]
  /** Every explicit target met with no blocking misconception. The final assessment comes next. */
  targetsMet: boolean
}

interface Scope {
  required: Map<string, number>
  targets: string[]
  state: (id: string) => ConceptProjection | undefined
  parents: (id: string) => string[]
  children: (id: string) => string[]
}

const openRepair = (p: ConceptProjection | undefined) => p?.repairs.some((r) => r.remaining.length > 0) ?? false
const blocked = (p: ConceptProjection | undefined) => p?.claims.some((c) => c.blocking) ?? false

function scopeOf(graph: GraphSnapshot, projection: BrainProjection, goal: Goal | null): Scope {
  const { parents, children } = hardGraph(graph.edges)
  const active = new Set(activeConcepts(graph).map((c) => c.id))
  const explicit = new Map(
    goal
      ? goal.targets.filter((t) => active.has(t.conceptId)).map((t) => [t.conceptId, t.level])
      : [...active].map((id) => [id, PREREQUISITE_LEVEL]),
  )
  const required = new Map(
    [...closure(explicit.keys(), parents)]
      .filter((id) => active.has(id))
      .sort()
      .map((id) => [id, explicit.get(id) ?? PREREQUISITE_LEVEL]),
  )
  return {
    required,
    targets: [...explicit.keys()],
    state: (id) => currentProjection(projection, graph, id),
    parents,
    children,
  }
}

const isUnmet = (s: Scope, id: string) => (s.state(id)?.level ?? 0) < (s.required.get(id) ?? 0)

/** The zone of proximal development for a goal, or for every active concept without one. */
export function planFrontier(graph: GraphSnapshot, projection: BrainProjection, goal: Goal | null): Frontier {
  const s = scopeOf(graph, projection, goal)
  const frontier: Frontier = { teach: [], blocked: [], review: [], checkPrerequisite: [], targetsMet: false }
  for (const [id, required] of s.required) {
    const p = s.state(id)
    const waitingFor = s.parents(id).filter((parent) => !s.state(parent)?.ready)
    if (isUnmet(s, id)) {
      const item = { conceptId: id, level: p?.level ?? 0, required }
      if (waitingFor.length === 0) frontier.teach.push(item)
      else frontier.blocked.push({ ...item, waitingFor })
    }
    for (const prerequisite of waitingFor)
      if ((s.state(prerequisite)?.peak ?? 0) >= PREREQUISITE_LEVEL)
        frontier.checkPrerequisite.push({ conceptId: id, prerequisite })
    if (p && p.peak > 0) {
      const reasons: Frontier['review'][number]['reasons'] = []
      if (openRepair(p)) reasons.push('repair')
      if (p.contested) reasons.push('contested')
      if (p.recallState?.due) reasons.push('due')
      if (p.recallState?.stale) reasons.push('stale')
      if (reasons.length > 0)
        frontier.review.push({ conceptId: id, reasons, dueAt: p.recallState?.dueAt ?? null })
    }
  }
  frontier.targetsMet =
    s.targets.length > 0 && s.targets.every((id) => !isUnmet(s, id) && !blocked(s.state(id)) && !openRepair(s.state(id)))
  return frontier
}

// --- Placement -------------------------------------------------------------

export interface PlacementSample {
  conceptId: string
  family: string
  band: DifficultyBand
  result: 'pass' | 'miss' | 'ungraded'
}

export interface PlacementChoice {
  conceptId: string
  band: DifficultyBand
  /** Families already used on this concept. Pick another. */
  avoidFamilies: string[]
  /** Distinct unmet targets this concept leads to, counting itself. */
  coverage: number
  reason: 'band' | 'conflicting_evidence' | 'untouched_branch' | 'fresh_family'
}

const BANDS: readonly DifficultyBand[] = ['easy', 'intermediate', 'difficult']
export const MAX_PLACEMENT_PROBES = 5

/**
 * Picks the next diagnostic by coverage: easy, then intermediate, then difficult, then up to two more where
 * the evidence conflicts or a branch is untouched. Returns null when placement should close.
 */
export function nextPlacement(
  graph: GraphSnapshot,
  projection: BrainProjection,
  goal: Goal | null,
  samples: readonly PlacementSample[],
): PlacementChoice | null {
  if (samples.length >= MAX_PLACEMENT_PROBES) return null
  const s = scopeOf(graph, projection, goal)
  const targets = new Set(s.targets.filter((id) => isUnmet(s, id)))
  const coverage = (id: string) => [...closure([id], s.children)].filter((x) => targets.has(x)).length
  const hinted = (id: string) => (s.state(id)?.hints.some((h) => h.reason === 'probe_gap') ? 1 : 0)
  const bandOf = (id: string) => contractOf(graph, id)?.band ?? 'intermediate'
  const sampled = new Set(samples.map((x) => x.conceptId))
  const best = (ids: string[]) =>
    ids.sort((a, b) => coverage(b) - coverage(a) || hinted(b) - hinted(a) || (a < b ? -1 : 1))[0]
  const choose = (id: string, reason: PlacementChoice['reason']): PlacementChoice => ({
    conceptId: id,
    band: bandOf(id),
    avoidFamilies: samples.filter((x) => x.conceptId === id).map((x) => x.family),
    coverage: coverage(id),
    reason,
  })
  const untouched = [...s.required.keys()].filter((id) => !sampled.has(id))

  if (samples.length < BANDS.length) {
    const wanted = samples.length
    for (const distance of [0, 1, 2]) {
      const inBand = untouched.filter((id) => Math.abs(BANDS.indexOf(bandOf(id)) - wanted) === distance)
      const id = best(inBand)
      if (id) return choose(id, 'band')
    }
  } else {
    const conflicted = [...sampled].filter((id) => {
      const results = new Set(samples.filter((x) => x.conceptId === id).map((x) => x.result))
      return results.has('pass') && results.has('miss')
    })
    // A missed prerequisite under a passed child is also a conflict.
    const passed = samples.filter((x) => x.result === 'pass').map((x) => x.conceptId)
    const below = closure(passed, s.parents)
    const missedBelow = samples
      .filter((x) => x.result === 'miss' && below.has(x.conceptId) && !passed.includes(x.conceptId))
      .map((x) => x.conceptId)
    const conflict = best([...new Set([...conflicted, ...missedBelow])])
    if (conflict) return choose(conflict, 'conflicting_evidence')
    const id = best(untouched)
    if (id) return choose(id, 'untouched_branch')
    return null
  }
  const again = best([...sampled].filter((id) => s.required.has(id)))
  return again ? choose(again, 'fresh_family') : null
}

// --- Teaching --------------------------------------------------------------

export interface TeachingState {
  /** Teaching episodes completed since the last interleaved review. */
  episodesSinceReview: number
  /** The concept most recently taught, so a review picks a different one. */
  focus: string | null
}

export interface TeachingChoice {
  conceptId: string
  mode: 'repair' | 'review' | 'cold_check' | 'teach'
  reason: string
  need: Need | null
}

/**
 * Chooses the next exercise: open repairs, then a spaced review every fourth episode, then the ready concept
 * that unblocks the most. Reviews wait until an answer would come from memory. Returns null when there is nothing
 * useful to do now: either the goal is met, or every remaining review needs more time.
 */
export function nextTeaching(
  graph: GraphSnapshot,
  projection: BrainProjection,
  goal: Goal | null,
  state: TeachingState,
): TeachingChoice | null {
  const s = scopeOf(graph, projection, goal)
  const frontier = planFrontier(graph, projection, goal)
  const pick = (conceptId: string, mode: TeachingChoice['mode'], reason: string): TeachingChoice => ({
    conceptId,
    mode,
    reason,
    need: nextNeed(s.state(conceptId)),
  })

  const repair = frontier.review.find((r) => r.reasons.includes('repair') || r.reasons.includes('contested'))
  if (repair) return pick(repair.conceptId, 'repair', 'a failed review or open misconception needs a direct retest')

  const oldestDue = frontier.review
    .filter((r) => r.reasons.includes('due') && r.conceptId !== state.focus && s.state(r.conceptId)?.recallReady)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || (a.conceptId < b.conceptId ? -1 : 1))[0]
  if (state.episodesSinceReview >= REVIEW_CADENCE) {
    if (oldestDue) return pick(oldestDue.conceptId, 'review', 'oldest recall that is due')
    const earlier = [...s.required.keys()]
      .map((id) => ({ id, p: s.state(id) }))
      .filter(({ id, p }) => id !== state.focus && p?.recallReady && p.level > 0 && p.support.latestCheckAt !== null)
      .sort((a, b) => a.p!.support.latestCheckAt! - b.p!.support.latestCheckAt! || (a.id < b.id ? -1 : 1))[0]
    if (earlier) return pick(earlier.id, 'cold_check', 'nothing is due, so revisit the skill checked longest ago')
  }

  const unblocks = (id: string) =>
    s
      .children(id)
      .filter((c) => isUnmet(s, c) && s.parents(c).every((p) => p === id || s.state(p)?.ready)).length
  const canProgress = (id: string) => nextNeed(s.state(id))?.ready !== false
  const teach = frontier.teach.sort(
    (a, b) => unblocks(b.conceptId) - unblocks(a.conceptId) || (a.conceptId < b.conceptId ? -1 : 1),
  )
  const next = teach.find((t) => canProgress(t.conceptId))
  if (next) {
    const n = unblocks(next.conceptId)
    return pick(next.conceptId, 'teach', n > 0 ? `unblocks ${n} more` : 'prerequisites are ready')
  }
  if (oldestDue) return pick(oldestDue.conceptId, 'review', 'oldest recall that is due')
  // Everything unmet waits on a prerequisite. Work on the nearest one that can be checked.
  const waiting = frontier.blocked
    .flatMap((b) => b.waitingFor)
    .sort()
    .find((id) => s.state(id)?.recallReady)
  return waiting ? pick(waiting, 'cold_check', 'other concepts wait for this prerequisite to be ready') : null
}

export interface Need {
  capability: Capability
  /** It must come from memory. */
  cold: boolean
  /** False when it must be cold and too little has happened since related work. Do something else first. */
  ready: boolean
  /** Families already used by a pending witness. They cannot supply an independent one. */
  avoidFamilies: string[]
}

/** The one capability whose evidence would most advance this concept, or null at level 5. */
export function nextNeed(p: ConceptProjection | undefined): Need | null {
  if (!p) return { capability: 'mechanism', cold: true, ready: true, avoidFamilies: [] }
  const repair = p.repairs.find((r) => r.remaining.length > 0)
  if (repair) return { capability: repair.remaining[0]!, cold: false, ready: true, avoidFamilies: [] }
  if (p.claims.some((c) => c.blocking)) return { capability: 'explain', cold: false, ready: true, avoidFamilies: [] }
  if (p.level === 5) return null

  const reachedFourAt = p.transitions.findLast((t) => t.to === 4)?.seq ?? 0
  const pending = p.support.pendingWitnesses.filter((w) => p.level < 4 || (w.seq > reachedFourAt && w.strong))
  const avoidFamilies = [...new Set(pending.map((w) => w.family))]
  if (p.level === 4) {
    const defended = pending.some((w) => w.capabilities.includes('defend') && w.assistance === 'none')
    if (!defended) return { capability: 'defend', cold: false, ready: true, avoidFamilies }
    const cold = !pending.some((w) => w.cold)
    return { capability: 'teach_back', cold, ready: !cold || p.recallReady, avoidFamilies }
  }
  const coldMechanism = pending.some((w) => w.cold && w.capabilities.includes('mechanism'))
  const applied = pending.some((w) => w.capabilities.some((c) => c === 'apply' || c === 'transfer'))
  // The two can come in either order, so a skill that is still warm gets its application first.
  return coldMechanism || (!p.recallReady && !applied)
    ? { capability: 'apply', cold: false, ready: true, avoidFamilies }
    : { capability: 'mechanism', cold: true, ready: p.recallReady, avoidFamilies }
}
