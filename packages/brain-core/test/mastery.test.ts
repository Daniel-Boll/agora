import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { StageAction } from '@agora/contracts'
import { definePolicy, loadGraph, loadLedger, POLICY_V1, project, recordSignal } from '../src/index.ts'
import { course, DAY, HOUR, KEY, learning, Learner } from './support.ts'

const solo = () => new Learner(course(['A']))

describe('exposure is not evidence', () => {
  it('20 mentions, a reveal, 5 paraphrases and a forged widget success earn nothing', () => {
    const l = solo()
    for (let i = 0; i < 20; i++)
      recordSignal(
        l.db,
        { requestId: randomUUID(), conceptId: 'A', kind: 'exposure', reason: 'learner_read_explanation' },
        { principal: `agent-${i}`, now: l.now, digestKey: KEY },
      )
    l.cue('A', 'revealed', { episode: 'lesson' })
    for (let i = 0; i < 5; i++) {
      const d = l.answer('A', 'recall', { episode: 'lesson', result: 'strong' })
      expect(d).toMatchObject({ outcome: 'pass', qualified: false, cold: false, rating: null })
    }
    for (const forged of [
      { kind: 'hash-chain', action: { op: 'pass', data: {} } },
      { kind: 'hash-chain', action: { op: 'reset', data: { pass: true } } },
      { kind: 'prediction', action: { op: 'choose', data: { choiceId: 'a', on: true }, correct: true } },
    ])
      expect(StageAction.safeParse(forged).success).toBe(false)

    const a = l.state('A')
    expect(a).toMatchObject({ level: 0, peak: 0, recallState: null })
    expect(a.support).toMatchObject({ qualifiedPasses: 0, independentChecks: 0, coldRecalls: 0, pendingWitnesses: [] })
  })

  it('reading about a concept just before a question disqualifies a retrieval, even in a new episode', () => {
    const l = solo()
    l.cue('A', 'revealed')
    expect(l.answer('A', 'recall').reasons).toContain('restates_recent_reveal')
    l.wait(DAY)
    expect(l.answer('A', 'recall')).toMatchObject({ qualified: true, cold: true, rating: 3 })
  })

  it('help before the answer, outside help or an unknown source never earns credit', () => {
    const l = solo()
    expect(l.answer('A', 'apply', { aid: 'revealed' }).reasons).toEqual(['answer_revealed'])
    expect(l.answer('A', 'transfer', { signals: { usedOutsideHelp: true } }).reasons).toEqual(['uncertain_help'])
    expect(l.answer('A', 'defense', { phase: 'practice' }).reasons).toEqual(['practice'])
    expect(l.state('A').support.qualifiedPasses).toBe(0)
  })
})

describe('independence', () => {
  it('a retry of the same episode adds no second witness', () => {
    const l = solo()
    l.answer('A', 'recall', { episode: 'e' })
    expect(l.answer('A', 'transfer', { episode: 'e' }).reasons).toEqual(['not_first_submission'])
    expect(l.state('A')).toMatchObject({ level: 0, support: { qualifiedPasses: 1, independentChecks: 1 } })
  })

  it('a reworded question or a new seed stays in its family', () => {
    const l = solo()
    for (let i = 0; i < 4; i++) l.answer('A', 'transfer', { instance: `seed-${i}` })
    expect(l.state('A')).toMatchObject({ level: 0, support: { independentChecks: 1 } })
    for (let i = 0; i < 3; i++) l.wait(DAY).answer('A', 'recall', { instance: `wording-${i}` })
    // Two families now exist, and only the cross-family pair counts.
    expect(l.state('A').transitions[0]).toMatchObject({ to: 4 })
  })

  it('a scenario seen before earns nothing, even in a new episode', () => {
    const l = solo()
    l.answer('A', 'transfer', { instance: 'same' })
    expect(l.answer('A', 'transfer', { instance: 'same' }).reasons).toEqual(['instance_already_seen'])
  })

  it('witnesses older than 30 days do not pair', () => {
    const l = solo()
    l.answer('A', 'recall')
    l.wait(30 * DAY + 1).answer('A', 'transfer')
    expect(l.state('A').level).toBe(0)
  })
})

