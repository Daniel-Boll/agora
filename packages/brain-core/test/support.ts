import type { DatabaseSync } from 'node:sqlite'
import type {
  AssessmentContractInput,
  CheckPayload,
  ConceptProjection,
  CuePayload,
  Edge,
  Finding,
  LearnerSignals,
  ProbePhase,
  ProbeSpec,
  TaskFamily,
  TurnBlock,
  TurnCommittedEvent,
} from '@agora/contracts'
import {
  acceptSubmission,
  buildCheck,
  commitTurn,
  createSession,
  currentProjection,
  DAY_MS,
  defenseFamily,
  issueProbe,
  loadGraph,
  loadSession,
  openBrain,
  projectBrain,
  publishDomain,
  rubricFamily,
  sha256Hex,
  teachBackFamily,
  type BrainProjection,
  type CheckDecision,
  type DomainPack,
  type TurnCommit,
} from '../src/index.ts'

export const T0 = Date.UTC(2026, 0, 5, 9)
export const DAY = DAY_MS
export const HOUR = DAY_MS / 24
export const BY = { now: T0, actor: 'test' }
export const KEY = 'test-digest-key'

export interface ContractOptions {
  executable?: boolean
  requires?: string[]
  band?: 'easy' | 'intermediate' | 'difficult'
  qualifiers?: Record<string, string>
  families?: (families: TaskFamily[]) => TaskFamily[]
}

/** A small but complete concept: recall, distinguish, two checked applications, defense and teach-back. */
export function contract(title: string, o: ContractOptions = {}): AssessmentContractInput {
  const checked = (id: string, kind: 'application' | 'transfer', discriminates: string[]): TaskFamily => ({
    id,
    title: id,
    kind,
    band: 'intermediate',
    targetLevel: 4,
    responseKind: 'constructed',
    retrieval: false,
    validator: { kind: 'deterministic', id: `test/${id}`, version: '1' },
    stageKind: null,
    prompt: `Work through ${id}.`,
    criteria: [
      {
        id: 'result',
        text: 'Gives the correct result.',
        role: 'mandatory',
        facet: 'application',
        capability: kind === 'transfer' ? 'transfer' : 'apply',
        recallCore: false,
        requires: o.requires ?? [],
      },
    ],
    discriminates,
    anchors: { positive: ['right'], negative: ['wrong'] },
  })
  const families: TaskFamily[] = [
    rubricFamily({
      id: 'recall',
      title: 'recall',
      kind: 'retrieval',
      band: 'easy',
      targetLevel: 4,
      retrieval: true,
      prompt: `Recall ${title}.`,
      criteria: [
        { id: 'identify', text: 'Names it.', role: 'mandatory', facet: 'recall', capability: 'identify', recallCore: true, requires: [] },
        { id: 'mechanism', text: 'Says why.', role: 'mandatory', facet: 'explanation', capability: 'mechanism', recallCore: true, requires: [] },
      ],
      anchors: { positive: ['right'], negative: ['wrong'] },
    }),
    rubricFamily({
      id: 'distinguish',
      title: 'distinguish',
      kind: 'distinguish',
      band: 'easy',
      targetLevel: 2,
      retrieval: false,
      prompt: 'Tell them apart.',
      criteria: [
        { id: 'tells-apart', text: 'Tells them apart.', role: 'mandatory', facet: 'critique', capability: 'distinguish', recallCore: false, requires: [] },
      ],
      anchors: { positive: ['right'], negative: ['wrong'] },
    }),
    checked('apply', 'application', ['CRITICAL']),
    checked('transfer', 'transfer', []),
    defenseFamily({ title, objection: 'It never works.', goodAnswer: 'right', nearMiss: 'wrong' }),
    teachBackFamily({ title, rule: 'rule', why: 'why', boundary: 'limit', goodAnswer: 'right', nearMiss: 'wrong' }),
  ]
  return {
    v: 1,
    title,
    definition: `Definition of ${title}.`,
    objective: { verb: 'use', object: title, boundary: `Only ${title}.` },
    qualifiers: o.qualifiers ?? {},
    band: o.band ?? 'intermediate',
    executable: o.executable ?? true,
    recall: { objectiveId: `${title}:recall`, prompt: `Recall ${title}.`, families: ['recall'] },
    families: o.families?.(families) ?? families,
    misconceptions: [
      { code: 'CRITICAL', statement: 'A critical false belief.', critical: true, temptingAnswer: 'x', discriminatingFollowUp: 'y' },
      { code: 'MINOR', statement: 'A minor false belief.', critical: false, temptingAnswer: 'x', discriminatingFollowUp: 'y' },
    ],
    remediation: 'Try a smaller case.',
  }
}

