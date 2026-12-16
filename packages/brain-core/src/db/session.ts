import type { DatabaseSync } from 'node:sqlite'
import {
  ProbeSpec,
  STAGE_LIMITS,
  StageAction,
  TurnCommittedEvent,
  type BrainDiff,
  type EvidenceEvent,
  type SocratesMood,
  type SubmissionInput,
  type TurnBlock,
  type TurnResponse,
} from '@agora/contracts'
import { diffProjections } from '../diff.ts'
import { BrainError } from '../errors.ts'
import { canonicalJson, digestOf } from '../json.ts'
import { DEFAULT_POLICIES, type PolicyRegistry } from '../policy.ts'
import { digestResponse, toPublicProbe } from '../probe.ts'
import { project, type BrainProjection } from '../projector.ts'
import {
  all,
  appendEvidence,
  insert,
  loadGraph,
  loadLedger,
  one,
  run,
  saveState,
  withWrite,
  type NewEvidence,
} from './store.ts'

export interface Session {
  id: string
  goalId: string
  rev: number
  state: unknown
}

export function createSession(db: DatabaseSync, s: { id: string; goalId: string; state?: unknown }): Session {
  return withWrite<Session>(db, () => {
    insert(db, 'session', { id: s.id, goal_id: s.goalId, rev: 0, state_json: canonicalJson(s.state ?? {}) })
    return loadSession(db, s.id)
  })
}

export function loadSession(db: DatabaseSync, id: string): Session {
  const row = one<{ id: string; goal_id: string; rev: number; state_json: string }>(
    db,
    'SELECT * FROM session WHERE id = ?',
    id,
  )
  if (!row) throw new BrainError('not_found', `no session ${id}`)
  return { id: row.id, goalId: row.goal_id, rev: row.rev, state: JSON.parse(row.state_json) }
}

interface ProbeRow {
  spec_json: string
  closed_ms: number | null
}

const parseProbe = (row: ProbeRow) => ProbeSpec.parse(JSON.parse(row.spec_json))

export function loadOpenProbe(db: DatabaseSync, sessionId: string): ProbeSpec | null {
  const row = one<ProbeRow>(
    db,
    'SELECT spec_json, closed_ms FROM probe WHERE session_id = ? AND closed_ms IS NULL',
    sessionId,
  )
  return row ? parseProbe(row) : null
}

export function insertProbe(db: DatabaseSync, spec: ProbeSpec): void {
  if (spec.stage)
    run(
      db,
      `INSERT INTO artifact(hash, kind, manifest, status) VALUES (?, ?, ?, 'ready') ON CONFLICT(hash) DO NOTHING`,
      spec.stage.hash,
      spec.stage.kind,
      canonicalJson(spec.stage),
    )
  insert(db, 'probe', {
    id: spec.probeId,
    session_id: spec.sessionId,
    concept_id: spec.conceptId,
    ver: spec.ver,
    graph_rev: spec.graphRev,
    family: spec.family,
    episode: spec.episode,
    issued_ms: spec.issuedAt,
    spec_json: canonicalJson(spec),
  })
}

// --- Accept ----------------------------------------------------------------

export interface AcceptedSubmission {
  submissionId: string
  probe: ProbeSpec
  receivedAt: number
  inputDigest: string
  /** True when this request was already accepted. The original receipt is returned. */
  repeated: boolean
  status: 'pending' | 'done' | 'cancelled'
}

interface SubmissionRow {
  id: string
  probe_id: string
  received_ms: number
  input_hash: string
  status: AcceptedSubmission['status']
}

/**
 * Freezes one answer to the open probe. The request id doubles as the submission id, so a retry returns the
 * first receipt even after the probe has closed.
 */