describe('promotion gates', () => {
  it.each([
    ['recall and distinguish', ['recall', 'distinguish'], 1],
    ['recall and teach-back explain the rule, without any use of it', ['recall', 'teach-back'], 2],
    ['recall and a checked application', ['recall', 'apply'], 4],
    ['two applications with nothing from memory', ['apply', 'transfer'], 0],
    ['distinguish and apply without recall', ['distinguish', 'apply'], 0],
  ])('%s', (_, families, level) => {
    const l = solo()
    for (const f of families) l.answer('A', f, { result: 'strong' })
    expect(l.state('A').level).toBe(level)
  })

  it('a scaffolded application supports 3 and never 4', () => {
    const l = solo()
    l.answer('A', 'recall')
    l.answer('A', 'apply', { aid: 'scaffold' })
    expect(l.state('A').level).toBe(3)
    l.answer('A', 'transfer')
    expect(l.state('A').level).toBe(4)
  })

  it('needs a checked output only for executable skills', () => {
    const graded = (executable: boolean) => {
      const asRubric = { kind: 'model_rubric', id: 'grader', version: '1' } as const
      const l = new Learner(
        course([{ id: 'A', executable, families: (fs) => fs.map((f) => ({ ...f, validator: asRubric, discriminates: [] })) }]),
      )
      l.reachFour('A')
      return l.state('A').level
    }
    expect([graded(true), graded(false)]).toEqual([3, 4])
  })

  it('transfer and defense without teach-back stay at 4, and a fresh strong pair after 4 gives 5', () => {
    const l = solo()
    l.answer('A', 'recall')
    l.answer('A', 'defense', { result: 'strong' })
    l.answer('A', 'transfer', { result: 'strong' })
    expect(l.state('A').level).toBe(4)
    l.wait(2 * DAY).answer('A', 'defense', { result: 'strong' })
    expect(l.state('A').level).toBe(4)
    const { turn } = l.wait(HOUR).answer('A', 'teach-back', { result: 'strong' })
    // Teach-back within a day of the defense is not cold, so it cannot complete the pair.
    expect(l.state('A').level).toBe(4)
    expect(turn.brainDiff.concepts[0]?.level ?? null).toBeNull()
    const done = l.wait(DAY).answer('A', 'teach-back', { result: 'strong' })
    expect(l.state('A')).toMatchObject({ level: 5, peak: 5 })
    expect(done.turn.brainDiff.concepts[0]!.level).toEqual({ from: 4, to: 5 })
    expect(done.turn.brainDiff.concepts[0]!.witnesses).toHaveLength(2)
  })

  it('an ordinary pass on defense or teach-back is not enough for 5', () => {
    const l = solo()
    l.reachFour('A')
    l.wait(2 * DAY).answer('A', 'defense', { result: 'pass' })
    l.wait(DAY).answer('A', 'teach-back', { result: 'strong' })
    expect(l.state('A').level).toBe(4)
  })

  it('a miss between two passes breaks the pair', () => {
    const l = solo()
    l.answer('A', 'recall')
    l.answer('A', 'apply', { result: 'miss' })
    l.answer('A', 'transfer')
    expect(l.state('A').level).toBe(0)
    l.wait(DAY).answer('A', 'recall')
    expect(l.state('A').level).toBe(4)
  })

  it('an ungraded answer changes nothing', () => {
    const l = solo()
    l.answer('A', 'recall')
    const before = l.state('A')
    expect(l.answer('A', 'apply', { result: 'ungraded' }).outcome).toBe('abstain')
    expect({ ...l.state('A'), throughSeq: 0 }).toEqual({ ...before, throughSeq: 0 })
  })
})