export interface CourseConcept extends ContractOptions {
  id: string
  aliases?: string[]
}

/** One goal, `goal`, over every concept given. */
export function course(concepts: (string | CourseConcept)[], edges: [src: string, dst: string][] = [], level = 4): DomainPack {
  const list = concepts.map((c) => (typeof c === 'string' ? { id: c } : c))
  const hard: Edge[] = edges.map(([src, dst]) => ({ src, dst, kind: 'hard', rationale: `${dst} needs ${src}` }))
  return {
    scope: 'test',
    topicId: 'topic',
    topics: [{ id: 'topic', parent: null, title: 'Test topic' }],
    concepts: list.map((c) => ({
      id: c.id,
      slug: c.id.toLowerCase(),
      aliases: c.aliases ?? [],
      contract: contract(c.id, { requires: edges.filter(([, d]) => d === c.id).map(([s]) => s), ...c }),
    })),
    edges: hard,
    goal: { id: 'goal', title: 'Test goal', targets: list.map((c) => ({ conceptId: c.id, level })) },
  }
}

export interface AnswerOptions {
  /** `pass` meets every mandatory criterion, `strong` also the extensions. Or give findings directly. */
  result?: 'strong' | 'pass' | 'miss' | 'dont_know' | 'ungraded' | Record<string, Finding>
  /** A false belief the grader attributes to this answer. */
  error?: string
  episode?: string
  instance?: string
  phase?: ProbePhase
  placement?: { batchId: string; closes: boolean }
  aid?: 'scaffold' | 'revealed' | 'uncertain'
  signals?: Partial<LearnerSignals>
  claimTests?: string[]
  reveals?: string[]
  stretch?: boolean
  courseOnly?: boolean
  /** Same answer text for two submissions. */
  text?: string
}

/** Drives the real path: issue, accept, build, commit. Time only moves when a test moves it. */
export class Learner {
  readonly db: DatabaseSync
  now = T0
  #n = 0

  constructor(pack: DomainPack, path = ':memory:') {
    this.db = openBrain(path)
    publishDomain(this.db, pack, BY)
    createSession(this.db, { id: 'session', goalId: pack.goal.id })
  }

  id(prefix: string): string {
    return `${prefix}-${++this.#n}`
  }

  wait(ms: number): this {
    this.now += ms
    return this
  }

  project(): BrainProjection {
    return projectBrain(this.db, { asOf: this.now })
  }

  state(conceptId: string): ConceptProjection {
    return currentProjection(this.project(), loadGraph(this.db), conceptId)!
  }

  turn(t: Partial<TurnCommit> = {}): TurnCommittedEvent {
    return commitTurn(this.db, {
      requestId: this.id('turn'),
      sessionId: 'session',
      baseSessionRev: loadSession(this.db, 'session').rev,
      submissionId: null,
      evidence: [],
      sessionState: {},
      now: this.now,
      respond: () => ({ blocks: [], nextProbe: null, mood: 'contemplative' }),
      ...t,
    })
  }

  issue(conceptId: string, family: string, o: AnswerOptions = {}): ProbeSpec {
    const n = ++this.#n
    return issueProbe(loadGraph(this.db), this.project(), {
      probeId: `probe-${n}`,
      sessionId: 'session',
      conceptId,
      family,
      episode: o.episode ?? `episode-${n}`,
      instance: o.instance ?? `instance-${n}`,
      phase: o.phase ?? (o.placement ? 'placement' : 'teaching'),
      placement: o.placement ?? null,
      courseOnly: o.courseOnly ?? false,
      stretch: o.stretch ?? false,
      claimTests: o.claimTests ?? [],
      reveals: o.reveals ?? [],
      now: this.now,
    })
  }

  open(probe: ProbeSpec): TurnCommittedEvent {
    return this.turn({ respond: () => ({ blocks: [ask(probe)], nextProbe: probe, mood: 'probing' }) })
  }

