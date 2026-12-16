import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  acceptSubmission,
  BrainError,
  buildCheck,
  canonicalJson,
  cancelSubmission,
  commitTurn,
  createSession,
  crystallizeDynamicInquiry,
  deriveOutcome,
  loadGoal,
  loadGraph,
  loadLedger,
  loadOpenProbe,
  loadSession,
  loadSkillMap,
  pendingSubmissions,
  previewWrite,
  projectBrain,
  readOutbox,
  recordStageAction,
  resolveConceptId,
  stagePrefix,
  toPublicProbe,
  withWrite,
  type NewEvidence,
  type Session,
  type TurnContext,
} from '@agora/brain-core'
import {
  ProbeSpec,
  type AssessmentProposal,
  type CrystallizedTopicProposal,
  type CuePayload,
  type GradeReceipt,
  type Outcome,
  type SocratesMood,
  type StageAnswer,
  type SubmissionResponse,
  type TurnBlock,
  type TurnCommittedEvent,
} from '@agora/contracts'
import { BLOCKCHAIN_GOAL_ID, gradeScenario, isStageFamily } from '@agora/domain-blockchain'
import { runProvider, type ProviderOutcome, type ProviderRegistry } from '@agora/provider-runtime'
import {
  InquiryRequest,
  SubmissionRequest,
  type Ambiguity,
  type Command,
  type InquiryRequestInput,
  type InquiryResult,
  type SessionDetail,
  type SessionSummary,
  type StatusUpdate,
  type SubmissionResult,
} from './api.ts'
import { ANSWER_TOKEN_LIMIT, ASSESS_POLICY, compileAssessBrief, compileCourseBrief, COURSE_POLICY, estimateTokens, readAssessment } from './brief.ts'
import { asksForBlockchain, openingText, toProposal } from './course.ts'
import { TutorError } from './errors.ts'
import {
  followUpQuestion,
  judgeMove,
  needsPlacement,
  nextQuestion,
  nextUsefulAt,
  requiredLevels,
  retestQuestion,
  settle,
  shiftedQuestion,
  type Move,
} from './planner.ts'
import { SerialQueue } from './queue.ts'
import { contractFor, type World } from './questions.ts'
import { saveState } from './saved-state.ts'
import { newSessionState, SessionState } from './state.ts'
import { waitText } from './text.ts'
import {
  CLARIFY_LEAD,
  explanation,
  feedback,
  levelChanges,
  mapBlock,
  narrowingLead,
  progress,
  progressReport,
  question,
  revealText,
} from './words.ts'

export interface TutorEngineOptions {
  db: DatabaseSync
  providers: ProviderRegistry
  /** Secret of this installation. Signs saved states and keys the digests of answers. */
  digestKey: string
  now?: () => number
  newId?: (prefix: string) => string
  newSeed?: () => string
  /** How long a grader may take before the question is offered again ungraded. */
  assessTimeoutMs?: number
  courseTimeoutMs?: number
}

export type EngineEvent =
  | { type: 'turn'; turn: TurnCommittedEvent }
  | ({ type: 'status' } & StatusUpdate)

/** Whole messages that mean a command. Anything longer is an answer. */
const SPOKEN: Record<string, Command> = {
  'show progress': 'show_progress',
  harder: 'harder',
  easier: 'easier',
  'just tell me': 'just_tell_me',
  'save state': 'save_state',
  "i don't know": 'i_dont_recall',
  "i don't recall": 'i_dont_recall',
  "i don't remember": 'i_dont_recall',
  "don't know": 'i_dont_recall',
  'no idea': 'i_dont_recall',
}

const COMMAND_TEXT: Record<Command, string> = {
  show_progress: 'Show progress',
  harder: 'Harder',
  easier: 'Easier',
  just_tell_me: 'Just tell me',
  save_state: 'Save state',
  focus_concept: 'Focus on this concept',
  i_dont_recall: "I don't recall",
}

type Assessed =
  | { ok: true; receipt: GradeReceipt | null; proposal: AssessmentProposal | null }
  | { ok: false; reason: string }

interface TurnPlan {
  session: Session
  state: SessionState
  requestId: string
  submissionId?: string
  evidence?: NewEvidence[]
  respond: (w: World, c: TurnContext) => { blocks: TurnBlock[]; next: ProbeSpec | 'keep' | null; mood: SocratesMood }
}

/**
 * Runs the conversation: accept an answer, have it assessed, decide one next step, commit. Requests for this
 * learner run one at a time. No model is ever called while the database is locked, and only committed turns are
 * announced.
 */