describe('reviews', () => {
  it('cold recall and an independent application give 4, a failed due review gives 3, and guided success cannot restore it', () => {
    const l = solo()
    l.reachFour('A')
    expect(l.state('A')).toMatchObject({ level: 4, peak: 4, recallState: { intervalDays: 3, lapses: 0, lastRating: 3 } })

    l.wait(3 * DAY)
    const failed = l.answer('A', 'recall', { result: 'miss', phase: 'review', episode: 'review' })
    expect(failed.rating).toBe(1)
    const after = l.state('A')
    expect(after).toMatchObject({ level: 3, peak: 4, ready: false, recallState: { lapses: 1, intervalDays: 1 } })
    expect(after.repairs).toHaveLength(1)
    expect(after.repairs[0]!.remaining).toEqual(['identify', 'mechanism'])
    expect(after.transitions.at(-1)).toMatchObject({ from: 4, to: 3, reason: 'failed_review' })

    l.cue('A', 'taught', { episode: 'review' })
    l.answer('A', 'recall', { episode: 'review', aid: 'scaffold' })
    l.answer('A', 'apply', { aid: 'scaffold' })
    expect(l.state('A')).toMatchObject({ level: 3, recallState: { lapses: 1 } })

    l.wait(DAY).answer('A', 'recall')
    expect(l.state('A').repairs[0]!.remaining).toEqual([])
    l.answer('A', 'transfer')
    expect(l.state('A')).toMatchObject({ level: 4, peak: 4 })
  })

  it('one episode drops at most one level, and ordinary teaching mistakes drop none', () => {
    const l = solo()
    l.reachFour('A')
    l.answer('A', 'apply', { result: 'miss' })
    expect(l.state('A').level).toBe(4)
    l.wait(3 * DAY)
    for (let i = 0; i < 3; i++) l.answer('A', 'recall', { result: 'miss', phase: 'review', episode: 'review' })
    expect(l.state('A').level).toBe(3)
  })

  it('does not punish a stretch question', () => {
    const l = solo()
    l.reachFour('A')
    l.answer('A', 'defense', { result: 'miss', stretch: true, phase: 'challenge' })
    expect(l.state('A')).toMatchObject({ level: 4, repairs: [] })
  })

  it('lowers nothing as time passes', () => {
    const l = solo()
    l.reachFour('A')
    expect(l.wait(200 * DAY).state('A')).toMatchObject({ level: 4, ready: false, recallState: { due: true, stale: true } })
  })

  it('keeps the clock still for same-day answers and for early reviews', () => {
    const l = solo()
    l.answer('A', 'recall')
    const clock = l.state('A').recallState!
    for (let i = 0; i < 5; i++) l.wait(HOUR).answer('A', 'recall')
    l.wait(DAY).answer('A', 'recall')
    const { estimatedRecall: _, ...fields } = l.state('A').recallState!
    expect(clock).toMatchObject(fields)
  })

  it('reads the rating only from visible signals', () => {
    const rate = (signals: object, result: 'pass' | 'dont_know' = 'pass') =>
      solo().answer('A', 'recall', { signals, result }).rating
    expect([rate({}, 'dont_know'), rate({ selfCorrected: true }), rate({}), rate({ effortless: true })]).toEqual([1, 2, 3, 4])
  })

  it('hides estimated recall until something was recalled', () => {
    const l = solo()
    l.answer('A', 'recall', { result: 'dont_know' })
    expect(l.state('A')).toMatchObject({ assessed: true, level: 0, repairs: [], recallState: { estimatedRecall: null, lapses: 0 } })
  })
})