export function acceptSubmission(
  db: DatabaseSync,
  input: SubmissionInput,
  options: { now: number; digestKey: string; privateRef?: string | null },
): AcceptedSubmission {
  return withWrite<AcceptedSubmission>(db, () => {
    const inputDigest = digestResponse(input.response, options.digestKey)
    const prior = one<SubmissionRow>(db, 'SELECT * FROM submission WHERE id = ?', input.requestId)
    const row = one<ProbeRow & { session_id: string }>(
      db,
      'SELECT session_id, spec_json, closed_ms FROM probe WHERE id = ?',
      input.probeId,
    )
    if (!row || row.session_id !== input.sessionId) throw new BrainError('not_found', `no probe ${input.probeId}`)
    const probe = parseProbe(row)
    if (prior) {
      if (prior.input_hash !== inputDigest || prior.probe_id !== input.probeId)
        throw new BrainError('conflict', 'this request id was used for a different answer')
      return {
        submissionId: prior.id,
        probe,
        receivedAt: prior.received_ms,
        inputDigest,
        repeated: true,
        status: prior.status,
      }
    }
    if (loadSession(db, input.sessionId).rev !== input.baseSessionRev)
      throw new BrainError('stale_revision', 'the session has moved on')
    if (row.closed_ms !== null) throw new BrainError('probe_closed', 'this question is closed')
    if (one(db, 'SELECT 1 FROM submission WHERE probe_id = ?', input.probeId))
      throw new BrainError('probe_closed', 'this question already has an answer')

    const { response } = input
    if (response.kind !== 'dont_know') {
      const expected = { constructed: 'text', options: 'choice', stage: 'stage' }[probe.responseKind]
      if (response.kind !== expected) throw new BrainError('invalid_submission', `expected a ${expected} response`)
      if (response.kind === 'stage' && probe.stage && response.answer.kind !== probe.stage.kind)
        throw new BrainError('invalid_submission', 'the answer is for a different stage')
      if (response.kind === 'stage' && response.prefix) {
        const { mount, through, digest } = response.prefix
        if (stagePrefix(db, input.probeId, mount, through).digest !== digest)
          throw new BrainError('invalid_submission', 'stage actions are out of sync')
      }
    }
    insert(db, 'submission', {
      id: input.requestId,
      probe_id: input.probeId,
      received_ms: options.now,
      input_hash: inputDigest,
      private_ref: options.privateRef ?? null,
      base_json: canonicalJson({ sessionRev: input.baseSessionRev, signals: input.signals }),
      status: 'pending',
    })
    return {
      submissionId: input.requestId,
      probe,
      receivedAt: options.now,
      inputDigest,
      repeated: false,
      status: 'pending',
    }
  })
}

/** Accepted answers with no committed turn, for a restart to resume. */
export function pendingSubmissions(db: DatabaseSync): { submissionId: string; probeId: string; receivedAt: number }[] {
  return all<{ id: string; probe_id: string; received_ms: number }>(
    db,
    "SELECT id, probe_id, received_ms FROM submission WHERE status = 'pending' ORDER BY received_ms, id",
  ).map((r) => ({ submissionId: r.id, probeId: r.probe_id, receivedAt: r.received_ms }))
}

/** Gives up on grading. The probe closes ungraded. Any retry needs a new probe in the same episode. */
export function cancelSubmission(db: DatabaseSync, submissionId: string, now: number): void {
  withWrite<void>(db, () => {
    const row = one<SubmissionRow>(db, 'SELECT * FROM submission WHERE id = ?', submissionId)
    if (row?.status !== 'pending') throw new BrainError('conflict', `submission ${submissionId} is not pending`)
    run(db, "UPDATE submission SET status = 'cancelled' WHERE id = ?", submissionId)
    run(db, 'UPDATE probe SET closed_ms = ? WHERE id = ? AND closed_ms IS NULL', now, row.probe_id)
  })
}

// --- Commit ----------------------------------------------------------------

export interface TurnContext {
  before: BrainProjection
  after: BrainProjection
  diff: BrainDiff
}

export interface TurnCommit {
  requestId: string
  sessionId: string
  baseSessionRev: number
  /** The pending answer this turn settles, or null for a command or the opening turn. */
  submissionId: string | null
  /** Appended in order. At most one check, and it must belong to the submission. */
  evidence: NewEvidence[]
  sessionState: unknown
  now: number
  policies?: PolicyRegistry
  /**
   * Chooses the next question and words, given the committed result. Must be synchronous. A command such as
   * "show progress" can `keep` the open question and ask it again.
   */
  respond: (context: TurnContext) => {
    blocks: TurnBlock[]
    nextProbe: ProbeSpec | 'keep' | null
    mood: SocratesMood
  }
}

/**
 * The one transaction that changes what the learner sees: evidence, projections, the closed probe, at most one
 * new probe, the session revision and the outbox response commit together or not at all.
 */