export class TutorEngine {
  readonly #db: DatabaseSync
  readonly #providers: ProviderRegistry
  readonly #key: string
  readonly #clock: () => number
  readonly #newId: (prefix: string) => string
  readonly #newSeed: () => string
  readonly #assessTimeoutMs: number
  readonly #courseTimeoutMs: number
  readonly #queue = new SerialQueue()
  readonly #listeners = new Set<(event: EngineEvent) => void>()
  readonly #inquiries = new Map<string, { digest: string; result: Promise<InquiryResult> }>()
  /** Outlines waiting for a disambiguation, so the answer applies to the concepts the learner was shown. */
  readonly #outlines = new Map<string, unknown>()
  #latest: number

  constructor(o: TutorEngineOptions) {
    this.#db = o.db
    this.#providers = o.providers
    this.#key = o.digestKey
    this.#clock = o.now ?? Date.now
    this.#newId = o.newId ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.#newSeed = o.newSeed ?? (() => randomBytes(16).toString('hex'))
    this.#assessTimeoutMs = o.assessTimeoutMs ?? 12_000
    this.#courseTimeoutMs = o.courseTimeoutMs ?? 120_000
    this.#latest = (o.db.prepare('SELECT coalesce(max(at_ms), 0) AS at FROM evidence_event').get() as { at: number }).at
  }

