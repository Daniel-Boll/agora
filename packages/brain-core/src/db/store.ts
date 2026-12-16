import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import {
  AssessmentContract,
  EvidenceEvent,
  EvidenceEventPayload,
  type ConceptStatus,
  type Edge,
  type EdgeKind,
  type Goal,
  type SkillMapSnapshot,
} from '@agora/contracts'
import { BrainError, CycleError } from '../errors.ts'
import {
  activeConcepts,
  conceptKey,
  findPath,
  topologicalOrder,
  type Equivalence,
  type GraphConcept,
  type GraphSnapshot,
} from '../graph.ts'
import { canonicalJson } from '../json.ts'
import { DEFAULT_POLICIES, type PolicyRegistry } from '../policy.ts'
import { currentProjection, project, type BrainProjection } from '../projector.ts'

// --- Transactions ----------------------------------------------------------

type Sync<T> = T extends PromiseLike<unknown> ? never : T

/**
 * Runs `fn` under the single write lock and commits, or rolls everything back. Nested calls join the outer
 * transaction. Work must be synchronous: never hold the lock across a model, browser or network call.
 */
export function withWrite<T>(db: DatabaseSync, fn: () => Sync<T>): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result: unknown = fn()
    if (result instanceof Promise) throw new TypeError('write transactions must be synchronous')
    db.exec('COMMIT')
    return result as T
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

const PREVIEW = Symbol('preview')

/** Runs a write, returns its result and leaves the database untouched. */
export function previewWrite<T>(db: DatabaseSync, fn: () => Sync<T>): T {
  if (db.isTransaction) throw new BrainError('conflict', 'cannot preview inside a transaction')
  let result!: T
  try {
    withWrite<void>(db, () => {
      result = fn()
      throw PREVIEW
    })
  } catch (error) {
    if (error !== PREVIEW) throw error
  }
  return result
}

type Row = Record<string, SQLInputValue>

export function all<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}

export function one<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined
}

export function run(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): void {
  db.prepare(sql).run(...params)
}

/** Table and column names come from code, never from input. */
export function insert(db: DatabaseSync, table: string, row: Row): number {
  const columns = Object.keys(row)
  const result = db
    .prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    .run(...Object.values(row))
  return Number(result.lastInsertRowid)
}

// --- Graph -----------------------------------------------------------------

export function graphRevision(db: DatabaseSync): number {
  return one<{ rev: number | null }>(db, 'SELECT max(rev) AS rev FROM graph_change')?.rev ?? 0
}

export interface GraphDelta {
  /** Concepts this change involves. An undo refuses to run under a later change to any of them. */
  concepts: string[]
  [key: string]: unknown
}

export function recordGraphChange(
  db: DatabaseSync,
  change: { atMs: number; actor: string; operation: string; delta: GraphDelta },
): number {
  const rev = graphRevision(db) + 1
  insert(db, 'graph_change', {
    rev,
    at_ms: change.atMs,
    actor: change.actor,
    operation: change.operation,
    delta_json: canonicalJson(change.delta),
  })
  return rev
}

/** Ontology migrations still in force, oldest first. */
export function activeMigrations(db: DatabaseSync): { rev: number; operation: string; delta: GraphDelta }[] {
  const changes = all<{ rev: number; operation: string; delta_json: string }>(
    db,
    "SELECT rev, operation, delta_json FROM graph_change WHERE operation IN ('merge','split','undo') ORDER BY rev",
  ).map((c) => ({ rev: c.rev, operation: c.operation, delta: JSON.parse(c.delta_json) as GraphDelta }))
  const undone = new Set(changes.filter((c) => c.operation === 'undo').map((c) => c.delta['undoes']))
  return changes.filter((c) => c.operation !== 'undo' && !undone.has(c.rev))
}

