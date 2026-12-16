import type { DatabaseSync } from 'node:sqlite'
import {
  deriveOutcome,
  loadGoal,
  loadGraph,
  loadLedger,
  loadSkillMap,
  planFrontier,
  projectBrain,
  resolveConceptId,
  type BrainProjection,
  type GraphSnapshot,
} from '@agora/brain-core'
import type { CheckPayload, EvidenceEvent, Goal, VoidPayload } from '@agora/contracts'
import type { SessionSummary } from '@agora/tutor-engine'
import { HttpError } from './errors.ts'
import type { Atlas, ConceptDetail, EvidenceEntry, Overview } from './schemas.ts'

/** Read-only views of the Brain. Each is computed from the ledger and the graph when asked for. */

function loadGoals(db: DatabaseSync): Goal[] {
  const ids = db.prepare('SELECT id FROM goal ORDER BY id').all() as { id: string }[]
  return ids.map(({ id }) => loadGoal(db, id)!)
}

export function overview(
  db: DatabaseSync,
  o: { asOf: number; sessions: SessionSummary[]; activeProvider: string },
): Overview {
  const map = loadSkillMap(db, { asOf: o.asOf })
  const levels = new Map(map.nodes.map((n) => [n.concept.id, n.projection.level]))
  const { review } = planFrontier(loadGraph(db), projectBrain(db, { asOf: o.asOf }), null)
  return {
    graphRevision: map.graphRevision,
    dueCount: review.filter((r) => r.reasons.some((x) => x !== 'stale')).length,
    topics: map.topics,
    goals: loadGoals(db).map((g) => ({
      id: g.id,
      title: g.title,
      targetCount: g.targets.length,
      metCount: g.targets.filter((t) => (levels.get(t.conceptId) ?? 0) >= t.level).length,
    })),
    sessions: o.sessions,
    activeProvider: o.activeProvider,
  }
}

export function atlas(db: DatabaseSync, o: { asOf: number; goalId: string | null }): Atlas {
  const goal = o.goalId === null ? null : findGoal(db, o.goalId)
  const projection = projectBrain(db, { asOf: o.asOf })
  const map = loadSkillMap(db, { asOf: o.asOf, goalId: goal?.id ?? null, projection })
  const frontier = planFrontier(loadGraph(db), projection, goal)
  const ready = new Set(frontier.teach.map((x) => x.conceptId))
  const targets = new Map(goal?.targets.map((t) => [t.conceptId, t.level]))
  const shown = new Set(map.nodes.map((n) => n.concept.id))
  return {
    graphRevision: map.graphRevision,
    asOf: map.asOf,
    activeGoalId: goal?.id ?? null,
    goals: loadGoals(db).map((g) => ({
      id: g.id,
      title: g.title,
      targets: g.targets.map(({ conceptId, ver, level }) => ({ conceptId, ver, level })),
    })),
    topics: map.topics,
    concepts: map.nodes.map(({ concept: c, projection: p }) => ({
      id: c.id,
      scope: c.scope,
      slug: c.slug,
      title: c.title,
      definition: c.definition,
      topicIds: map.memberships.filter((m) => m.conceptId === c.id).map((m) => m.topicId),
      ver: c.ver,
      projection: p,
      isGoalTarget: targets.has(c.id),
      targetLevel: targets.get(c.id) ?? null,
      inFrontier: ready.has(c.id),
    })),
    edges: map.edges
      .filter((e) => shown.has(e.src) && shown.has(e.dst))
      .map(({ src, dst, kind, rationale }) => ({ src, dst, kind, rationale })),
    frontier: {
      targetsMet: frontier.targetsMet,
      frontierConceptIds: [...ready],
      reviewQueueIds: frontier.review.map((r) => r.conceptId),
      repairQueueIds: frontier.review
        .filter((r) => r.reasons.includes('repair') || r.reasons.includes('contested'))
        .map((r) => r.conceptId),
    },
  }
}

/** Accepts `blockchain-v1` for `goal:blockchain-v1`. */
function findGoal(db: DatabaseSync, id: string): Goal {
  const goal = loadGoal(db, id) ?? loadGoal(db, `goal:${id}`)
  if (!goal) throw new HttpError(404, 'not_found', `There is no goal ${id}.`)
  return goal
}