  /** Never runs backwards, so a corrected system clock cannot hide recorded evidence. */
  now(): number {
    this.#latest = Math.max(this.#latest, Math.floor(this.#clock()))
    return this.#latest
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #emit(event: EngineEvent): void {
    for (const listener of this.#listeners) listener(event)
  }

  /** Runs a write from outside the conversation in the same queue. */
  exclusive<T>(job: (now: number) => T): Promise<T> {
    return this.#queue.run(() => job(this.now()))
  }

  idle(): Promise<void> {
    return this.#queue.idle()
  }

  /**
   * Call once after opening the database. An answer that was being graded when the process stopped is dropped
   * without counting, and its question is asked again.
   */
  recover(): Promise<number> {
    return this.#queue.run(() => {
      const pending = pendingSubmissions(this.#db)
      for (const { submissionId, probeId } of pending)
        this.#announce(
          this.#reissue(submissionId, this.#probe(probeId), `recover:${this.#newId('turn')}`, 'Agorá stopped before it could check your last answer.'),
        )
      return pending.length
    })
  }

  // --- Reading -------------------------------------------------------------

  sessions(): SessionSummary[] {
    const rows = this.#db.prepare('SELECT id FROM session').all() as { id: string }[]
    return rows
      .map(({ id }) => {
        const session = loadSession(this.#db, id)
        const state = SessionState.parse(session.state)
        return {
          id,
          goalId: session.goalId,
          goalTitle: loadGoal(this.#db, session.goalId)?.title ?? session.goalId,
          phase: state.phase,
          openProbeId: loadOpenProbe(this.#db, id)?.probeId ?? null,
          turnCount: state.turnCount,
          updatedAt: state.updatedAt,
        }
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
  }

  session(id: string): SessionDetail {
    const session = loadSession(this.#db, id)
    const state = SessionState.parse(session.state)
    const probe = loadOpenProbe(this.#db, id)
    return {
      id,
      goalId: session.goalId,
      goalTitle: loadGoal(this.#db, session.goalId)?.title ?? session.goalId,
      sessionRev: session.rev,
      phase: state.phase,
      mood: state.mood,
      turns: this.turns(id, 0),
      openProbe: probe && toPublicProbe(probe),
      skillMap: this.#map(session.goalId),
      focusConceptId: state.pinned ?? state.focus,
      learnerMessages: Object.fromEntries(
        Object.entries(state.messages).map(([requestId, { digest: _, ...message }]) => [requestId, message]),
      ),
    }
  }

  /** Every committed turn after a cursor. */
  turns(sessionId: string, after: number): TurnCommittedEvent[] {
    const all: TurnCommittedEvent[] = []
    for (;;) {
      const page = readOutbox(this.#db, all.at(-1)?.cursor ?? after, { sessionId, limit: 500 })
      all.push(...page)
      if (page.length < 500) return all
    }
  }

  #map(goalId: string) {
    return loadSkillMap(this.#db, { asOf: this.now(), goalId })
  }

  #probe(id: string): ProbeSpec {
    const row = this.#db.prepare('SELECT spec_json FROM probe WHERE id = ?').get(id) as { spec_json: string } | undefined
    if (!row) throw new BrainError('not_found', `no question ${id}`)
    return ProbeSpec.parse(JSON.parse(row.spec_json))
  }

  /** Records one action on an open Stage. The daemon numbers it, so two tabs cannot claim the same place. */
  recordAction(sessionId: string, a: { probeId: string; mount: string; action: unknown }): { n: number; atMs: number } {
    const atMs = this.now()
    return withWrite<{ n: number; atMs: number }>(this.#db, () => {
      loadSession(this.#db, sessionId)
      if (loadOpenProbe(this.#db, sessionId)?.probeId !== a.probeId)
        throw new BrainError('probe_closed', 'that question is closed')
      const { last } = this.#db
        .prepare('SELECT coalesce(max(n), 0) AS last FROM stage_action WHERE probe_id = ? AND mount = ?')
        .get(a.probeId, a.mount) as { last: number }
      const { acknowledged } = recordStageAction(this.#db, { ...a, n: last + 1, now: atMs })
      return { n: acknowledged, atMs }
    })
  }

  // --- Starting ------------------------------------------------------------

  /** Opens an existing goal, or turns a request into a new one. The first question comes with the reply. */
  async startInquiry(input: InquiryRequestInput): Promise<InquiryResult> {
    const request = InquiryRequest.parse(input)
    const digest = digestRequest(request)
    const running = this.#inquiries.get(request.requestId)
    if (running) {
      if (running.digest !== digest) throw reused()
      return running.result
    }
    const result = this.#startInquiry(request, digest)
    this.#inquiries.set(request.requestId, { digest, result })
    try {
      return await result
    } finally {
      this.#inquiries.delete(request.requestId)
    }
  }

  async #startInquiry(request: InquiryRequest, digest: string): Promise<InquiryResult> {
    const prior = this.#priorTurn(request.requestId, digest)
    if (prior) return { kind: 'started', session: this.session(prior.sessionId) }
    const goalId = this.#knownGoal(request)
    if (goalId !== null) 
      return this.#queue.run(() =>
        this.#started(withWrite<TurnCommittedEvent>(this.#db, () => this.#openGoal(goalId, request, digest))),
      )

    const proposal = toProposal(await this.#outline(request), request)
    return this.#queue.run(() => {
      const ambiguities = this.#ambiguities(proposal)
      if (ambiguities.length > 0) return { kind: 'disambiguation', ambiguities }
      const now = this.now()
      // The goal, its session and the first question appear together or not at all.
      const turn = withWrite<TurnCommittedEvent>(this.#db, () => {
        const { goal } = crystallizeDynamicInquiry(this.#db, proposal, { now, actor: 'socrates' })
        this.#checkBudget(goal.id)
        return this.#openGoal(goal.id, request, digest)
      })
      this.#outlines.delete(outlineKey(request))
      return this.#started(turn)
    })
  }

  #started(turn: TurnCommittedEvent): InquiryResult {
    this.#announce(turn)
    return { kind: 'started', session: this.session(turn.sessionId) }
  }

  #knownGoal(request: InquiryRequest): string | null {
    if (request.goalId !== undefined) {
      const id = [request.goalId, `goal:${request.goalId}`].find((x) => loadGoal(this.#db, x))
      if (!id) throw new TutorError('not_found', `no goal ${request.goalId}`)
      return id
    }
    return asksForBlockchain(request.message) && loadGoal(this.#db, BLOCKCHAIN_GOAL_ID) ? BLOCKCHAIN_GOAL_ID : null
  }

  async #outline(request: InquiryRequest): Promise<unknown> {
    const key = outlineKey(request)
    const kept = this.#outlines.get(key)
    if (kept !== undefined) return kept
    const provider = this.#providers.active
    const outcome = await runProvider(provider, {
      requestId: request.requestId,
      attemptId: this.#newId('attempt'),
      policyHash: COURSE_POLICY.hash,
      instructions: COURSE_POLICY.instructions,
      schema: COURSE_POLICY.schema,
      data: compileCourseBrief(request.message, request.mode),
      deadline: Date.now() + this.#courseTimeoutMs,
    })
    if (!outcome.ok)
      throw new TutorError('provider_failed', `${provider.label} could not outline this course: ${outcome.message}`, { code: outcome.code })
    this.#outlines.set(key, outcome.value)
    if (this.#outlines.size > 20) this.#outlines.delete(this.#outlines.keys().next().value!)
    return outcome.value
  }

  /** Collects every label that could mean several existing concepts, so the learner answers once. */
  #ambiguities(proposal: CrystallizedTopicProposal): Ambiguity[] {
    const found: Ambiguity[] = []
    const trial = structuredClone(proposal)
    const { contracts, concepts } = loadGraph(this.#db)
    for (;;) {
      try {
        previewWrite(this.#db, () => void crystallizeDynamicInquiry(this.#db, trial, { now: this.now(), actor: 'socrates' }))
        return found
      } catch (error) {
        if (!(error instanceof BrainError) || error.code !== 'ambiguous_term') throw error
        const { key, candidates } = error.detail as { key: string; candidates: { conceptId: string; title: string }[] }
        const concept = trial.concepts.find((c) => c.key === key)!
        found.push({
          key,
          term: concept.title,
          candidates: candidates.map((c) => ({
            ...c,
            definition: contracts[`${c.conceptId}@${concepts[c.conceptId]!.ver}`]?.definition ?? '',
          })),
        })
        concept.resolution = 'new'
      }
    }
  }

  /** Refuses a course with a rubric too long to grade, before the learner ever meets it. */
  #checkBudget(goalId: string): void {
    const w = this.#world({ id: 'budget', goalId, rev: 0, state: null })
    for (const { conceptId } of w.goal.targets) {
      const contract = contractFor(w, conceptId)
      for (const family of contract.families) {
        if (family.validator.kind === 'deterministic') continue
        try {
          // A follow-up can double the question.
          const prompt = `${family.prompt}\n${contract.remediation}`
          const probe = { probeId: 'x'.repeat(48), conceptId, family: family.id, claimTests: [], criteria: family.criteria, prompt }
          compileAssessBrief(probe as unknown as ProbeSpec, contract, '')
        } catch {
          throw new TutorError('provider_failed', `"${contract.title}" has a task that is too long to grade`)
        }
      }
    }
  }

  /** Continues the latest session on this goal, finished or not, or starts one. Call it inside a transaction. */
  #openGoal(goalId: string, request: InquiryRequest, digest: string): TurnCommittedEvent {
    const open = this.sessions().find((s) => s.goalId === goalId)
    const now = this.now()
    const id = open?.id ?? this.#newId('session')
    if (!open) {
      const w = this.#world({ id, goalId, rev: 0, state: null })
      const batchId = needsPlacement(w) ? this.#newId('placement') : null
      createSession(this.#db, { id, goalId, state: newSessionState({ mode: request.mode, now, batchId }) })
    }
    const session = loadSession(this.#db, id)
    const state = SessionState.parse(session.state)
    state.messages[request.requestId] = { text: request.message, submittedAt: now, digest }
    const current = loadOpenProbe(this.#db, session.id)
    return this.#commit({
      session,
      state,
      requestId: request.requestId,
      respond: (w) => {
        if (current)
          return {
            blocks: [progress('You already have this course open. It continues where you stopped.'), ...this.#ask(w, current, 'ask.again')],
            next: 'keep',
            mood: state.mood,
          }
        const titles = w.goal.targets.map((t) => contractFor(w, t.conceptId).title)
        const lead = session.rev === 0 ? openingText(w.goal, titles, state.phase === 'placement') : 'Picking this course up again.'
        return this.#advance(w, state, [progress(lead)], session.rev === 0 ? 'contemplative' : 'probing')
      },
    })
  }

  // --- Answering -----------------------------------------------------------

  /** Settles one answer or command. Repeating a request returns the turn it already produced. */
  submit(sessionId: string, input: unknown): Promise<SubmissionResult> {
    const parsed = SubmissionRequest.safeParse(input)
    if (!parsed.success) return Promise.reject(new TutorError('invalid_request', 'the submission is malformed', parsed.error.issues))
    const request = parsed.data
    return this.#queue.run(async () => {
      const digest = digestRequest(request)
      const prior = this.#priorTurn(request.requestId, digest)
      if (prior && prior.sessionId !== sessionId) throw reused()
      const turn = prior ?? (await this.#settle(sessionId, request, digest))
      if (!prior) this.#announce(turn)
      const session = loadSession(this.#db, sessionId)
      const state = SessionState.parse(session.state)
      const skillMap = this.#map(session.goalId)
      return {
        receipt: {
          requestId: request.requestId,
          receivedAt: state.messages[request.requestId]?.submittedAt ?? turn.committedAt,
          status: 'done',
        },
        turn,
        skillMap,
        ...(commandOf(request) === 'save_state' ? { savedState: saveState(sessionId, state, skillMap, this.#key) } : {}),
      }
    })
  }

  #priorTurn(requestId: string, digest: string): TurnCommittedEvent | null {
    const row = this.#db.prepare('SELECT cursor, session_id FROM outbox WHERE request_id = ?').get(requestId) as
      | { cursor: number; session_id: string }
      | undefined
    if (!row) return null
    const state = SessionState.parse(loadSession(this.#db, row.session_id).state)
    if (state.messages[requestId]?.digest !== digest) throw reused()
    return readOutbox(this.#db, row.cursor - 1, { limit: 1 })[0]!
  }

  async #settle(sessionId: string, request: SubmissionRequest, digest: string): Promise<TurnCommittedEvent> {
    const session = loadSession(this.#db, sessionId)
    const state = SessionState.parse(session.state)
    const probe = loadOpenProbe(this.#db, sessionId)
    const { requestId } = request
    const command = commandOf(request)
    if (request.probeId && request.probeId !== probe?.probeId)
      throw new BrainError('probe_closed', 'that question is closed, so reload to see the current one')
    const now = this.now()
    state.messages[requestId] = {
      text: command ? (request.text?.trim() || COMMAND_TEXT[command]) : (request.text?.trim() ?? 'Submitted an answer on the Stage'),
      submittedAt: now,
      ...(command ? { command } : {}),
      digest,
    }
    if (command && command !== 'i_dont_recall') return this.#command(session, state, probe, request, command)
    if (!probe)
      return this.#commit({ session, state, requestId, respond: (w) => this.#advance(w, state, [], 'probing') })

    const response = this.#response(probe, request, command)
    // Grading before accepting means an answer of the wrong shape does not use up the question.
    const receipt =
      response.kind === 'stage' && isStageFamily(probe.family) ? gradeScenario(probe.family, probe.seed!, response.answer) : null
    this.#emit({ type: 'status', sessionId, requestId, phase: 'checking' })
    const signals = { selfCorrected: false, reportedDifficulty: false, effortless: false, usedOutsideHelp: request.usedHelp ?? false }
    const accepted = acceptSubmission(
      this.#db,
      { requestId, sessionId, probeId: probe.probeId, baseSessionRev: session.rev, response, signals },
      { now, digestKey: this.#key },
    )
    try {
      const { contracts } = loadGraph(this.#db)
      const contract = contracts[`${probe.conceptId}@${probe.ver}`]!
      let assessed: Assessed = { ok: true, receipt, proposal: null }
      if (response.kind === 'text') {
        this.#emit({ type: 'status', sessionId, requestId, phase: 'grading' })
        assessed = await this.#grade(probe, response.text, requestId)
      }
      if (!assessed.ok) return this.#reissue(accepted.submissionId, probe, requestId, assessed.reason, state)
      const payload = buildCheck({
        probe,
        contract,
        response,
        inputDigest: accepted.inputDigest,
        signals,
        receipt: assessed.receipt,
        proposal: assessed.proposal,
      })
      const outcome = deriveOutcome(payload)
      const move = judgeMove(state, probe, outcome)
      const unaided = !signals.usedOutsideHelp && !state.episode?.revealed
      const base = { conceptId: probe.conceptId, ver: probe.ver, probeId: probe.probeId }
      return this.#commit({
        session,
        state,
        requestId,
        submissionId: accepted.submissionId,
        evidence: [
          { ...base, eventId: this.#newId('check'), atMs: accepted.receivedAt, submissionId: accepted.submissionId, payload },
          ...(move === 'narrow' || move === 'reveal' ? [this.#cue(probe, move === 'reveal' ? 'revealed' : 'scaffold')] : []),
        ],
        respond: (w, c) => {
          const answer = response.kind === 'text' ? response.text : null
          settle(state, probe, outcome, move, unaided)
          return this.#afterAnswer(w, c, state, probe, { outcome, move, text: feedback(payload, contract, answer), lead: narrowingLead(payload, contract), unaided })
        },
      })
    } catch (error) {
      // Nothing was committed. Free the question so it can be answered again.
      if (pendingSubmissions(this.#db).some((p) => p.submissionId === accepted.submissionId))
        this.#announce(this.#reissue(accepted.submissionId, probe, `recover:${this.#newId('turn')}`, 'Something went wrong while checking.'))
      throw error
    }
  }

  #response(probe: ProbeSpec, request: SubmissionRequest, command: Command | null): SubmissionResponse {
    if (command === 'i_dont_recall') return { kind: 'dont_know' }
    if (probe.responseKind === 'stage') {
      if (!request.stageAnswer) throw new TutorError('invalid_request', 'answer this one on the Stage, or use a command')
      return { kind: 'stage', answer: request.stageAnswer as StageAnswer, prefix: this.#actionPrefix(probe.probeId) }
    }
    const text = request.text?.trim()
    if (!text || request.stageAnswer) throw new TutorError('invalid_request', 'answer this one in words')
    if (estimateTokens(text) > ANSWER_TOKEN_LIMIT)
      throw new TutorError('invalid_request', 'this answer is too long to grade whole, so send a shorter one')
    return { kind: 'text', text }
  }

  /** The recorded Stage actions behind this answer, from the mount used last. */
  #actionPrefix(probeId: string): { mount: string; through: number; digest: string } | null {
    const last = this.#db
      .prepare('SELECT mount, n FROM stage_action WHERE probe_id = ? ORDER BY at_ms DESC, n DESC LIMIT 1')
      .get(probeId) as { mount: string; n: number } | undefined
    return last ? { mount: last.mount, through: last.n, digest: stagePrefix(this.#db, probeId, last.mount, last.n).digest } : null
  }

  async #grade(probe: ProbeSpec, answer: string, requestId: string): Promise<Assessed> {
    const contract = loadGraph(this.#db).contracts[`${probe.conceptId}@${probe.ver}`]!
    const provider = this.#providers.active
    const outcome: ProviderOutcome = await runProvider(provider, {
      requestId,
      attemptId: this.#newId('attempt'),
      policyHash: ASSESS_POLICY.hash,
      instructions: ASSESS_POLICY.instructions,
      schema: ASSESS_POLICY.schema,
      data: compileAssessBrief(probe, contract, answer),
      deadline: Date.now() + this.#assessTimeoutMs,
    })
    if (!outcome.ok) return { ok: false, reason: `${provider.label} could not check this answer: ${outcome.message}.` }
    const reading = readAssessment(outcome.value, probe, contract, answer)
    return reading.ok
      ? { ok: true, receipt: null, proposal: reading.proposal }
      : { ok: false, reason: `${provider.label} returned a grade that does not match your answer, so it was thrown away.` }
  }

  #cue(probe: ProbeSpec, cue: CuePayload['cue']): NewEvidence {
    return {
      eventId: this.#newId('cue'),
      conceptId: probe.conceptId,
      ver: probe.ver,
      atMs: this.now(),
      payload: { kind: 'cue', v: 1, cue, episode: probe.episode, family: probe.family, alsoReveals: [], ref: probe.probeId },
    }
  }

  /** Drops an answer that was never graded and asks the same question again. It costs the learner nothing. */
  #reissue(submissionId: string, probe: ProbeSpec, requestId: string, reason: string, given?: SessionState): TurnCommittedEvent {
    const now = this.now()
    return withWrite<TurnCommittedEvent>(this.#db, () => {
      cancelSubmission(this.#db, submissionId, now)
      const session = loadSession(this.#db, probe.sessionId)
      const state = given ?? SessionState.parse(session.state)
      const again: ProbeSpec = { ...probe, probeId: this.#newId('probe'), issuedAt: now }
      return this.#commit(
        {
          session,
          state,
          requestId,
          respond: (w) => ({
            blocks: [
              progress(`${reason} It does not count against you. Here is the same question again.`, 'abstain'),
              ...this.#ask(w, again, 'ask.retry'),
            ],
            next: again,
            mood: 'contemplative',
          }),
        },
      )
    })
  }

  // --- Commands ------------------------------------------------------------

  #command(session: Session, state: SessionState, probe: ProbeSpec | null, request: SubmissionRequest, command: Command): TurnCommittedEvent {
    const { requestId } = request
    const turn = { session, state, requestId }
    /** Shows something and leaves the open question as it is. */
    const keep = (w: World, blocks: TurnBlock[]) => ({
      blocks: [...blocks, ...(probe ? this.#ask(w, probe, 'ask.again') : [])],
      next: probe ? ('keep' as const) : null,
      mood: state.mood,
    })
    switch (command) {
      case 'show_progress':
        return this.#commit({
          ...turn,
          respond: (w, c) => {
            const map = loadSkillMap(this.#db, { asOf: w.now, goalId: session.goalId, projection: c.after })
            return keep(w, [progress(progressReport(map)), mapBlock(map)])
          },
        })
      case 'save_state':
        return this.#commit({ ...turn, respond: (w) => keep(w, [progress('Saved. The signed block below points to your record on this computer.')]) })
      case 'harder':
      case 'easier':
        state.shift = command
        return this.#commit({
          ...turn,
          respond: (w) => {
            if (!probe) return this.#advance(w, state, [], 'probing')
            if (state.phase === 'placement')
              return keep(w, [progress(`The placement keeps its own order. ${command === 'harder' ? 'Harder' : 'Easier'} questions follow it.`)])
            if (state.phase === 'final') return keep(w, [progress('The final is the same difficulty for everyone. Here is the question again.')])
            const next = shiftedQuestion(w, state, probe, command)
            return next
              ? { blocks: this.#ask(w, next, `ask.${command}`), next, mood: 'probing' }
              : keep(w, [progress(`There is no ${command} question on this skill that would still be new to you today.`)])
          },
        })
      case 'just_tell_me': {
        if (!probe) return this.#commit({ ...turn, respond: (w) => this.#advance(w, state, [], 'probing') })
        const contract = loadGraph(this.#db).contracts[`${probe.conceptId}@${probe.ver}`]!
        return this.#commit({
          ...turn,
          evidence: [this.#cue(probe, 'revealed')],
          respond: (w) => {
            const blocks = [explanation(revealText(probe, contract))]
            if (state.episode) {
              state.episode.revealed = true
              state.episode.misses = 0
            }
            if (state.phase === 'placement') {
              // The batch stays open. Another question takes this one's place.
              state.placement!.samples.push({ conceptId: probe.conceptId, family: probe.family, band: probe.band, result: 'ungraded' })
              state.placement!.redirect = null
              return this.#advance(w, state, blocks, 'contemplative')
            }
            if (state.phase === 'final') {
              state.final!.later.push(probe.conceptId)
              return this.#advance(w, state, blocks, 'contemplative')
            }
            const retest = retestQuestion(w, state, probe)
            return retest
              ? { blocks: [...blocks, ...this.#ask(w, retest, 'ask.retest')], next: retest, mood: 'contemplative' }
              : this.#advance(w, state, blocks, 'contemplative')
          },
        })
      }
      case 'focus_concept': {
        const conceptId = resolveConceptId(this.#db, request.focusConceptId!)
        if (!conceptId || loadGraph(this.#db).concepts[conceptId]?.status !== 'active')
          throw new TutorError('not_found', `no concept ${request.focusConceptId}`)
        return this.#commit({
          ...turn,
          respond: (w) => {
            const { title } = contractFor(w, conceptId)
            state.pinned = conceptId
            if (probe?.conceptId === conceptId) return keep(w, [progress(`This question is already about ${title}.`)])
            if (state.phase === 'placement' && state.placement) {
              // One more question closes the batch, so the answers given so far still count.
              if (state.placement.samples.length > 0) state.placement.redirect = conceptId
              else state.placement.closed = true
            }
            if (state.phase === 'final') {
              state.phase = 'teaching'
              state.final = null
            }
            const note = requiredLevels(w).has(conceptId)
              ? ''
              : ' It is outside this course, so it will not change the course total.'
            return this.#advance(w, state, [progress(`Moving to ${title}.${note}`)], 'probing')
          },
        })
      }
      case 'i_dont_recall':
        throw new Error('unreachable')
    }
  }

  // --- Deciding ------------------------------------------------------------

  #afterAnswer(
    w: World,
    c: TurnContext,
    state: SessionState,
    probe: ProbeSpec,
    a: { outcome: Outcome; move: Move; text: string; lead: string; unaided: boolean },
  ): ReturnType<TurnPlan['respond']> {
    if (probe.phase === 'placement') {
      if (!state.placement?.closed)
        return this.#advance(w, state, [progress(`Recorded ${state.placement?.samples.length ?? 1}.`)], 'contemplative')
      const map = loadSkillMap(this.#db, { asOf: w.now, goalId: w.goal.id, projection: c.after })
      return this.#advance(w, state, [progress(this.#placementResult(w, state)), mapBlock(map)], 'probing')
    }
    const changes = levelChanges(w.graph, c.before, c.after)
    const resolved = c.diff.concepts.some((d) => d.claims.some((x) => x.to === 'resolved'))
    const passed = a.outcome === 'pass' || a.outcome === 'strong_pass'
    const aided = passed && !a.unaided && !state.episode?.revealed ? ' You used outside help, so it does not count as evidence.' : ''
    const blocks: TurnBlock[] = [
      progress([`${a.text}${aided}`, ...changes.map((x) => x.text)].join('\n'), a.outcome),
    ]
    if (changes.length > 0)
      blocks.push(mapBlock(loadSkillMap(this.#db, { asOf: w.now, goalId: w.goal.id, projection: c.after })))
    const mood: SocratesMood =
      changes.some((x) => x.up) || resolved ? 'breakthrough' : passed ? 'probing' : a.outcome === 'abstain' ? 'contemplative' : 'skeptical'

    if (a.move === 'narrow' || a.move === 'clarify') {
      const next = followUpQuestion(w, state, probe, a.move === 'narrow' ? a.lead : CLARIFY_LEAD)
      return { blocks: [...blocks, ...this.#ask(w, next, `ask.${a.move}`)], next, mood }
    }
    if (a.move === 'reveal') {
      blocks.push(explanation(revealText(probe, contractFor(w, probe.conceptId))))
      const next = retestQuestion(w, state, probe)
      if (next) return { blocks: [...blocks, ...this.#ask(w, next, 'ask.retest')], next, mood }
    }
    return this.#advance(w, state, blocks, mood)
  }

  #placementResult(w: World, state: SessionState): string {
    const samples = state.placement!.samples
    const about = (result: string) => [
      ...new Set(samples.filter((x) => x.result === result).map((x) => contractFor(w, x.conceptId).title)),
    ]
    const held = about('pass')
    const open = about('miss').filter((t) => !held.includes(t))
    return [
      'Placement is done.',
      held.length > 0 ? `Held up from memory: ${held.join(', ')}.` : 'Nothing held up from memory yet.',
      ...(open.length > 0 ? [`To work on: ${open.join(', ')}.`] : []),
      'The map shows what has not been sampled.',
    ].join(' ')
  }

  /** Moves on to the next question, or says why there is none. */
  #advance(w: World, state: SessionState, blocks: TurnBlock[], mood: SocratesMood): ReturnType<TurnPlan['respond']> {
    const before = state.phase
    const next = nextQuestion(w, state)
    if (next) {
      const notes: TurnBlock[] = []
      if (state.phase === 'final' && before !== 'final')
        notes.push(progress('Every target is met. This is the final: one new task per skill and one that needs all of them, without help.'))
      if (next.phase === 'practice')
        notes.push(progress('Nothing on this skill can count as new evidence today, so this one is practice.'))
      const isChallenge = next.phase === 'challenge'
      const template = isChallenge ? 'ask.challenge' : `ask.${state.phase}`
      return { blocks: [...blocks, ...notes, ...this.#ask(w, next, template)], next, mood: isChallenge && mood !== 'breakthrough' ? 'skeptical' : mood }
    }
    if (state.phase === 'complete' && before !== 'complete') {
      const map = loadSkillMap(this.#db, { asOf: w.now, goalId: w.goal.id, projection: w.projection })
      const text = `Course complete: ${w.goal.title}. Reviews will come up when each skill is due.`
      return { blocks: [...blocks.filter((b) => b.type !== 'skill_map'), progress(text), mapBlock(map)], next: null, mood: 'breakthrough' }
    }
    const at = nextUsefulAt(w)
    const text =
      at === null
        ? 'There is nothing left to check right now.'
        : `That is all that can count today. An answer given now would come from this conversation, not from memory. The next useful question is in ${waitText(at - w.now)}. You can still choose any skill on the map to practise.`
    return { blocks: [...blocks, progress(text)], next: null, mood: mood === 'breakthrough' ? mood : 'contemplative' }
  }

  #ask(w: World, probe: ProbeSpec, templateId: string): TurnBlock[] {
    return question(probe, contractFor(w, probe.conceptId).title, templateId)
  }

  #world(session: Session, projection = projectBrain(this.#db, { asOf: this.now() }), now = this.now()): World {
    return {
      graph: loadGraph(this.#db),
      projection,
      ledger: loadLedger(this.#db),
      goal: loadGoal(this.#db, session.goalId)!,
      sessionId: session.id,
      now,
      newId: this.#newId,
      newSeed: this.#newSeed,
    }
  }

  #commit(t: TurnPlan): TurnCommittedEvent {
    const { session, state } = t
    const now = this.now()
    return commitTurn(this.#db, {
      requestId: t.requestId,
      sessionId: session.id,
      baseSessionRev: session.rev,
      submissionId: t.submissionId ?? null,
      evidence: t.evidence ?? [],
      sessionState: state,
      now,
      respond: (context) => {
        const { blocks, next, mood } = t.respond(this.#world(session, context.after, now), context)
        state.mood = mood
        state.turnCount++
        state.updatedAt = now
        SessionState.parse(state)
        return { blocks, nextProbe: next, mood }
      },
    })
  }

  /** Call only once the turn is committed for good. */
  #announce(turn: TurnCommittedEvent): void {
    this.#emit({ type: 'turn', turn })
    this.#emit({ type: 'status', sessionId: turn.sessionId, requestId: turn.requestId, phase: 'committed' })
  }
}

const reused = () => new BrainError('conflict', 'this request id was used for a different request')

const digestRequest = (request: object): string => createHash('sha256').update(canonicalJson(request)).digest('hex')

const outlineKey = (r: InquiryRequest): string => canonicalJson([r.message, r.mode])

function commandOf(request: SubmissionRequest): Command | null {
  if (request.command) return request.command
  if (request.stageAnswer || !request.text) return null
  const spoken = request.text.trim().toLowerCase().replaceAll('’', "'").replace(/[.!]+$/, '')
  return Object.hasOwn(SPOKEN, spoken) ? SPOKEN[spoken]! : null
}