  /** Accepts an answer to the open probe and grades it, without committing. */
  grade(probe: ProbeSpec, o: AnswerOptions = {}): { submissionId: string; payload: CheckPayload } {
    const submissionId = this.id('submission')
    const text = o.text ?? `answer ${submissionId}`
    const result = o.result ?? 'pass'
    const signals = { selfCorrected: false, reportedDifficulty: false, effortless: false, usedOutsideHelp: false, ...o.signals }
    const response = result === 'dont_know' ? ({ kind: 'dont_know' } as const) : ({ kind: 'text', text } as const)
    const accepted = acceptSubmission(
      this.db,
      {
        requestId: submissionId,
        sessionId: 'session',
        probeId: probe.probeId,
        baseSessionRev: loadSession(this.db, 'session').rev,
        response,
        signals,
      },
      { now: this.now, digestKey: KEY },
    )
    const finding = (id: string, role: string): Finding => {
      if (typeof result === 'object') return result[id] ?? 'met'
      if (result === 'miss') return o.error ? 'contradicted' : 'missing'
      return role === 'extension' && result !== 'strong' ? 'missing' : 'met'
    }
    const observed = probe.criteria.map((c) => ({ criterionId: c.id, finding: finding(c.id, c.role) }))
    const skip = result === 'ungraded' || result === 'dont_know'
    const checked = probe.validator.kind === 'deterministic'
    const payload = buildCheck({
      probe,
      contract: loadGraph(this.db).contracts[`${probe.conceptId}@${probe.ver}`]!,
      response,
      inputDigest: accepted.inputDigest,
      signals,
      aid: o.aid ? [{ level: o.aid, atMs: this.now, ref: 'hint' }] : [],
      receipt:
        skip || !checked
          ? null
          : {
              receiptId: `receipt-${submissionId}`,
              validator: probe.validator,
              digest: sha256Hex(submissionId),
              observations: observed,
              errorCode: o.error ?? null,
            },
      proposal:
        skip || checked
          ? null
          : {
              probeId: probe.probeId,
              observations: observed.map((x) => ({
                ...x,
                evidence: x.finding === 'missing' ? null : { startByte: 0, endByte: Buffer.byteLength(text) },
              })),
              errorCode: o.error ?? null,
              candidates: [],
            },
    })
    return { submissionId, payload }
  }

  commit(probe: ProbeSpec, graded: ReturnType<Learner['grade']>, t: Partial<TurnCommit> = {}): TurnCommittedEvent {
    return this.turn({
      submissionId: graded.submissionId,
      evidence: [
        {
          eventId: `event-${graded.submissionId}`,
          conceptId: probe.conceptId,
          ver: probe.ver,
          atMs: this.now,
          submissionId: graded.submissionId,
          probeId: probe.probeId,
          payload: graded.payload,
        },
      ],
      ...t,
    })
  }

  answer(conceptId: string, family: string, o: AnswerOptions = {}): CheckDecision & { eventId: string; turn: TurnCommittedEvent } {
    const probe = this.issue(conceptId, family, o)
    this.open(probe)
    const graded = this.grade(probe, o)
    const turn = this.commit(probe, graded)
    const eventId = `event-${graded.submissionId}`
    return { ...this.project().decisions[eventId]!, eventId, turn }
  }

  cue(conceptId: string, cue: CuePayload['cue'], o: Partial<CuePayload> = {}): string {
    const eventId = this.id('cue')
    this.turn({
      evidence: [
        {
          eventId,
          conceptId,
          ver: loadGraph(this.db).concepts[conceptId]!.ver,
          atMs: this.now,
          payload: { kind: 'cue', v: 1, cue, episode: null, family: null, alsoReveals: [], ref: null, ...o },
        },
      ],
    })
    return eventId
  }

  /** The shortest honest route to level 4. */
  reachFour(conceptId: string): void {
    this.answer(conceptId, 'recall')
    this.answer(conceptId, 'transfer')
  }
}

export const ask = (probe: ProbeSpec): TurnBlock => ({
  type: 'ask',
  templateId: 'ask',
  slots: {},
  text: probe.prompt,
  responseKind: probe.responseKind,
  probeId: probe.probeId,
})

/** What a replay must reproduce, without the revision that naturally differs. */
export const learning = (p: BrainProjection) => ({ concepts: p.concepts, decisions: p.decisions })
