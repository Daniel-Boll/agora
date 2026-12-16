import { describe, expect, it } from 'vitest'
import type { Edge } from '@agora/contracts'
import {
  changeEdges,
  CycleError,
  graphRevision,
  loadGoal,
  loadGraph,
  loadSkillMap,
  nextPlacement,
  nextTeaching,
  planFrontier,
  topologicalOrder,
} from '../src/index.ts'
import { BY, course, DAY, Learner } from './support.ts'

const DIAMOND: [string, string][] = [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D']]
const diamond = () => new Learner(course(['A', 'B', 'C', 'D'], DIAMOND))
const hard = (src: string, dst: string): Edge => ({ src, dst, kind: 'hard', rationale: 'test' })
const thrown = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected a throw')
}

describe('hard prerequisites stay acyclic', () => {
  it('rejects D → A on a diamond, names the cycle and leaves the graph alone', () => {
    const l = diamond()
    const before = loadGraph(l.db)
    const error = thrown(() => changeEdges(l.db, { add: [hard('D', 'A')] }, BY)) as CycleError
    expect(error).toBeInstanceOf(CycleError)
    expect(error.witness).toEqual(['D', 'A', 'B', 'D'])
    expect(loadGraph(l.db)).toEqual(before)
  })

  it('checks a batch against itself and rolls all of it back', () => {
    const l = new Learner(course(['A', 'B', 'C']))
    expect(() => changeEdges(l.db, { add: [hard('A', 'B'), hard('B', 'C'), hard('C', 'A')] }, BY)).toThrow(CycleError)
    expect(loadGraph(l.db).edges).toEqual([])
    expect(graphRevision(l.db)).toBe(1)
  })

  it('allows a reversal when the old edge goes in the same change', () => {
    const l = new Learner(course(['A', 'B'], [['A', 'B']]))
    changeEdges(l.db, { remove: [{ src: 'A', dst: 'B', kind: 'hard' }], add: [hard('B', 'A')] }, BY)
    expect(loadGraph(l.db).edges).toMatchObject([{ src: 'B', dst: 'A' }])
  })

  it('lets soft edges form a loop, stores symmetric edges one way, and rejects self loops and unknown ends', () => {
    const l = diamond()
    changeEdges(l.db, { add: [{ ...hard('D', 'A'), kind: 'soft' }, { ...hard('C', 'B'), kind: 'contrast' }] }, BY)
    expect(loadGraph(l.db).edges).toContainEqual({ src: 'B', dst: 'C', kind: 'contrast', rationale: 'test' })
    expect(() => changeEdges(l.db, { add: [hard('A', 'A')] }, BY)).toThrow(/to itself/)
    expect(() => changeEdges(l.db, { add: [hard('A', 'nope')] }, BY)).toThrow(/not an active concept/)
  })

  it('finds an order or a concrete cycle with Kahn’s algorithm', () => {
    const edges = DIAMOND.map(([s, d]) => hard(s, d))
    expect(topologicalOrder(edges)).toEqual({ ok: true, order: ['A', 'B', 'C', 'D'] })
    const bad = topologicalOrder([...edges, hard('D', 'B')])
    expect(bad.ok).toBe(false)
    if (bad.ok) return
    expect(bad.witness[0]).toBe(bad.witness.at(-1))
    for (const [i, id] of bad.witness.slice(1).entries())
      expect([...edges, hard('D', 'B')].some((e) => e.src === bad.witness[i] && e.dst === id)).toBe(true)
  })
})