export function commitTurn(db: DatabaseSync, turn: TurnCommit): TurnCommittedEvent {
  return withWrite<TurnCommittedEvent>(db, () => {
    const done = one<OutboxRow>(db, 'SELECT * FROM outbox WHERE request_id = ?', turn.requestId)
    if (done) return parseOutbox(done)

    const session = loadSession(db, turn.sessionId)
    if (session.rev !== turn.baseSessionRev) throw new BrainError('stale_revision', 'the session has moved on')

    const checks = turn.evidence.filter((e) => e.payload.kind === 'check')
    if (turn.submissionId === null ? checks.length > 0 : checks.length !== 1)
      throw new BrainError('invalid_event', 'a submission settles with exactly one check')
    if (turn.submissionId !== null) settleSubmission(db, turn, turn.submissionId, checks[0]!)

    const policies = turn.policies ?? DEFAULT_POLICIES
    const graph = loadGraph(db)
    const ledger = loadLedger(db)
    const before = project(ledger, graph, policies, turn.now)
    const firstSeq = (ledger.at(-1)?.seq ?? 0) + 1
    const added: EvidenceEvent[] = turn.evidence.map((e, i) => ({
      seq: firstSeq + i,
      eventId: e.eventId,
      conceptId: e.conceptId,
      ver: e.ver,
      atMs: e.atMs,
      submissionId: e.submissionId ?? null,
      probeId: e.probeId ?? null,
      voids: e.voids ?? null,
      policy: e.policy ?? policies.current,
      payload: e.payload,
    }))
    const after = project([...ledger, ...added], graph, policies, turn.now)
    for (const event of added) {
      const decision = after.decisions[event.eventId]
      const payload =
        event.payload.kind === 'check' && decision
          ? {
              ...event.payload,
              audit: {
                outcome: decision.outcome,
                cold: decision.cold,
                rating: decision.rating,
                reasons: decision.reasons,
              },
            }
          : event.payload
      const seq = appendEvidence(db, { ...event, payload })
      if (seq !== event.seq) throw new BrainError('conflict', 'the ledger advanced during this turn')
    }
    saveState(db, after)

    const diff = diffProjections(before, after)
    const { blocks, nextProbe, mood } = turn.respond({ before, after, diff })
    const current = loadOpenProbe(db, turn.sessionId)
    let open: ProbeSpec | null
    if (nextProbe === 'keep') {
      if (!current || turn.submissionId !== null) throw new BrainError('invalid_event', 'no open question to keep')
      open = current
    } else {
      if (current) run(db, 'UPDATE probe SET closed_ms = ? WHERE id = ?', turn.now, current.probeId)
      if (nextProbe && nextProbe.sessionId !== turn.sessionId)
        throw new BrainError('invalid_event', 'probe is for another session')
      if (nextProbe) insertProbe(db, nextProbe)
      open = nextProbe
    }
    const sessionRev = session.rev + 1
    run(
      db,
      'UPDATE session SET rev = ?, state_json = ? WHERE id = ?',
      sessionRev,
      canonicalJson(turn.sessionState),
      turn.sessionId,
    )
    const response: TurnResponse = {
      type: 'TurnCommitted',
      sessionId: turn.sessionId,
      sessionRev,
      requestId: turn.requestId,
      committedAt: turn.now,
      blocks,
      brainDiff: diff,
      openProbeId: open?.probeId ?? null,
      openProbe: open && toPublicProbe(open),
      mood,
    }
    const cursor = insert(db, 'outbox', {
      session_id: turn.sessionId,
      session_rev: sessionRev,
      request_id: turn.requestId,
      response_json: canonicalJson(response),
    })
    return TurnCommittedEvent.parse({ ...response, cursor })
  })
}

function settleSubmission(db: DatabaseSync, turn: TurnCommit, submissionId: string, check: NewEvidence): void {
  const row = one<SubmissionRow>(db, 'SELECT * FROM submission WHERE id = ?', submissionId)
  if (row?.status !== 'pending') throw new BrainError('conflict', `submission ${submissionId} is not pending`)
  const probeRow = one<ProbeRow>(db, 'SELECT spec_json, closed_ms FROM probe WHERE id = ?', row.probe_id)!
  const probe = parseProbe(probeRow)
  const p = check.payload
  const matches =
    p.kind === 'check' &&
    check.submissionId === submissionId &&
    check.probeId === probe.probeId &&
    check.atMs === row.received_ms &&
    check.conceptId === probe.conceptId &&
    check.ver === probe.ver &&
    p.inputDigest === row.input_hash &&
    // Everything frozen at issue must survive into the ledger unchanged.
    (
      [
        'family', 'episode', 'instance', 'phase', 'placement', 'courseOnly', 'band', 'stretch', 'review',
        'targetLevel', 'responseKind', 'retrieval', 'recallObjective', 'claimTests', 'reveals', 'hardNeighbors',
        'validator',
      ] as const
    ).every((k) => canonicalJson(p[k]) === canonicalJson(probe[k])) &&
    canonicalJson(p.criteria.map(({ finding: _, evidence: __, ...spec }) => spec)) === canonicalJson(probe.criteria)
  if (!matches) throw new BrainError('invalid_event', 'the check does not match the issued probe')
  run(db, "UPDATE submission SET status = 'done' WHERE id = ?", submissionId)
  if (probe.sessionId !== turn.sessionId) throw new BrainError('invalid_event', 'probe is for another session')
}

interface OutboxRow {
  cursor: number
  response_json: string
}

