import type { DatabaseSync } from 'node:sqlite'
import { loadGraph, loadOpenProbe, openBrain } from '@agora/brain-core'
import type { ProbeSpec, StageAnswer, TurnCommittedEvent } from '@agora/contracts'
import { gradeScenario, isStageFamily, seedBlockchainDomain, solveScenario } from '@agora/domain-blockchain'
import {
  ProviderRegistry,
  ReplayProvider,
  runProvider,
  type BoundRequest,
  type ProviderEvent,
  type TutorProvider,
} from '@agora/provider-runtime'
import {
  defendedCode,
  TutorEngine,
  type Command,
  type EngineEvent,
  type InquiryRequestInput,
  type SessionDetail,
  type SubmissionResult,
  type TutorEngineOptions,
} from '../src/index.ts'

export const T0 = Date.UTC(2026, 0, 5, 9)
export const MINUTE = 60_000
export const DAY = 86_400_000

export type Skill = 'right' | 'wrong' | 'blank'

export interface LabOptions extends Partial<TutorEngineOptions> {
  path?: string
  db?: DatabaseSync
  start?: number
  provider?: TutorProvider
}

/** An engine on its own database, with a clock the test moves. */
export class Lab {
  readonly db: DatabaseSync
  readonly engine: TutorEngine
  readonly events: EngineEvent[] = []
  now: number
  #n = 0

  constructor(o: LabOptions = {}) {
    this.now = o.start ?? T0
    this.db = o.db ?? openBrain(o.path ?? ':memory:')
    seedBlockchainDomain(this.db, { now: this.now })
    this.engine = new TutorEngine({
      db: this.db,
      providers: new ProviderRegistry([o.provider ?? new ReplayProvider()]),
      digestKey: 'test-key',
      now: () => this.now,
      newSeed: () => `seed-${this.now}-${++this.#n}`,
      ...o,
    })
    this.engine.subscribe((e) => this.events.push(e))
  }

  async start(message = 'Teach me blockchain', extra: Partial<InquiryRequestInput> = {}): Promise<Student> {
    const result = await this.engine.startInquiry({ requestId: `start-${++this.#n}`, message, ...extra })
    if (result.kind !== 'started') throw new Error('expected a session')
    return new Student(this, result.session.id)
  }

  id(): string {
    return `req-${++this.#n}`
  }
}

/** Plays a learner. It reads the stored question, which a real client never sees, so it can be right or wrong at will. */
export class Student {
  readonly lab: Lab
  readonly sessionId: string

  constructor(lab: Lab, sessionId: string) {
    this.lab = lab
    this.sessionId = sessionId
  }

  get probe(): ProbeSpec | null {
    return loadOpenProbe(this.lab.db, this.sessionId)
  }

  get detail(): SessionDetail {
    return this.lab.engine.session(this.sessionId)
  }

  level(conceptId: string): number {
    return this.detail.skillMap.nodes.find((n) => n.concept.id === conceptId)?.projection.level ?? 0
  }

  send(body: Record<string, unknown>): Promise<SubmissionResult> {
    this.lab.now += MINUTE
    return this.lab.engine.submit(this.sessionId, { requestId: this.lab.id(), probeId: this.probe?.probeId ?? null, ...body })
  }

  command(command: Command, extra: Record<string, unknown> = {}): Promise<SubmissionResult> {
    return this.send({ command, ...extra })
  }

  answer(skill: Skill = 'right', extra: Record<string, unknown> = {}): Promise<SubmissionResult> {
    if (!this.probe) throw new Error('no question is open')
    return this.send({ ...reply(this.lab.db, this.probe, skill), ...extra })
  }

  /** Answers until there is no question left or `until` holds, and returns every turn. */
  async run(skill: (probe: ProbeSpec) => Skill, until: () => boolean = () => false, limit = 80): Promise<TurnCommittedEvent[]> {
    const turns: TurnCommittedEvent[] = []
    while (this.probe && !until()) {
      if (turns.length >= limit) throw new Error(`still going after ${limit} turns`)
      turns.push((await this.answer(skill(this.probe))).turn)
    }
    return turns
  }
}

export function reply(db: DatabaseSync, probe: ProbeSpec, skill: Skill): Record<string, unknown> {
  if (skill === 'blank') return { command: 'i_dont_recall' }
  if (isStageFamily(probe.family)) {
    const solution = solveScenario(probe.family, probe.seed!)
    return { stageAnswer: skill === 'right' ? solution : spoil(probe, solution) }
  }
  const contract = loadGraph(db).contracts[`${probe.conceptId}@${probe.ver}`]!
  const family = contract.families.find((f) => f.id === probe.family)!
  const belief = contract.misconceptions.find((m) => m.code === defendedCode(probe))
  if (skill === 'wrong') return { text: belief?.temptingAnswer ?? family.anchors.negative[0] }
  return { text: belief ? `No. ${contract.definition} ${contract.objective.boundary}` : family.anchors.positive[0] }
}

/** The answer to another scenario of the same kind, which has the right shape and the wrong content. */
function spoil(probe: ProbeSpec, solution: StageAnswer): StageAnswer {
  if (!isStageFamily(probe.family)) throw new Error('not a scenario')
  for (let i = 0; i < 50; i++) {
    const other = solveScenario(probe.family, `other-${i}`)
    if (JSON.stringify(other) === JSON.stringify(solution)) continue
    try {
      const receipt = gradeScenario(probe.family, probe.seed!, other)
      if (receipt.observations.some((o) => o.finding !== 'met')) return other
    } catch {
      // Wrong shape for this scenario. Try another.
    }
  }
  throw new Error(`no wrong answer found for ${probe.family}`)
}

export const textOf = (turn: TurnCommittedEvent): string =>
  turn.blocks.map((b) => ('text' in b ? b.text : `[${b.type}]`)).join('\n')

/** A provider whose replies the test writes. It records every request it gets. */
export class ScriptedProvider implements TutorProvider {
  readonly id = 'scripted'
  readonly label = 'Scripted'
  readonly requests: BoundRequest[] = []
  reply: (request: BoundRequest, signal: AbortSignal) => unknown

  constructor(reply: ScriptedProvider['reply']) {
    this.reply = reply
  }

  async probe() {
    return new ReplayProvider().probe()
  }

  async open(policyHash: string) {
    return { id: 'scripted', policyHash }
  }

  async close() {}

  async *run(_: unknown, request: BoundRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    this.requests.push(request)
    const value = await this.reply(request, signal)
    yield { attemptId: request.attemptId, type: 'result', value }
    yield { attemptId: request.attemptId, type: 'terminal', status: 'completed' }
  }
}

/** What the offline grader would say, for tests that only change part of it. */
export async function replayed(request: BoundRequest): Promise<any> {
  const outcome = await runProvider(new ReplayProvider(), { ...request, deadline: Date.now() + 5000 })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.value
}

export const countOf = (db: DatabaseSync, table: string, where = '1'): number =>
  (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n