export function loadGraph(db: DatabaseSync): GraphSnapshot {
  const concepts: Record<string, GraphConcept> = {}
  const rows = all<Omit<GraphConcept, 'ver'> & { ver: number | null }>(
    db,
    `SELECT c.id, c.scope, c.slug, c.status, c.redirect, max(a.ver) AS ver
     FROM concept c LEFT JOIN assessment a ON a.concept_id = c.id GROUP BY c.id ORDER BY c.id`,
  )
  for (const row of rows) if (row.ver !== null) concepts[row.id] = { ...row, ver: row.ver }
  const contracts: GraphSnapshot['contracts'] = {}
  for (const row of all<{ concept_id: string; ver: number; contract_json: string }>(
    db,
    'SELECT concept_id, ver, contract_json FROM assessment',
  ))
    contracts[conceptKey(row.concept_id, row.ver)] = AssessmentContract.parse(JSON.parse(row.contract_json))
  return {
    revision: graphRevision(db),
    concepts,
    contracts,
    edges: loadEdges(db),
    equivalences: activeMigrations(db).flatMap((m) =>
      (m.delta['equivalences'] as Omit<Equivalence, 'rev'>[]).map((e) => ({ ...e, rev: m.rev })),
    ),
  }
}

function loadEdges(db: DatabaseSync): Edge[] {
  return all<Edge>(db, 'SELECT src, dst, kind, rationale FROM edge ORDER BY src, dst, kind').map((e) => ({ ...e }))
}

/** Follows merge redirects to the concept that now carries this id. */
export function resolveConceptId(db: DatabaseSync, id: string): string | null {
  const row = one<{ id: string; redirect: string | null }>(db, 'SELECT id, redirect FROM concept WHERE id = ?', id)
  if (!row) return null
  return row.redirect === null ? row.id : resolveConceptId(db, row.redirect)
}

const wouldCycle = `
  WITH RECURSIVE reachable(id) AS (
    SELECT ?
    UNION
    SELECT e.dst FROM edge e JOIN reachable r ON e.src = r.id WHERE e.kind = 'hard'
  )
  SELECT EXISTS(SELECT 1 FROM reachable WHERE id = ?) AS reject`

export interface EdgeRef {
  src: string
  dst: string
  kind: EdgeKind
}

/**
 * Applies edge edits inside the caller's write transaction. Removals go first, each hard insertion is checked
 * against everything before it, and the final graph is validated as a whole.
 */
export function editEdges(db: DatabaseSync, edits: { remove?: EdgeRef[]; add?: Edge[] }): void {
  if (!db.isTransaction) throw new BrainError('conflict', 'edge edits need a write transaction')
  for (const e of edits.remove ?? [])
    run(db, 'DELETE FROM edge WHERE src = ? AND dst = ? AND kind = ?', e.src, e.dst, e.kind)
  for (const edge of edits.add ?? []) {
    const endpoint = (id: string) => {
      const resolved = resolveConceptId(db, id)
      const status =
        resolved && one<{ status: ConceptStatus }>(db, 'SELECT status FROM concept WHERE id = ?', resolved)?.status
      if (!resolved || status !== 'active')
        throw new BrainError('invalid_graph', `edge endpoint ${id} is not an active concept`, { id })
      return resolved
    }
    let src = endpoint(edge.src)
    let dst = endpoint(edge.dst)
    if (src === dst) throw new BrainError('invalid_graph', `edge from ${src} to itself`, { src, dst })
    // Symmetric relations have one stored direction.
    if ((edge.kind === 'analogy' || edge.kind === 'contrast') && src > dst) [src, dst] = [dst, src]
    if (edge.kind === 'hard' && one<{ reject: number }>(db, wouldCycle, dst, src)?.reject) {
      const next = (id: string) =>
        all<{ dst: string }>(
          db,
          "SELECT dst FROM edge WHERE src = ? AND kind = 'hard' ORDER BY dst",
          id,
        ).map((r) => r.dst)
      throw new CycleError([src, ...findPath(dst, src, next)!])
    }
    run(
      db,
      `INSERT INTO edge(src, dst, kind, rationale) VALUES (?, ?, ?, ?)
       ON CONFLICT(src, dst, kind) DO UPDATE SET rationale = excluded.rationale`,
      src,
      dst,
      edge.kind,
      edge.rationale,
    )
  }
  const order = topologicalOrder(loadEdges(db))
  if (!order.ok) throw new CycleError(order.witness)
}