describe('misconceptions', () => {
  it('one wrong explanation is a suspicion, two unaided ones confirm it and block 4', () => {
    const l = solo()
    l.answer('A', 'recall', { result: 'miss', error: 'CRITICAL' })
    expect(l.state('A').claims).toMatchObject([{ status: 'suspected', blocking: false }])
    l.wait(DAY).answer('A', 'defense', { result: 'miss', error: 'CRITICAL' })
    expect(l.state('A').claims).toMatchObject([{ status: 'active', blocking: true, occurrences: 2 }])
    l.wait(2 * DAY).reachFour('A')
    expect(l.state('A').level).toBe(3)
  })

  it('a trusted check with a discriminating code confirms at once and contests an earned level', () => {
    const l = solo()
    l.reachFour('A')
    l.answer('A', 'apply', { result: 'miss', error: 'CRITICAL' })
    expect(l.state('A')).toMatchObject({ level: 4, contested: true, ready: false, claims: [{ status: 'active', blocking: true }] })
  })

  it('resolves only on an unaided explanation that targets it, and reopens as a recurrence', () => {
    const l = solo()
    l.answer('A', 'apply', { result: 'miss', error: 'CRITICAL' })
    l.answer('A', 'transfer', { claimTests: ['CRITICAL'] })
    expect(l.state('A').claims[0]!.status).toBe('challenged')
    l.answer('A', 'defense', { claimTests: ['CRITICAL'], aid: 'scaffold' })
    expect(l.state('A').claims[0]!.status).toBe('challenged')
    l.answer('A', 'defense', { claimTests: ['CRITICAL'] })
    expect(l.state('A').claims[0]).toMatchObject({ status: 'resolved', blocking: false })
    l.answer('A', 'apply', { result: 'miss', error: 'CRITICAL' })
    expect(l.state('A').claims[0]).toMatchObject({ status: 'active', recurrences: 1 })
  })

  it('a minor misconception never blocks', () => {
    const l = solo()
    for (const f of ['recall', 'defense']) l.wait(DAY).answer('A', f, { result: 'miss', error: 'MINOR' })
    expect(l.state('A').claims[0]).toMatchObject({ status: 'active', blocking: false })
    l.wait(2 * DAY).reachFour('A')
    expect(l.state('A').level).toBe(4)
  })
})

describe('placement', () => {
  it('holds every result until the batch closes, then applies them in order', () => {
    const l = solo()
    l.answer('A', 'recall', { placement: { batchId: 'b', closes: false } })
    expect(l.state('A')).toMatchObject({ level: 0, assessed: false, recallState: null, pendingPlacement: 1 })
    l.answer('A', 'transfer', { placement: { batchId: 'b', closes: true } })
    expect(l.state('A')).toMatchObject({ level: 4, assessed: true, pendingPlacement: 0 })
  })
})

describe('replay', () => {
  it('gives the same projection for any starting order of rows and refuses an unknown policy', () => {
    const l = solo()
    l.reachFour('A')
    l.wait(3 * DAY).answer('A', 'recall', { result: 'miss', phase: 'review' })
    const graph = loadGraph(l.db)
    const ledger = loadLedger(l.db)
    const registry = { current: POLICY_V1.id, policies: { [POLICY_V1.id]: POLICY_V1 } }
    expect(learning(project([...ledger].reverse(), graph, registry, l.now))).toEqual(learning(project(ledger, graph, registry, l.now)))

    const { id: _, ...values } = POLICY_V1
    const edited = definePolicy('agora-learning-v1', { ...values, readyLevel: 2 })
    expect(edited.id).not.toBe(POLICY_V1.id)
    expect(() => project(ledger, graph, { current: edited.id, policies: { [edited.id]: edited } }, l.now)).toThrow(/unknown learning policy/)
  })

  it('can answer what was known at an earlier time', () => {
    const l = solo()
    l.answer('A', 'recall')
    const before = learning(l.project())
    const at = l.now
    l.wait(DAY).answer('A', 'transfer')
    const registry = { current: POLICY_V1.id, policies: { [POLICY_V1.id]: POLICY_V1 } }
    expect(learning(project(loadLedger(l.db), loadGraph(l.db), registry, at))).toEqual(before)
  })
})