describe('evidence does not travel along edges', () => {
  it('passing D leaves A, B and C unassessed, with a one-hop suggestion only', () => {
    const l = diamond()
    l.reachFour('D')
    expect(l.state('D').level).toBe(4)
    for (const id of ['A', 'B', 'C']) expect(l.state(id)).toMatchObject({ assessed: false, level: 0, peak: 0, recallState: null })
    for (const id of ['B', 'C']) expect(l.state(id).hints).toMatchObject([{ reason: 'check_assumption', via: 'D' }])
    expect(l.state('A').hints).toEqual([])
  })

  it('missing D suggests checking its direct prerequisites and scores none of them', () => {
    const l = diamond()
    l.answer('D', 'apply', { result: 'miss' })
    for (const id of ['B', 'C']) expect(l.state(id)).toMatchObject({ assessed: false, level: 0, hints: [{ reason: 'probe_gap', via: 'D' }] })
    expect(l.state('A').hints).toEqual([])
  })

  it('drops a hint after seven days or after direct evidence', () => {
    const l = diamond()
    l.answer('D', 'apply', { result: 'miss' })
    l.answer('B', 'recall')
    expect(l.state('B').hints).toEqual([])
    expect(l.state('C').hints).toHaveLength(1)
    expect(l.wait(7 * DAY).state('C').hints).toEqual([])
  })

  it('keeps a child’s level when its prerequisite lapses, and says what to check', () => {
    const l = new Learner(course(['A', 'B'], [['A', 'B']]))
    l.reachFour('A')
    l.reachFour('B')
    l.wait(3 * DAY).answer('A', 'recall', { result: 'miss', phase: 'review' })
    expect(l.state('B').level).toBe(4)
    const graph = loadGraph(l.db)
    expect(planFrontier(graph, l.project(), loadGoal(l.db, 'goal')).checkPrerequisite).toEqual([{ conceptId: 'B', prerequisite: 'A' }])
  })
})

describe('frontier', () => {
  const plan = (l: Learner) => planFrontier(loadGraph(l.db), l.project(), loadGoal(l.db, 'goal'))

  it('teaches what is ready and names what the rest waits for', () => {
    const l = diamond()
    expect(plan(l).teach.map((t) => t.conceptId)).toEqual(['A'])
    expect(plan(l).blocked).toContainEqual({ conceptId: 'D', level: 0, required: 4, waitingFor: ['B', 'C'] })
    l.reachFour('A')
    expect(plan(l).teach.map((t) => t.conceptId)).toEqual(['B', 'C'])
  })

  it('is finished only when every target is met with nothing open', () => {
    const l = new Learner(course(['A']))
    expect(plan(l).targetsMet).toBe(false)
    l.reachFour('A')
    expect(plan(l)).toMatchObject({ teach: [], blocked: [], targetsMet: true })
    l.answer('A', 'apply', { result: 'miss', error: 'CRITICAL' })
    expect(plan(l).targetsMet).toBe(false)
  })

  it('pulls in unnamed prerequisites at level 3', () => {
    const pack = course(['A', 'B'], [['A', 'B']])
    pack.goal.targets = [{ conceptId: 'B', level: 5 }]
    expect(plan(new Learner(pack))).toMatchObject({ teach: [{ conceptId: 'A', required: 3 }], blocked: [{ conceptId: 'B', required: 5 }] })
  })
})