/** Publishes an approved edge change as one graph revision. */
export function changeEdges(
  db: DatabaseSync,
  edits: { remove?: EdgeRef[]; add?: Edge[] },
  by: { now: number; actor: string },
): number {
  return withWrite(db, () => {
    const before = loadEdges(db)
    editEdges(db, edits)
    const touched = [...(edits.remove ?? []), ...(edits.add ?? [])].flatMap((e) => [e.src, e.dst])
    return recordGraphChange(db, {
      atMs: by.now,
      actor: by.actor,
      operation: 'edges',
      delta: { concepts: [...new Set(touched)].sort(), before, after: loadEdges(db) },
    })
  })
}

export function loadGoal(db: DatabaseSync, goalId: string): Goal | null {
  const goal = one<{ id: string; title: string }>(db, 'SELECT id, title FROM goal WHERE id = ?', goalId)
  if (!goal) return null
  return {
    ...goal,
    targets: all<{ conceptId: string; ver: number; level: number }>(
      db,
      'SELECT concept_id AS conceptId, ver, level FROM target WHERE goal_id = ? ORDER BY concept_id',
      goalId,
    ).map((t) => ({ ...t })),
  }
}

// --- Ledger ----------------------------------------------------------------

export interface NewEvidence {
  eventId: string
  conceptId: string
  ver: number
  atMs: number
  submissionId?: string | null
  probeId?: string | null
  voids?: number | null
  policy?: string
  payload: EvidenceEventPayload
}

/** Appends one ledger row. Constraints and triggers in the schema reject anything inconsistent. */
export function appendEvidence(db: DatabaseSync, event: NewEvidence): number {
  const payload = EvidenceEventPayload.parse(event.payload)
  return insert(db, 'evidence_event', {
    event_id: event.eventId,
    concept_id: event.conceptId,
    ver: event.ver,
    at_ms: event.atMs,
    kind: payload.kind,
    submission_id: event.submissionId ?? null,
    probe_id: event.probeId ?? null,
    voids: event.voids ?? null,
    policy: event.policy ?? DEFAULT_POLICIES.current,
    payload: canonicalJson(payload),
  })
}

export function loadLedger(db: DatabaseSync): EvidenceEvent[] {
  return all<{
    seq: number
    event_id: string
    concept_id: string
    ver: number
    at_ms: number
    submission_id: string | null
    probe_id: string | null
    voids: number | null
    policy: string
    payload: string
  }>(db, 'SELECT * FROM evidence_event ORDER BY seq').map((r) =>
    EvidenceEvent.parse({
      seq: r.seq,
      eventId: r.event_id,
      conceptId: r.concept_id,
      ver: r.ver,
      atMs: r.at_ms,
      submissionId: r.submission_id,
      probeId: r.probe_id,
      voids: r.voids,
      policy: r.policy,
      payload: JSON.parse(r.payload),
    }),
  )
}

export interface ProjectionOptions {
  asOf: number
  policies?: PolicyRegistry
}

/** Replays the whole ledger. Nothing here reads the disposable state tables. */
export function projectBrain(db: DatabaseSync, { asOf, policies = DEFAULT_POLICIES }: ProjectionOptions): BrainProjection {
  return project(loadLedger(db), loadGraph(db), policies, asOf)
}

/** Replays and rewrites the state tables. */
export function refreshState(db: DatabaseSync, options: ProjectionOptions): BrainProjection {
  return withWrite<BrainProjection>(db, () => {
    const projection = projectBrain(db, options)
    saveState(db, projection)
    return projection
  })
}

/** Rewrites the state tables, which are only an index for queries and can be rebuilt at any time. */
export function saveState(db: DatabaseSync, projection: BrainProjection): void {
  withWrite<void>(db, () => {
    db.exec('DELETE FROM skill_state; DELETE FROM recall_state; DELETE FROM claim_state;')
    for (const p of Object.values(projection.concepts)) {
      if (p.throughSeq === 0) continue
      const key = { concept_id: p.conceptId, ver: p.ver }
      const { recallState, claims, hints: _, ready: __, recallReady: ___, ...detail } = p
      insert(db, 'skill_state', {
        ...key,
        through_seq: p.throughSeq,
        level: p.level,
        peak: p.peak,
        detail_json: canonicalJson(detail),
      })
      if (recallState)
        insert(db, 'recall_state', {
          ...key,
          profile: recallState.profile,
          s: recallState.stability,
          d: recallState.difficulty,
          last_ms: recallState.lastReviewAt,
          due_ms: recallState.dueAt,
          lapses: recallState.lapses,
          last_seq: recallState.history.at(-1)!.seq,
        })
      for (const claim of claims)
        insert(db, 'claim_state', {
          ...key,
          code: claim.code,
          status: claim.status,
          critical: claim.critical ? 1 : 0,
          last_seq: claim.transitions.at(-1)!.seq,
          detail_json: canonicalJson(claim),
        })
    }
  })
}