export function conceptDetail(db: DatabaseSync, o: { asOf: number; conceptId: string }): ConceptDetail {
  const id = resolveConceptId(db, o.conceptId)
  const map = loadSkillMap(db, { asOf: o.asOf })
  const nodes = new Map(map.nodes.map((n) => [n.concept.id, n]))
  const node = id ? nodes.get(id) : undefined
  if (!node) throw new HttpError(404, 'not_found', `There is no concept ${o.conceptId}.`)
  const { concept: c, projection } = node
  const linked = (conceptId: string) => {
    const n = nodes.get(conceptId)
    return n ? [{ conceptId, title: n.concept.title, level: n.projection.level }] : []
  }
  return {
    concept: { id: c.id, scope: c.scope, slug: c.slug, title: c.title, definition: c.definition, ver: c.ver },
    projection,
    evidence: evidenceOf(db, c.id, o.asOf),
    analogies: map.edges
      .filter((e) => e.kind === 'analogy' && (e.src === c.id || e.dst === c.id))
      .flatMap((e) => linked(e.src === c.id ? e.dst : e.src).map((x) => ({ ...x, rationale: e.rationale }))),
    prerequisites: map.edges
      .filter((e) => e.dst === c.id && (e.kind === 'hard' || e.kind === 'soft'))
      .flatMap((e) => linked(e.src).map((x) => ({ ...x, kind: e.kind }))),
  }
}

// --- Evidence in words -----------------------------------------------------

function evidenceOf(db: DatabaseSync, conceptId: string, asOf: number): EvidenceEntry[] {
  const { decisions } = projectBrain(db, { asOf })
  const ledger = loadLedger(db)
  const graph = loadGraph(db)
  const voided = new Set(ledger.flatMap((e) => (e.voids === null ? [] : [e.voids])))
  const closed = new Set(
    ledger.flatMap((e) =>
      e.payload.kind === 'check' && e.payload.placement?.closes && !voided.has(e.seq) ? [e.payload.placement.batchId] : [],
    ),
  )
  return ledger
    .filter((e) => e.conceptId === conceptId || resolveConceptId(db, e.conceptId) === conceptId)
    .map((e) => ({
      seq: e.seq,
      eventId: e.eventId,
      atMs: e.atMs,
      kind: e.payload.kind,
      ...describe(e, graph, (batchId) => closed.has(batchId), decisions),
      voided: voided.has(e.seq),
    }))
}

type Described = Pick<EvidenceEntry, 'outcome' | 'probeType' | 'assistance' | 'summary'>

function describe(e: EvidenceEvent, graph: GraphSnapshot, isClosed: (batchId: string) => boolean, decisions: BrainProjection['decisions']): Described {
  const { payload } = e
  const contract = graph.contracts[`${e.conceptId}@${e.ver}`]
  const titleOf = (family: string | null) => contract?.families.find((f) => f.id === family)?.title ?? family ?? 'a task'
  const beliefOf = (code: string) => contract?.misconceptions.find((m) => m.code === code)?.statement ?? code
  switch (payload.kind) {
    case 'check': {
      const probeType = contract?.families.find((f) => f.id === payload.family)?.kind ?? payload.family
      // Placement results stay private until the last question, so they cannot steer the rest.
      if (payload.placement && !isClosed(payload.placement.batchId))
        return { probeType, summary: `${titleOf(payload.family)}. The result appears when placement ends.` }
      const belief = payload.error ? ` It fits the idea "${beliefOf(payload.error.code)}"` : ''
      return {
        outcome: deriveOutcome(payload),
        probeType,
        assistance: decisions[e.eventId]?.assistance ?? 'none',
        summary: `${titleOf(payload.family)}, ${WHERE[payload.phase]}.${belief}`,
      }
    }
    case 'cue':
      return { summary: CUES[payload.cue] }
    case 'claim':
      return { summary: `${payload.op === 'suspect' ? 'Possible misconception' : 'Counterexample posed for'}: "${beliefOf(payload.code)}"` }
    case 'void':
      return { summary: `Event #${e.voids} no longer counts: ${payload.note ?? REASONS[payload.reason]}` }
  }
}

const WHERE: Record<CheckPayload['phase'], string> = {
  placement: 'in placement',
  teaching: 'while learning',
  practice: 'as practice',
  review: 'in review',
  challenge: 'as a challenge',
  final: 'in the final',
}

const CUES = {
  taught: 'The idea was explained.',
  scaffold: 'A hint was given after a miss.',
  revealed: 'The answer was shown, so this attempt cannot earn credit.',
  solution_opened: 'The solution was opened.',
  mention: 'The idea came up elsewhere.',
}

const REASONS: Record<VoidPayload['reason'], string> = {
  grade_disputed: 'the grade was disputed',
  outside_help: 'it was made with outside help',
  technical_failure: 'something went wrong technically',
  recorded_in_error: 'it was recorded by mistake',
}

/** Sorts the learner's own words into the recorded reasons. The words themselves are kept as the note. */
export function voidReason(text: string): VoidPayload['reason'] {
  if (/\b(?:help|helped|looked|searched|copied|google\w*|chatgpt|notes)\b/i.test(text)) return 'outside_help'
  if (/\b(?:bug|crash\w*|glitch|broken|froze|technical|network|display\w*)\b/i.test(text)) return 'technical_failure'
  if (/\b(?:accident\w*|mistake\w*|misclick\w*|typo|by error|in error|wrong button)\b/i.test(text)) return 'recorded_in_error'
  return 'grade_disputed'
}