describe('scheduling', () => {
  const place = (l: Learner, samples: Parameters<typeof nextPlacement>[3]) =>
    nextPlacement(loadGraph(l.db), l.project(), loadGoal(l.db, 'goal'), samples)
  const bands = () =>
    new Learner(
      course(
        [
          { id: 'A', band: 'easy' },
          { id: 'B', band: 'intermediate' },
          { id: 'C', band: 'intermediate' },
          { id: 'D', band: 'difficult' },
          { id: 'E', band: 'easy' },
        ],
        DIAMOND,
      ),
    )
  const sample = (conceptId: string, result: 'pass' | 'miss' = 'pass', family = 'recall') =>
    ({ conceptId, family, band: 'easy', result }) as const

  it('samples easy, intermediate and difficult by how many targets each covers', () => {
    const l = bands()
    expect(place(l, [])).toMatchObject({ conceptId: 'A', band: 'easy', coverage: 4 })
    expect(place(l, [sample('A')])).toMatchObject({ conceptId: 'B', band: 'intermediate', coverage: 2 })
    expect(place(l, [sample('A'), sample('B')])).toMatchObject({ conceptId: 'D', band: 'difficult' })
  })

  it('then resolves a conflict, or looks at an untouched branch, and stops at five', () => {
    const l = bands()
    const three = [sample('A', 'miss'), sample('B'), sample('D')]
    expect(place(l, three)).toMatchObject({ conceptId: 'A', reason: 'conflicting_evidence', avoidFamilies: ['recall'] })
    expect(place(l, [sample('A'), sample('B'), sample('D')])).toMatchObject({ conceptId: 'C', reason: 'untouched_branch' })
    expect(place(l, [...three, sample('C'), sample('E')])).toBeNull()
  })

  const next = (l: Learner, state = { episodesSinceReview: 0, focus: null as string | null }) =>
    nextTeaching(loadGraph(l.db), l.project(), loadGoal(l.db, 'goal'), state)

  it('teaches the concept that unblocks most and asks for the missing kind of evidence', () => {
    const l = diamond()
    expect(next(l)).toMatchObject({ conceptId: 'A', mode: 'teach', need: { capability: 'mechanism', cold: true } })
    l.answer('A', 'recall')
    expect(next(l)).toMatchObject({ conceptId: 'A', need: { capability: 'apply', avoidFamilies: ['recall'] } })
  })

  it('puts an open repair first and a due review every fourth episode', () => {
    const l = new Learner(course(['A', 'B']))
    l.reachFour('A')
    l.wait(3 * DAY)
    expect(next(l, { episodesSinceReview: 1, focus: 'B' })).toMatchObject({ conceptId: 'B', mode: 'teach' })
    expect(next(l, { episodesSinceReview: 4, focus: 'B' })).toMatchObject({ conceptId: 'A', mode: 'review' })
    l.answer('A', 'recall', { result: 'miss', phase: 'review' })
    expect(next(l)).toMatchObject({ conceptId: 'A', mode: 'repair', need: { capability: 'identify' } })
  })

  it('asks for defense and then teach-back on the way from 4 to 5', () => {
    const l = new Learner(course(['A'], [], 5))
    l.reachFour('A')
    expect(next(l)).toMatchObject({ need: { capability: 'defend' } })
    l.wait(2 * DAY).answer('A', 'defense', { result: 'strong' })
    expect(next(l)).toBeNull()
    expect(next(l.wait(DAY))).toMatchObject({ need: { capability: 'teach_back', cold: true } })
    l.answer('A', 'teach-back', { result: 'strong' })
    expect(l.state('A').level).toBe(5)
    // The day-3 review is owed, but right after a teach-back it would not test memory.
    expect(next(l)).toBeNull()
    expect(next(l.wait(DAY))).toMatchObject({ mode: 'review', need: null })
    l.answer('A', 'recall', { phase: 'review' })
    expect(next(l.wait(DAY))).toBeNull()
  })

  it('keeps a skill cold through bare mentions', () => {
    const l = new Learner(course(['A']))
    for (let i = 0; i < 20; i++) l.cue('A', 'mention')
    expect(l.state('A')).toMatchObject({ recallReady: true, assessed: false, level: 0, recallState: null })
    expect(l.answer('A', 'recall').cold).toBe(true)
    expect(l.state('A').recallReady).toBe(false)
  })

  it('never asks a warm skill for recall: it applies first, then works elsewhere until the gap has passed', () => {
    const l = new Learner(course(['A', 'B'], [['A', 'B']]))
    l.cue('A', 'taught')
    expect(l.state('A').recallReady).toBe(false)
    expect(next(l)).toMatchObject({ conceptId: 'A', need: { capability: 'apply', cold: false } })
    l.answer('A', 'transfer')
    expect(next(l)).toBeNull()
    expect(next(l.wait(DAY))).toMatchObject({ conceptId: 'A', need: { capability: 'mechanism', cold: true, ready: true } })
    l.answer('A', 'recall')
    expect(l.state('A').level).toBe(4)
    expect(next(l)).toMatchObject({ conceptId: 'B' })
  })
})

describe('skill map', () => {
  it('counts 3 of 5 levels on one of two targets as 30% and names the unsampled one', () => {
    const l = new Learner(course(['A', 'B']))
    l.answer('A', 'recall')
    l.answer('A', 'apply', { aid: 'scaffold' })
    const map = loadSkillMap(l.db, { asOf: l.now, goalId: 'goal' })
    expect(map).toMatchObject({ scaleProgress: 30, unsampledCount: 1, memberships: [{ conceptId: 'A' }, { conceptId: 'B' }] })
    expect(() => loadSkillMap(l.db, { asOf: l.now, goalId: 'nope' })).toThrow(/no goal/)
  })
})
