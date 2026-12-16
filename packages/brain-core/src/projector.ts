import type {
  Assistance,
  CheckPayload,
  ClaimPayload,
  ClaimStatus,
  ConceptProjection,
  CuePayload,
  DiagnosticHint,
  EvidenceEvent,
  Facet,
  FacetSummary,
  GradedCriterion,
  LevelTransition,
  MisconceptionView,
  Outcome,
  Rating,
  RecallReviewRecord,
  RecallStateView,
  RepairObjective,
} from '@agora/contracts'
import { FACETS } from '@agora/contracts'
import { FSRS_PROFILE, isDue, isStale, recallNow, reviewRecall, type RecallItem } from './fsrs.ts'
import { expandCapabilities, gateSatisfied, independent, type Witness } from './gates.ts'
import {
  activeConcepts,
  conceptKey,
  hardGraph,
  type HardGraph,
  type ConceptKey,
  type ConceptRef,
  type GraphSnapshot,
} from './graph.ts'
import { resolvePolicy, type LearningPolicy, type PolicyRegistry } from './policy.ts'

export interface BrainProjection {
  graphRevision: number
  asOf: number
  throughSeq: number
  concepts: Record<ConceptKey, ConceptProjection>
  /** What the reducer decided about each check, for audit and for the turn that committed it. */
  decisions: Record<string, CheckDecision>
}

export interface CheckDecision {
  conceptId: string
  ver: number
  outcome: Outcome
  assistance: Assistance
  cold: boolean
  /** Counts toward promotion. */
  qualified: boolean
  rating: Rating | null
  reasons: string[]
}

/** Findings as recorded, except that an unsupported assertion by a grader counts as unclear. */
function effectiveFinding(c: GradedCriterion) {
  return (c.finding === 'met' || c.finding === 'contradicted') && c.evidence === null ? 'unclear' : c.finding
}

/** Derives the verdict from clause findings. A stored outcome is never trusted. */
export function deriveOutcome(check: Pick<CheckPayload, 'criteria' | 'error' | 'graded'>): Outcome {
  if (!check.graded) return 'abstain'
  const mandatory = check.criteria.filter((c) => c.role === 'mandatory').map(effectiveFinding)
  if (mandatory.length === 0) return 'abstain'
  if (check.error?.evidence || mandatory.includes('contradicted')) return 'fail'
  if (mandatory.includes('missing')) return 'partial'
  if (mandatory.includes('unclear')) return 'abstain'
  const extensions = check.criteria.filter((c) => c.role === 'extension').map(effectiveFinding)
  return extensions.length > 0 && extensions.every((f) => f === 'met') ? 'strong_pass' : 'pass'
}

const ASSISTANCE_ORDER: readonly Assistance[] = ['none', 'scaffold', 'uncertain', 'revealed']
const worse = (a: Assistance, b: Assistance): Assistance =>
  ASSISTANCE_ORDER.indexOf(a) >= ASSISTANCE_ORDER.indexOf(b) ? a : b

interface Episode {
  firstSeq: number
  submissions: number
  taint: Assistance
}

/** Anything that could leave the target's answer in short-term memory. */
interface Touch {
  seq: number
  atMs: number
  family: string | null
  revealed: boolean
}

interface GradedEpisode {
  firstSeq: number
  episode: string
  concepts: Set<string>
}

interface ClaimState {
  code: string
  statement: string
  critical: boolean
  status: ClaimStatus
  occurrences: number
  recurrences: number
  firstSeenAt: number
  lastSeenAt: number
  resolvedAt: number | null
  openedSeq: number
  /** Unaided episodes showing this same false assertion since it last opened. */
  episodes: Set<string>
  transitions: MisconceptionView['transitions']
}

interface RecallState {
  objectiveId: string
  item: RecallItem
  lastRating: Rating
  previouslyRecalled: boolean
  history: RecallReviewRecord[]
}

interface ConceptState {
  ref: ConceptRef
  throughSeq: number
  assessed: boolean
  level: number
  peak: number
  /** Witnesses must come after this. Moved by a miss or a confirmed critical contradiction. */
  floorSeq: number
  reachedFourAt: number | null
  witnesses: Witness[]
  demotedEpisodes: Set<string>
  repairs: (RepairObjective & { openedSeq: number })[]
  claims: Map<string, ClaimState>
  recall: RecallState | null
  facets: Record<Facet, FacetSummary>
  transitions: LevelTransition[]
  checks: number
  qualifiedPasses: number
  qualifiedFamilies: Set<string>
  coldRecalls: number
  latestCheckAt: number | null
  lastDirectSeq: number
  lastUnaidedPass: { seq: number; atMs: number } | null
  lastFailedReviewSeq: number
}

