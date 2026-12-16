import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProbeSpec, SubmissionInput } from '@agora/contracts'
import {
  acceptSubmission,
  buildCheck,
  cancelSubmission,
  loadGraph,
  loadLedger,
  loadOpenProbe,
  loadSession,
  openBrain,
  pendingSubmissions,
  readOutbox,
  toPublicProbe,
} from '../src/index.ts'
import { ask, course, KEY, learning, Learner } from './support.ts'

const start = (path?: string) => {
  const l = new Learner(course(['A', 'B']), path)
  const probe = l.issue('A', 'recall')
  l.open(probe)
  return { l, probe }
}
const submission = (probe: ProbeSpec, requestId: string, text = 'answer'): SubmissionInput => ({
  requestId,
  sessionId: 'session',
  probeId: probe.probeId,
  baseSessionRev: 1,
  response: { kind: 'text', text },
  signals: { selfCorrected: false, reportedDifficulty: false, effortless: false, usedOutsideHelp: false },
})
const at = (l: Learner) => ({ now: l.now, digestKey: KEY })

describe('submitting an answer', () => {
  it('accepts one of two racing tabs and gives a retry its original receipt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agora-'))
    const path = join(dir, 'brain.db')
    const { l, probe } = start(path)
    const other = openBrain(path)
    const first = acceptSubmission(l.db, submission(probe, 'tab-1'), at(l))
    expect(() => acceptSubmission(other, submission(probe, 'tab-2'), at(l))).toThrow(/already has an answer/)
    expect(acceptSubmission(other, submission(probe, 'tab-1'), { ...at(l), now: l.now + 5000 })).toEqual({ ...first, repeated: true })
    expect(() => acceptSubmission(l.db, submission(probe, 'tab-1', 'changed'), at(l))).toThrow(/different answer/)
    expect(pendingSubmissions(other)).toEqual([{ submissionId: 'tab-1', probeId: probe.probeId, receivedAt: l.now }])
    other.close()
    l.db.close()
    rmSync(dir, { recursive: true })
  })

  it('refuses a stale revision, a closed question, another session and the wrong kind of answer', () => {
    const { l, probe } = start()
    const base = submission(probe, 'r')
    expect(() => acceptSubmission(l.db, { ...base, baseSessionRev: 0 }, at(l))).toThrow(/moved on/)
    expect(() => acceptSubmission(l.db, { ...base, sessionId: 'x' }, at(l))).toThrow(/no probe/)
    expect(() => acceptSubmission(l.db, { ...base, response: { kind: 'choice', choiceIds: ['a'] } }, at(l))).toThrow(/expected a text/)
    l.turn()
    expect(() => acceptSubmission(l.db, { ...base, baseSessionRev: 2 }, at(l))).toThrow(/closed/)
  })

  it('cancels without grading', () => {
    const { l, probe } = start()
    acceptSubmission(l.db, submission(probe, 'r'), at(l))
    cancelSubmission(l.db, 'r', l.now)
    expect(loadOpenProbe(l.db, 'session')).toBeNull()
    expect(loadLedger(l.db)).toEqual([])
    expect(() => cancelSubmission(l.db, 'r', l.now)).toThrow(/not pending/)
  })
})