/**
 * Corrects the record by appending a `void`, then replays every affected decision. The original row stays.
 * A later level, clock or peak that depended on it can fall.
 */
export function voidEvidence(
  db: DatabaseSync,
  correction: {
    eventId: string
    voidsEventId: string
    reason: 'grade_disputed' | 'outside_help' | 'technical_failure' | 'recorded_in_error'
    actor: string
    note?: string
    now: number
  },
): BrainProjection {
  return withWrite<BrainProjection>(db, () => {
    const target = one<{ seq: number; concept_id: string; ver: number; policy: string }>(
      db,
      'SELECT seq, concept_id, ver, policy FROM evidence_event WHERE event_id = ?',
      correction.voidsEventId,
    )
    if (!target) throw new BrainError('not_found', `no event ${correction.voidsEventId}`)
    appendEvidence(db, {
      eventId: correction.eventId,
      conceptId: target.concept_id,
      ver: target.ver,
      atMs: correction.now,
      voids: target.seq,
      policy: target.policy,
      payload: {
        kind: 'void',
        v: 1,
        reason: correction.reason,
        actor: correction.actor,
        note: correction.note ?? null,
      },
    })
    return refreshState(db, { asOf: correction.now })
  })
}

// --- Skill map -------------------------------------------------------------

export function loadSkillMap(
  db: DatabaseSync,
  options: ProjectionOptions & { goalId?: string | null; projection?: BrainProjection },
): SkillMapSnapshot {
  const graph = loadGraph(db)
  const projection = options.projection ?? project(loadLedger(db), graph, options.policies ?? DEFAULT_POLICIES, options.asOf)
  const goal = options.goalId ? loadGoal(db, options.goalId) : null
  if (options.goalId && !goal) throw new BrainError('not_found', `no goal ${options.goalId}`)
  const encountered = new Map(
    all<{ id: string; at: number }>(
      db,
      'SELECT concept_id AS id, max(received_ms) AS at FROM signal WHERE concept_id IS NOT NULL AND expires_ms > ? GROUP BY concept_id ORDER BY at',
      options.asOf,
    ).map((r) => [resolveConceptId(db, r.id), r.at]),
  )
  const nodes = activeConcepts(graph).map((c) => {
    const contract = graph.contracts[conceptKey(c.id, c.ver)]!
    return {
      concept: { ...c, title: contract.title, definition: contract.definition },
      projection: currentProjection(projection, graph, c.id)!,
      encounteredAt: encountered.get(c.id) ?? null,
    }
  })
  const targets = goal && new Set(goal.targets.map((t) => t.conceptId))
  const scored = targets ? nodes.filter((n) => targets.has(n.concept.id)) : nodes
  const total = scored.reduce((sum, n) => sum + n.projection.level, 0)
  return {
    graphRevision: graph.revision,
    asOf: options.asOf,
    throughSeq: projection.throughSeq,
    topics: all<SkillMapSnapshot['topics'][number]>(db, 'SELECT id, parent, title FROM topic ORDER BY id').map((t) => ({ ...t })),
    memberships: all<SkillMapSnapshot['memberships'][number]>(
      db,
      'SELECT topic_id AS topicId, concept_id AS conceptId FROM membership ORDER BY topic_id, concept_id',
    ).map((m) => ({ ...m })),
    nodes,
    edges: graph.edges,
    goal,
    scaleProgress: scored.length === 0 ? 0 : Math.round((100 * total) / (5 * scored.length)),
    unsampledCount: scored.filter((n) => !n.projection.assessed).length,
  }
}