/** One check with everything that depends on when it happened already settled. */
interface CheckFacts {
  event: EvidenceEvent
  check: CheckPayload
  policy: LearningPolicy
  ref: ConceptRef
  family: string
  recallObjective: string | null
  errorCode: string | null
  claimTests: string[]
  assistance: Assistance
  outcome: Outcome
  cold: boolean
  /** Reasons this submission cannot earn credit. Empty means eligible. */
  disqualified: string[]
  requires: (c: GradedCriterion) => string[]
}

interface HintTrigger {
  kind: 'miss' | 'earned_independence'
  ref: ConceptRef
  eventId: string
  seq: number
  atMs: number
  requires: Set<string>
}

const emptyFacet = (): FacetSummary => ({
  attempts: 0,
  passes: 0,
  assistedPasses: 0,
  lastResult: null,
  lastAssistance: null,
  lastAt: null,
})

const newState = (ref: ConceptRef): ConceptState => ({
  ref,
  throughSeq: 0,
  assessed: false,
  level: 0,
  peak: 0,
  floorSeq: 0,
  reachedFourAt: null,
  witnesses: [],
  demotedEpisodes: new Set(),
  repairs: [],
  claims: new Map(),
  recall: null,
  facets: {
    recall: emptyFacet(),
    explanation: emptyFacet(),
    application: emptyFacet(),
    critique: emptyFacet(),
  },
  transitions: [],
  checks: 0,
  qualifiedPasses: 0,
  qualifiedFamilies: new Set(),
  coldRecalls: 0,
  latestCheckAt: null,
  lastDirectSeq: 0,
  lastUnaidedPass: null,
  lastFailedReviewSeq: 0,
})

const isPass = (o: Outcome) => o === 'pass' || o === 'strong_pass'
const isMiss = (o: Outcome) => o === 'partial' || o === 'fail'
const isOpen = (c: ClaimState) => c.status === 'active' || c.status === 'challenged'
const isBlocked = (s: ConceptState) => [...s.claims.values()].some((c) => c.critical && isOpen(c))
const openRepairs = (s: ConceptState) => s.repairs.filter((r) => r.remaining.length > 0)

/**
 * Rebuilds everything the Brain claims about the learner from recorded observations.
 *
 * Pure and deterministic: no clock, no storage and no model. Pass the full ledger, including `void` rows.
 * A voided check loses its findings but stays on the timeline, because the learner still saw that question.
 */
export function project(
  ledger: readonly EvidenceEvent[],
  graph: GraphSnapshot,
  registry: PolicyRegistry,
  asOf: number,
): BrainProjection {
  return new Replay(graph, registry, asOf).run(ledger)
}

class Replay {
  readonly #graph: GraphSnapshot
  readonly #registry: PolicyRegistry
  readonly #asOf: number
  readonly #states = new Map<ConceptKey, ConceptState>()
  readonly #episodes = new Map<string, Episode>()
  readonly #instances = new Map<string, string>()
  readonly #inputs = new Map<string, string>()
  readonly #touches = new Map<string, Touch[]>()
  readonly #gradedEpisodes = new Map<string, GradedEpisode>()
  readonly #batches = new Map<string, { closed: boolean; waiting: CheckFacts[] }>()
  readonly #triggers: HintTrigger[] = []
  readonly #decisions: Record<string, CheckDecision> = {}

  constructor(graph: GraphSnapshot, registry: PolicyRegistry, asOf: number) {
    this.#graph = graph
    this.#registry = registry
    this.#asOf = asOf
  }

  run(ledger: readonly EvidenceEvent[]): BrainProjection {
    const events = ledger.filter((e) => e.atMs <= this.#asOf).sort((a, b) => a.seq - b.seq)
    const voided = new Set(events.flatMap((e) => (e.voids === null ? [] : [e.voids])))
    const voidedIds = new Set<string>()
    for (const e of events) {
      const isVoided =
        voided.has(e.seq) ||
        // A finding that rested on a voided event falls with it.
        (e.payload.kind === 'claim' &&
          e.payload.causeEventId !== null &&
          voidedIds.has(e.payload.causeEventId))
      if (isVoided) voidedIds.add(e.eventId)
      switch (e.payload.kind) {
        case 'check':
          this.#check(e, e.payload, isVoided)
          break
        case 'cue':
          if (!isVoided) this.#cue(e, e.payload)
          break
        case 'claim':
          if (!isVoided) this.#claim(e, e.payload)
          break
        case 'void':
          break
      }
    }
    return this.#finish(events.at(-1)?.seq ?? 0)
  }

  #state(ref: ConceptRef): ConceptState {
    const key = conceptKey(ref.conceptId, ref.ver)
    let state = this.#states.get(key)
    if (!state) {
      state = newState(ref)
      this.#states.set(key, state)
    }
    return state
  }