describe('committing a turn', () => {
  it('commits the check, the state, the next question and the response together', () => {
    const { l, probe } = start()
    const graded = l.grade(probe)
    const next = l.issue('A', 'transfer')
    const event = l.commit(probe, graded, {
      respond: ({ diff, after }) => {
        expect(after.decisions[`event-${graded.submissionId}`]!.qualified).toBe(true)
        expect(diff.concepts[0]).toMatchObject({ conceptId: 'A', recall: { dueFrom: null, lapses: 0 } })
        return { blocks: [ask(next)], nextProbe: next, mood: 'breakthrough' }
      },
    })
    expect(event).toMatchObject({ sessionRev: 2, openProbeId: next.probeId, mood: 'breakthrough' })
    expect(loadOpenProbe(l.db, 'session')).toEqual(next)
    expect(readOutbox(l.db, 0).map((e) => e.sessionRev)).toEqual([1, 2])
    expect(readOutbox(l.db, event.cursor - 1, { sessionId: 'session' })).toEqual([event])
    expect(loadLedger(l.db)[0]!.payload).toMatchObject({ audit: { outcome: 'pass', cold: true, rating: 3 } })
  })

  it('returns the stored response when the commit is repeated after a crash', () => {
    const { l, probe } = start()
    const graded = l.grade(probe)
    const first = l.commit(probe, graded, { requestId: 'commit' })
    const state = learning(l.project())
    expect(l.commit(probe, graded, { requestId: 'commit' })).toEqual(first)
    expect(loadLedger(l.db)).toHaveLength(1)
    expect(learning(l.project())).toEqual(state)
    expect(() => l.commit(probe, graded)).toThrow(/not pending/)
  })

  it('rolls everything back when the response is invalid', () => {
    const { l, probe } = start()
    const graded = l.grade(probe)
    const next = l.issue('A', 'transfer')
    const commit = (blocks: ReturnType<typeof ask>[]) =>
      l.commit(probe, graded, { respond: () => ({ blocks, nextProbe: next, mood: 'probing' }) })
    expect(() => commit([])).toThrow(/question and open probe must match/)
    expect(() => commit([ask(next), ask(next)])).toThrow(/at most one question/)
    expect(loadLedger(l.db)).toEqual([])
    expect(loadSession(l.db, 'session').rev).toBe(1)
    expect(loadOpenProbe(l.db, 'session')).toEqual(probe)
    expect(pendingSubmissions(l.db)).toHaveLength(1)
  })

  it('lets a command keep the open question', () => {
    const { l, probe } = start()
    const event = l.turn({ respond: () => ({ blocks: [ask(probe)], nextProbe: 'keep', mood: 'contemplative' }) })
    expect(event.openProbeId).toBe(probe.probeId)
    expect(loadOpenProbe(l.db, 'session')).toEqual(probe)
  })

  it('refuses a check that differs from what was asked', () => {
    const { l, probe } = start()
    const graded = l.grade(probe)
    for (const change of [{ family: 'transfer' }, { retrieval: false }, { episode: 'fresh' }, { claimTests: ['CRITICAL'] }, { hardNeighbors: ['B'] }])
      expect(() => l.commit(probe, { ...graded, payload: { ...graded.payload, ...change } })).toThrow(/does not match the issued probe/)
    const [c, ...rest] = graded.payload.criteria
    expect(() => l.commit(probe, { ...graded, payload: { ...graded.payload, criteria: [{ ...c!, capability: 'teach_back' }, ...rest] } })).toThrow(/does not match/)
    expect(() => l.turn({ submissionId: graded.submissionId })).toThrow(/exactly one check/)
    expect(() => l.turn({ baseSessionRev: 0 })).toThrow(/moved on/)
  })
})

describe('grading claims need support', () => {
  const { l, probe } = start()
  const contract = loadGraph(l.db).contracts['A@1']!
  const grade = (observations: object[], extra: object = {}) =>
    buildCheck({
      probe,
      contract,
      response: { kind: 'text', text: 'hé' },
      inputDigest: 'digest',
      proposal: { probeId: probe.probeId, observations, errorCode: null, candidates: [], ...extra } as never,
    })
  const span = { startByte: 0, endByte: 3 }
  const met = (criterionId: string, evidence: object | null = span) => ({ criterionId, finding: 'met', evidence })

  it.each([
    ['an invented criterion', () => grade([met('identify'), met('charm')]), /unknown criterion/],
    ['a missing criterion', () => grade([met('identify')]), /exactly one finding/],
    ['a repeated criterion', () => grade([met('identify'), met('identify')]), /graded twice/],
    ['credit without evidence', () => grade([met('identify', null), met('mechanism')]), /without evidence/],
    ['a span past the end', () => grade([met('identify', { startByte: 0, endByte: 4 }), met('mechanism')]), /outside the answer/],
    ['a span inside a character', () => grade([met('identify', { startByte: 0, endByte: 2 }), met('mechanism')]), /splits a character/],
    ['an invented receipt', () => grade([met('identify', { receiptId: 'r' }), met('mechanism')]), /unknown receipt/],
    ['an error code with nothing contradicted', () => grade([met('identify'), met('mechanism')], { errorCode: 'CRITICAL' }), /without a contradicted/],
    ['a proposal for another probe', () => grade([met('identify'), met('mechanism')], { probeId: 'x' }), /another probe/],
  ])('rejects %s', (_, run, message) => {
    expect(run).toThrow(message)
  })

  it('ignores the order of criteria and hides the rubric from the client', () => {
    expect(grade([met('mechanism'), met('identify')]).criteria.map((c) => c.id)).toEqual(['identify', 'mechanism'])
    expect(Object.keys(toPublicProbe(probe)).sort()).toEqual(['conceptId', 'probeId', 'prompt', 'responseKind', 'stage'])
  })
})

it('closes the old question when a command abandons it', () => {
  const { l } = start()
  const b = l.issue('B', 'recall')
  l.open(b)
  expect(loadOpenProbe(l.db, 'session')).toEqual(b)
})