const parseOutbox = (row: OutboxRow) =>
  TurnCommittedEvent.parse({ ...(JSON.parse(row.response_json) as object), cursor: row.cursor })

/** Committed turns after a cursor, for SSE resume through `Last-Event-ID`. */
export function readOutbox(db: DatabaseSync, after: number, options: { sessionId?: string; limit?: number } = {}) {
  return all<OutboxRow>(
    db,
    'SELECT cursor, response_json FROM outbox WHERE cursor > ? AND (? IS NULL OR session_id = ?) ORDER BY cursor LIMIT ?',
    after,
    options.sessionId ?? null,
    options.sessionId ?? null,
    options.limit ?? 200,
  ).map(parseOutbox)
}

// --- Stage actions ---------------------------------------------------------

export function stagePrefix(db: DatabaseSync, probeId: string, mount: string, through: number) {
  const actions = all<{ action_json: string }>(
    db,
    'SELECT action_json FROM stage_action WHERE probe_id = ? AND mount = ? AND n <= ? ORDER BY n',
    probeId,
    mount,
    through,
  ).map((r) => StageAction.parse(JSON.parse(r.action_json)))
  if (actions.length !== through) throw new BrainError('invalid_submission', 'stage action prefix has a gap')
  return { actions, digest: stagePrefixDigest(actions) }
}

export function stagePrefixDigest(actions: readonly StageAction[]): string {
  return digestOf(actions)
}

/**
 * Stores one semantic action. Returns the last stored sequence, which the host acknowledges. An identical
 * repeat is ignored. A gap, a conflicting repeat or a burst is refused without touching the attempt.
 */
export function recordStageAction(
  db: DatabaseSync,
  a: { probeId: string; mount: string; n: number; action: unknown; now: number },
): { acknowledged: number; repeated: boolean } {
  return withWrite<{ acknowledged: number; repeated: boolean }>(db, () => {
    const parsed = StageAction.safeParse(a.action)
    if (!parsed.success) throw new BrainError('invalid_submission', 'unknown stage action', parsed.error.issues)
    const json = canonicalJson(parsed.data)
    if (Buffer.byteLength(json) > STAGE_LIMITS.actionBytes)
      throw new BrainError('invalid_submission', 'stage action is too large')
    const row = one<ProbeRow>(db, 'SELECT spec_json, closed_ms FROM probe WHERE id = ?', a.probeId)
    const probe = row && parseProbe(row)
    if (!probe?.stage || probe.stage.kind !== parsed.data.kind)
      throw new BrainError('invalid_submission', 'this question has no such stage')
    const { spec } = probe.stage
    if (parsed.data.kind === 'declarative' && spec.kind === 'declarative' && !spec.allowedOps.includes(parsed.data.action.op))
      throw new BrainError('invalid_submission', 'this scene cannot emit that action')
    if (row!.closed_ms !== null || one(db, 'SELECT 1 FROM submission WHERE probe_id = ?', a.probeId))
      throw new BrainError('probe_closed', 'this question is locked')

    const last = one<{ n: number }>(
      db,
      'SELECT coalesce(max(n), 0) AS n FROM stage_action WHERE probe_id = ? AND mount = ?',
      a.probeId,
      a.mount,
    )!.n
    if (a.n <= last) {
      const stored = one<{ action_json: string }>(
        db,
        'SELECT action_json FROM stage_action WHERE probe_id = ? AND mount = ? AND n = ?',
        a.probeId,
        a.mount,
        a.n,
      )
      if (stored?.action_json !== json) throw new BrainError('conflict', `action ${a.n} was already recorded`)
      return { acknowledged: last, repeated: true }
    }
    if (a.n !== last + 1) throw new BrainError('conflict', `expected action ${last + 1}`)
    // Counted per question, so remounting does not reset the allowance.
    const total = one<{ n: number }>(db, 'SELECT count(*) AS n FROM stage_action WHERE probe_id = ?', a.probeId)!.n
    if (total >= STAGE_LIMITS.actionsPerAttempt)
      throw new BrainError('conflict', 'too many actions for one attempt')
    const recent = one<{ n: number }>(
      db,
      'SELECT count(*) AS n FROM stage_action WHERE probe_id = ? AND at_ms > ?',
      a.probeId,
      a.now - 1000,
    )!.n
    if (recent >= STAGE_LIMITS.actionsPerSecond) throw new BrainError('conflict', 'too many actions per second')
    insert(db, 'stage_action', {
      probe_id: a.probeId,
      artifact_hash: probe.stage.hash,
      mount: a.mount,
      n: a.n,
      at_ms: a.now,
      action_json: json,
    })
    return { acknowledged: a.n, repeated: false }
  })
}