  #contract(ref: ConceptRef) {
    return this.#graph.contracts[conceptKey(ref.conceptId, ref.ver)]
  }

  // --- Ontology mapping ----------------------------------------------------

  /** Follows merges and splits for one observation. Unmapped work stays with the concept it measured. */
  #canonicalCheck(event: EvidenceEvent, check: CheckPayload) {
    let ref: ConceptRef = { conceptId: event.conceptId, ver: event.ver }
    let family = check.family
    let recallObjective = check.recallObjective
    let errorCode = check.error?.code ?? null
    let claimTests = check.claimTests
    const seen = new Set<string>()
    for (;;) {
      const key = conceptKey(ref.conceptId, ref.ver)
      if (seen.has(key)) break
      seen.add(key)
      const eq = this.#graph.equivalences.find(
        (q) => conceptKey(q.from.conceptId, q.from.ver) === key && q.families[family] !== undefined,
      )
      if (!eq) break
      const to = eq.families[family]!
      const sameTarget = (r: ConceptRef) => r.conceptId === to.conceptId && r.ver === to.ver
      const mapCode = (code: string) => {
        const claim = eq.claims[code]
        return claim && sameTarget(claim) ? claim.code : code
      }
      recallObjective =
        eq.recall && eq.recall.objective === recallObjective && sameTarget(eq.recall.to)
          ? eq.recall.to.objective
          : null
      errorCode = errorCode === null ? null : mapCode(errorCode)
      claimTests = claimTests.map(mapCode)
      family = to.family
      ref = { conceptId: to.conceptId, ver: to.ver }
    }
    return { ref, family, recallObjective, errorCode, claimTests }
  }

  /** A concept and everything that inherited its subject matter. */
  #successors(conceptId: string): Set<string> {
    const all = new Set([conceptId])
    for (const id of all)
      for (const eq of this.#graph.equivalences)
        if (eq.from.conceptId === id) for (const s of eq.successors) all.add(s.conceptId)
    return all
  }

  #related(ids: Iterable<string>): Set<string> {
    const all = new Set<string>()
    for (const id of ids) for (const s of this.#successors(id)) all.add(s)
    return all
  }

  // --- Timeline ------------------------------------------------------------

  #episode(id: string, seq: number): Episode {
    let episode = this.#episodes.get(id)
    if (!episode) {
      episode = { firstSeq: seq, submissions: 0, taint: 'none' }
      this.#episodes.set(id, episode)
    }
    return episode
  }

  #touch(concepts: Iterable<string>, touch: Touch): void {
    for (const id of concepts) {
      const list = this.#touches.get(id)
      if (list) list.push(touch)
      else this.#touches.set(id, [touch])
    }
  }

  #cue(event: EvidenceEvent, cue: CuePayload): void {
    // A bare mention gives nothing away, so it neither teaches nor resets a gap.
    if (cue.cue === 'mention') return
    const revealed = cue.cue === 'revealed' || cue.cue === 'solution_opened'
    if (cue.episode !== null) {
      const episode = this.#episode(cue.episode, event.seq)
      episode.taint = worse(episode.taint, cue.cue === 'scaffold' ? 'scaffold' : 'revealed')
    }
    this.#touch(this.#related([event.conceptId, ...cue.alsoReveals]), {
      seq: event.seq,
      atMs: event.atMs,
      family: cue.family,
      revealed,
    })
  }

  /** Whether enough has happened since the last related contact for an answer to come from memory. */
  #gapSatisfied(conceptId: string, hardNeighbors: readonly string[], family: string, atMs: number, policy: LearningPolicy) {
    const touches = this.#touches.get(conceptId)
    const last = touches?.at(-1)
    if (!touches || !last) return true
    if (atMs - last.atMs >= policy.coldGapMs) return true
    if (touches.some((t) => atMs - t.atMs < policy.coldGapMs && t.family === family)) return false
    const tooClose = this.#related([conceptId, ...hardNeighbors])
    let intervening = 0
    for (const g of this.#gradedEpisodes.values())
      if (g.firstSeq > last.seq && ![...g.concepts].some((id) => tooClose.has(id))) intervening++
    return intervening >= policy.interveningEpisodes
  }

  #check(event: EvidenceEvent, check: CheckPayload, isVoided: boolean): void {
    const policy = resolvePolicy(this.#registry, event.policy)
    const { ref, family, recallObjective, errorCode, claimTests } = this.#canonicalCheck(event, check)
    const episode = this.#episode(check.episode, event.seq)
    const subject = this.#related([event.conceptId, ref.conceptId, ...check.reveals])

    let assistance = episode.taint
    for (const aid of check.aid) assistance = worse(assistance, aid.level)
    if (check.signals.usedOutsideHelp) assistance = worse(assistance, 'uncertain')

    const outcome = deriveOutcome(check)
    const gap = this.#gapSatisfied(ref.conceptId, check.hardNeighbors, family, event.atMs, policy)
    const first = episode.submissions === 0
    const instanceKey = `${ref.conceptId}\n${check.instance}`
    const seenInstance = (this.#instances.get(instanceKey) ?? check.episode) !== check.episode
    const inputKey = `${ref.conceptId}\n${check.inputDigest}`
    const inputOrigin = this.#inputs.get(inputKey)
    const contractFamily = this.#contract(ref)?.families.find((f) => f.id === family)
    const lastReveal = this.#touches.get(ref.conceptId)?.findLast((t) => t.revealed)

    const disqualified: string[] = []
    const reject = (when: boolean, reason: string) => when && disqualified.push(reason)
    reject(check.phase === 'practice', 'practice')
    reject(check.courseOnly, 'course_only')
    reject(!contractFamily, 'unknown_family')
    reject(!first, 'not_first_submission')
    reject(seenInstance, 'instance_already_seen')
    reject(inputOrigin !== undefined && inputOrigin !== event.conceptId, 'duplicate_after_merge')
    reject(assistance === 'revealed', 'answer_revealed')
    reject(assistance === 'uncertain', 'uncertain_help')
    reject(
      lastReveal !== undefined &&
        !gap &&
        (check.retrieval || lastReveal.family === null || lastReveal.family === family),
      'restates_recent_reveal',
    )

    const cold =
      check.retrieval &&
      check.responseKind === 'constructed' &&
      assistance === 'none' &&
      first &&
      !seenInstance &&
      gap

    // Facts about what the learner saw. These hold even if the grade is later voided.
    episode.submissions++
    episode.taint = check.aid.reduce<Assistance>((t, a) => worse(t, a.level), episode.taint)
    if (!this.#instances.has(instanceKey)) this.#instances.set(instanceKey, check.episode)
    if (inputOrigin === undefined) this.#inputs.set(inputKey, event.conceptId)
    this.#touch(subject, {
      seq: event.seq,
      atMs: event.atMs,
      family,
      revealed: check.aid.some((a) => a.level === 'revealed'),
    })

    const facts: CheckFacts = {
      event,
      check,
      policy,
      ref,
      family,
      recallObjective,
      errorCode,
      claimTests,
      assistance,
      outcome,
      cold,
      disqualified,
      requires: (c) => [...this.#related(c.requires)],
    }
    this.#decisions[event.eventId] = {
      conceptId: ref.conceptId,
      ver: ref.ver,
      outcome,
      assistance,
      cold,
      qualified: !isVoided && disqualified.length === 0 && isPass(outcome),
      rating: null,
      reasons: isVoided ? ['voided', ...disqualified] : disqualified,
    }

    if (!isVoided && outcome !== 'abstain' && !check.courseOnly && check.phase !== 'practice') {
      const graded = this.#gradedEpisodes.get(check.episode)
      if (graded) for (const id of subject) graded.concepts.add(id)
      else
        this.#gradedEpisodes.set(check.episode, {
          firstSeq: episode.firstSeq,
          episode: check.episode,
          concepts: new Set(subject),
        })
    }

    if (!check.placement) {
      if (!isVoided) this.#apply(facts)
      return
    }
    // Placement stays pending until the batch closes, then applies in order. An abandoned batch is practice.
    let batch = this.#batches.get(check.placement.batchId)
    if (!batch) {
      batch = { closed: false, waiting: [] }
      this.#batches.set(check.placement.batchId, batch)
    }
    if (batch.closed) return
    if (!isVoided) batch.waiting.push(facts)
    if (check.placement.closes) {
      batch.closed = true
      for (const waiting of batch.waiting.splice(0)) this.#apply(waiting)
    }
  }

  // --- Reducer -------------------------------------------------------------

  #apply(f: CheckFacts): void {
    const { event, check, outcome, assistance } = f
    if (check.courseOnly) return
    const s = this.#state(f.ref)
    s.throughSeq = Math.max(s.throughSeq, event.seq)
    if (outcome === 'abstain') return

    const eligible = f.disqualified.length === 0
    const unaided = assistance === 'none'
    this.#observeFacets(s, f, eligible)
    s.checks++
    s.latestCheckAt = event.atMs
    if (check.phase === 'practice') {
      if (f.errorCode !== null) this.#observeError(s, f, f.errorCode)
      return
    }
    s.assessed = true
    s.lastDirectSeq = event.seq

    this.#rateRecall(s, f)
    const confirmedCritical = this.#updateClaims(s, f, eligible)

    const miss = isMiss(outcome) && unaided && !f.disqualified.includes('unknown_family')
    if (miss) {
      const missed = check.criteria.filter((c) => c.role === 'mandatory' && effectiveFinding(c) !== 'met')
      this.#triggers.push({
        kind: 'miss',
        ref: f.ref,
        eventId: event.eventId,
        seq: event.seq,
        atMs: event.atMs,
        requires: new Set(missed.flatMap(f.requires)),
      })
    }
    if ((miss && !check.stretch) || confirmedCritical) {
      s.floorSeq = Math.max(s.floorSeq, event.seq)
      if (miss && !check.stretch) this.#failedReview(s, f)
      return
    }
    if (!eligible || !isPass(outcome)) return

    const capabilities = expandCapabilities(
      check.criteria.filter((c) => effectiveFinding(c) === 'met').map((c) => c.capability),
    )
    const witness: Witness = {
      eventId: event.eventId,
      seq: event.seq,
      atMs: event.atMs,
      submissionId: event.submissionId ?? event.eventId,
      episode: check.episode,
      family: f.family,
      assistance,
      cold: f.cold,
      strong: outcome === 'strong_pass',
      checked: check.validator.kind === 'deterministic' && check.receiptDigest !== null,
      capabilities,
      requires: check.criteria.flatMap(f.requires),
    }
    s.qualifiedPasses++
    s.qualifiedFamilies.add(f.family)
    if (f.cold) s.coldRecalls++
    if (unaided) {
      s.lastUnaidedPass = { seq: event.seq, atMs: event.atMs }
      for (const repair of s.repairs) {
        if (repair.remaining.length === 0 || event.seq <= repair.openedSeq) continue
        repair.remaining = repair.remaining.filter((c) => !capabilities.has(c))
        if (repair.remaining.length === 0) {
          repair.clearedBy = event.eventId
          repair.clearedAt = event.atMs
        }
      }
    }
    this.#promote(s, witness, f)
    s.witnesses.push(witness)
  }

  #observeFacets(s: ConceptState, f: CheckFacts, eligible: boolean): void {
    for (const facet of FACETS) {
      const findings = f.check.criteria
        .filter((c) => c.facet === facet && c.role === 'mandatory')
        .map(effectiveFinding)
      if (findings.length === 0 || findings.includes('unclear')) continue
      const result = findings.includes('contradicted')
        ? 'fail'
        : findings.includes('missing')
          ? 'partial'
          : 'pass'
      const summary = s.facets[facet]
      summary.attempts++
      if (result === 'pass') {
        if (eligible && f.assistance === 'none') summary.passes++
        else summary.assistedPasses++
      }
      summary.lastResult = result
      summary.lastAssistance = f.assistance
      summary.lastAt = f.event.atMs
    }
  }

  /** Scores only the declared recall objective, whatever else the same answer got right or wrong. */
  #rateRecall(s: ConceptState, f: CheckFacts): void {
    const recall = this.#contract(f.ref)?.recall
    const { check, event } = f
    if (!recall || !f.cold || f.recallObjective !== recall.objectiveId) return
    if (!recall.families.includes(f.family) || f.disqualified.length > 0) return
    const core = check.criteria.filter((c) => c.recallCore).map(effectiveFinding)
    if (core.length === 0) return
    const lost = core.includes('missing') || core.includes('contradicted')
    if (!lost && core.includes('unclear')) return

    // The first cold attempt starts the clock. After that only due reviews count, and since the shortest
    // interval is a day this also caps scoring at once per 24 hours.
    const prior = s.recall
    if (prior && !isDue(prior.item, event.atMs)) return
    const { selfCorrected, reportedDifficulty, effortless } = check.signals
    const rating: Rating = lost ? 1 : selfCorrected || reportedDifficulty ? 2 : effortless ? 4 : 3
    const { item, forecast } = reviewRecall(prior?.item ?? null, rating, event.atMs)
    s.recall = {
      objectiveId: recall.objectiveId,
      item,
      lastRating: rating,
      previouslyRecalled: (prior?.previouslyRecalled ?? false) || rating > 1,
      history: [
        ...(prior?.history ?? []),
        {
          eventId: event.eventId,
          seq: event.seq,
          atMs: event.atMs,
          rating,
          forecast,
          stability: item.stability,
          difficulty: item.difficulty,
          intervalDays: item.intervalDays,
        },
      ],
    }
    this.#decisions[event.eventId]!.rating = rating
  }

  #failedReview(s: ConceptState, f: CheckFacts): void {
    const { check, event } = f
    const isReview = check.review || check.phase === 'review' || check.phase === 'final'
    // `peak` rather than `level`: failing again after a demotion still names something to repair.
    if (!isReview || check.targetLevel > s.peak) return
    s.lastFailedReviewSeq = event.seq

    const mandatory = check.criteria.filter((c) => c.role === 'mandatory')
    const missed = mandatory.filter((c) => effectiveFinding(c) !== 'met')
    const objective = missed.length > 0 ? missed : mandatory
    const capabilities = [...new Set(objective.map((c) => c.capability))].sort()
    const repair = {
      id: `repair:${event.eventId}`,
      capabilities,
      remaining: [...capabilities],
      criterionIds: objective.map((c) => c.id),
      sourceEventId: event.eventId,
      openedAt: event.atMs,
      openedSeq: event.seq,
      clearedBy: null,
      clearedAt: null,
    }
    // Failing the same thing twice is one objective, now counted from the latest failure.
    const same = s.repairs.findIndex(
      (r) => r.remaining.length > 0 && r.capabilities.join() === capabilities.join(),
    )
    if (same >= 0) s.repairs[same] = { ...repair, id: s.repairs[same]!.id }
    else s.repairs.push(repair)

    if (s.level === 0 || check.targetLevel > s.level || s.demotedEpisodes.has(check.episode)) return
    s.demotedEpisodes.add(check.episode)
    this.#moveLevel(s, f.event, s.level - 1, 'failed_review', [])
  }

  #moveLevel(
    s: ConceptState,
    event: EvidenceEvent,
    to: number,
    reason: LevelTransition['reason'],
    witnesses: string[],
  ): void {
    s.transitions.push({
      eventId: event.eventId,
      seq: event.seq,
      atMs: event.atMs,
      from: s.level,
      to,
      reason,
      witnesses,
    })
    s.level = to
    s.peak = Math.max(s.peak, to)
    if (to === 4) s.reachedFourAt = event.seq
  }

  #promote(s: ConceptState, current: Witness, f: CheckFacts): void {
    if (openRepairs(s).length > 0) return
    const ctx = {
      level: s.level,
      executable: this.#contract(f.ref)?.executable ?? true,
      blocked: isBlocked(s),
      reachedFourAt: s.reachedFourAt,
    }
    const companions = s.witnesses
      .filter(
        (w) =>
          w.seq > s.floorSeq &&
          current.seq > s.floorSeq &&
          Math.abs(current.atMs - w.atMs) <= f.policy.witnessWindowMs &&
          independent(w, current),
      )
      .sort((a, b) => b.seq - a.seq || (a.eventId < b.eventId ? -1 : 1))
    for (let target = 5; target > s.level; target--) {
      const companion = companions.find((w) => gateSatisfied(target, w, current, ctx))
      if (!companion) continue
      this.#moveLevel(s, f.event, target, 'promotion', [companion.eventId, current.eventId])
      if (target >= 4)
        this.#triggers.push({
          kind: 'earned_independence',
          ref: s.ref,
          eventId: f.event.eventId,
          seq: f.event.seq,
          atMs: f.event.atMs,
          requires: new Set([...companion.requires, ...current.requires]),
        })
      return
    }
  }

  // --- Misconceptions ------------------------------------------------------

  #setClaim(claim: ClaimState, status: ClaimStatus, event: EvidenceEvent): void {
    claim.status = status
    claim.transitions.push({ status, eventId: event.eventId, seq: event.seq, atMs: event.atMs })
  }

  /** Finds or opens a claim as suspected, reopening a resolved one as a recurrence. */
  #openClaim(s: ConceptState, code: string, event: EvidenceEvent): ClaimState {
    const origin = { conceptId: event.conceptId, ver: event.ver }
    const known =
      this.#contract(s.ref)?.misconceptions.find((m) => m.code === code) ??
      this.#contract(origin)?.misconceptions.find((m) => m.code === code)
    let claim = s.claims.get(code)
    if (!claim) {
      claim = {
        code,
        statement: known?.statement ?? code,
        critical: known?.critical ?? false,
        status: 'suspected',
        occurrences: 0,
        recurrences: 0,
        firstSeenAt: event.atMs,
        lastSeenAt: event.atMs,
        resolvedAt: null,
        openedSeq: event.seq,
        episodes: new Set(),
        transitions: [],
      }
      s.claims.set(code, claim)
      this.#setClaim(claim, 'suspected', event)
    } else if (claim.status === 'resolved') {
      claim.recurrences++
      claim.resolvedAt = null
      claim.openedSeq = event.seq
      claim.episodes = new Set()
      this.#setClaim(claim, 'suspected', event)
    }
    claim.lastSeenAt = event.atMs
    return claim
  }

  /** Records a false assertion. Returns true when this confirms a critical one. */
  #observeError(s: ConceptState, f: CheckFacts, code: string): boolean {
    const { check, event } = f
    if (!check.error?.evidence) return false
    const claim = this.#openClaim(s, code, event)
    claim.occurrences++
    if (check.phase === 'practice') return false
    if (f.assistance === 'none') claim.episodes.add(check.episode)
    const family = this.#contract(f.ref)?.families.find((x) => x.id === f.family)
    const trusted =
      check.error.discriminating &&
      check.validator.kind === 'deterministic' &&
      check.receiptDigest !== null &&
      family !== undefined &&
      family.discriminates.includes(code)
    if (claim.status === 'challenged') {
      this.#setClaim(claim, 'active', event)
      return false
    }
    if (claim.status !== 'suspected' || !(trusted || claim.episodes.size >= 2)) return false
    this.#setClaim(claim, 'active', event)
    return claim.critical
  }

  #updateClaims(s: ConceptState, f: CheckFacts, eligible: boolean): boolean {
    const { check, event } = f
    const confirmed = f.errorCode !== null && this.#observeError(s, f, f.errorCode)
    const explained = check.criteria.some(
      (c) => effectiveFinding(c) === 'met' && expandCapabilities([c.capability]).has('explain'),
    )
    for (const code of f.claimTests) {
      const claim = s.claims.get(code)
      if (!claim || claim.status === 'resolved' || (code === f.errorCode && check.error?.evidence)) continue
      const resolves =
        eligible &&
        isPass(f.outcome) &&
        f.assistance === 'none' &&
        explained &&
        event.seq > claim.openedSeq &&
        !claim.episodes.has(check.episode)
      if (resolves) {
        this.#setClaim(claim, 'resolved', event)
        claim.resolvedAt = event.atMs
      } else if (claim.status === 'active') this.#setClaim(claim, 'challenged', event)
    }
    return confirmed
  }

  #claim(event: EvidenceEvent, payload: ClaimPayload): void {
    let ref: ConceptRef = { conceptId: event.conceptId, ver: event.ver }
    let code = payload.code
    for (const eq of this.#graph.equivalences) {
      const to = eq.claims[code]
      if (to && eq.from.conceptId === ref.conceptId && eq.from.ver === ref.ver) {
        ref = { conceptId: to.conceptId, ver: to.ver }
        code = to.code
      }
    }
    const s = this.#state(ref)
    s.throughSeq = Math.max(s.throughSeq, event.seq)
    if (payload.op === 'suspect') this.#openClaim(s, code, event)
    else {
      const claim = s.claims.get(code)
      if (claim?.status === 'active') this.#setClaim(claim, 'challenged', event)
    }
  }

  // --- Reference time ------------------------------------------------------

  #finish(throughSeq: number): BrainProjection {
    for (const c of activeConcepts(this.#graph)) this.#state({ conceptId: c.id, ver: c.ver })
    const policy = resolvePolicy(this.#registry, this.#registry.current)
    const ready = new Map<string, boolean>()
    for (const c of activeConcepts(this.#graph))
      ready.set(c.id, this.#isReady(this.#state({ conceptId: c.id, ver: c.ver }), policy))
    const hints = this.#hints(ready, policy)
    const hard = hardGraph(this.#graph.edges)
    const pending = new Map<ConceptKey, number>()
    for (const batch of this.#batches.values())
      for (const w of batch.waiting) {
        const key = conceptKey(w.ref.conceptId, w.ref.ver)
        pending.set(key, (pending.get(key) ?? 0) + 1)
      }

    const concepts: Record<ConceptKey, ConceptProjection> = {}
    for (const key of [...new Set([...this.#states.keys(), ...pending.keys()])].sort()) {
      const s = this.#states.get(key) ?? this.#stateFromKey(key)
      const isCurrent = this.#graph.concepts[s.ref.conceptId]?.ver === s.ref.ver
      const blocked = isBlocked(s)
      concepts[key] = {
        conceptId: s.ref.conceptId,
        ver: s.ref.ver,
        throughSeq: s.throughSeq,
        assessed: s.assessed,
        level: s.level,
        peak: s.peak,
        contested: blocked && s.level > 0,
        ready: isCurrent && (ready.get(s.ref.conceptId) ?? false),
        recallReady: isCurrent && this.#recallReady(s.ref, hard, policy),
        support: {
          checks: s.checks,
          qualifiedPasses: s.qualifiedPasses,
          independentChecks: s.qualifiedFamilies.size,
          coldRecalls: s.coldRecalls,
          latestCheckAt: s.latestCheckAt,
          pendingWitnesses: s.witnesses
            .filter((w) => w.seq > s.floorSeq && this.#asOf - w.atMs <= policy.witnessWindowMs)
            .map((w) => ({
              eventId: w.eventId,
              seq: w.seq,
              atMs: w.atMs,
              family: w.family,
              capabilities: [...w.capabilities].sort(),
              cold: w.cold,
              strong: w.strong,
              assistance: w.assistance,
            })),
        },
        facets: s.facets,
        recallState: this.#recallView(s.recall, policy),
        claims: [...s.claims.values()]
          .sort((a, b) => (a.code < b.code ? -1 : 1))
          .map((c) => ({
            code: c.code,
            statement: c.statement,
            critical: c.critical,
            status: c.status,
            blocking: c.critical && isOpen(c),
            occurrences: c.occurrences,
            recurrences: c.recurrences,
            firstSeenAt: c.firstSeenAt,
            lastSeenAt: c.lastSeenAt,
            resolvedAt: c.resolvedAt,
            transitions: c.transitions,
          })),
        repairs: s.repairs.map(({ openedSeq: _, ...repair }) => repair),
        hints: isCurrent ? (hints.get(s.ref.conceptId) ?? []) : [],
        transitions: s.transitions,
        pendingPlacement: pending.get(key) ?? 0,
      }
    }
    return {
      graphRevision: this.#graph.revision,
      asOf: this.#asOf,
      throughSeq,
      concepts,
      decisions: this.#decisions,
    }
  }

  #stateFromKey(key: ConceptKey): ConceptState {
    const at = key.lastIndexOf('@')
    return newState({ conceptId: key.slice(0, at), ver: Number(key.slice(at + 1)) })
  }

  #recallView(r: RecallState | null, policy: LearningPolicy): RecallStateView | null {
    if (!r) return null
    return {
      objectiveId: r.objectiveId,
      profile: FSRS_PROFILE,
      stability: r.item.stability,
      difficulty: r.item.difficulty,
      lastReviewAt: r.item.lastReviewAt,
      dueAt: r.item.dueAt,
      intervalDays: r.item.intervalDays,
      lapses: r.item.lapses,
      lastRating: r.lastRating,
      previouslyRecalled: r.previouslyRecalled,
      estimatedRecall: r.previouslyRecalled ? recallNow(r.item, this.#asOf) : null,
      due: isDue(r.item, this.#asOf),
      stale: isStale(r.item, r.previouslyRecalled, this.#asOf, policy.staleBelow),
      history: r.history,
    }
  }

  #isReady(s: ConceptState, policy: LearningPolicy): boolean {
    if (s.level < policy.readyLevel || isBlocked(s) || openRepairs(s).length > 0) return false
    if (s.recall?.previouslyRecalled)
      return s.recall.lastRating > 1 && !isStale(s.recall.item, true, this.#asOf, policy.staleBelow)
    const pass = s.lastUnaidedPass
    return (
      pass !== null &&
      this.#asOf - pass.atMs <= policy.readyEvidenceMs &&
      pass.seq > s.lastFailedReviewSeq
    )
  }

  /** One hop from direct evidence over today's edges. Hints never feed other hints. */
  #recallReady(ref: ConceptRef, { parents, children }: HardGraph, policy: LearningPolicy): boolean {
    const neighbors = [...parents(ref.conceptId), ...children(ref.conceptId)]
    const families = this.#contract(ref)?.recall.families ?? []
    return families.some((f) => this.#gapSatisfied(ref.conceptId, neighbors, f, this.#asOf, policy))
  }

  #hints(ready: Map<string, boolean>, policy: LearningPolicy): Map<string, DiagnosticHint[]> {
    const { parents } = hardGraph(this.#graph.edges)
    const newest = new Map<string, DiagnosticHint>()
    const add = (t: HintTrigger, target: string, reason: DiagnosticHint['reason']) => {
      const concept = this.#graph.concepts[target]
      if (concept?.status !== 'active') return
      const state = this.#states.get(conceptKey(target, concept.ver))
      if (state && state.lastDirectSeq > t.seq) return
      newest.set(`${target}\n${reason}`, {
        target,
        reason,
        via: t.ref.conceptId,
        sourceEventId: t.eventId,
        atMs: t.atMs,
        expiresAt: t.atMs + policy.hintTtlMs,
      })
    }
    for (const t of this.#triggers.sort((a, b) => a.seq - b.seq)) {
      if (this.#asOf >= t.atMs + policy.hintTtlMs) continue
      const required = parents(t.ref.conceptId).filter((id) => t.requires.has(id))
      if (t.kind === 'miss') {
        if (required.length === 0) add(t, t.ref.conceptId, 'probe_differently')
        for (const id of required) if (!ready.get(id)) add(t, id, 'probe_gap')
      } else {
        for (const id of required) {
          const concept = this.#graph.concepts[id]
          const state = concept && this.#states.get(conceptKey(id, concept.ver))
          if (!state?.assessed) add(t, id, 'check_assumption')
        }
      }
    }
    const byTarget = new Map<string, DiagnosticHint[]>()
    for (const key of [...newest.keys()].sort()) {
      const hint = newest.get(key)!
      byTarget.set(hint.target, [...(byTarget.get(hint.target) ?? []), hint])
    }
    return byTarget
  }
}

/** The projection for a concept's current assessment version. */
export function currentProjection(
  projection: BrainProjection,
  graph: GraphSnapshot,
  conceptId: string,
): ConceptProjection | undefined {
  const concept = graph.concepts[conceptId]
  return concept && projection.concepts[conceptKey(conceptId, concept.ver)]
}

