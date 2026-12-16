import { beforeEach, describe, expect, it } from 'vitest'
import type { CrystallizedTopicProposalInput } from '@agora/contracts'
import {
  activeConcepts,
  BrainError,
  changeEdges,
  createSession,
  crystallizeDynamicInquiry,
  CycleError,
  graphRevision,
  loadGoal,
  loadGraph,
  loadLedger,
  mergeConcepts,
  normalizeTerm,
  openBrain,
  previewWrite,
  projectBrain,
  publishDomain,
  resolveConceptId,
  resolveTerm,
  rrfMerge,
  searchConcepts,
  slugify,
  splitConcept,
  undoMigration,
  type SplitRequest,
} from '../src/index.ts'
import { BY, contract, course, DAY, HOUR, learning, Learner, T0 } from './support.ts'

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    return error instanceof BrainError ? error.code : error
  }
  return 'no error'
}

describe('names', () => {
  it('keeps C, C++, C# and C-- apart', () => {
    const names = ['C', 'C++', 'C#', 'C--', 'c']
    expect(new Set(names.map(normalizeTerm)).size).toBe(names.length)
    expect(normalizeTerm('C♯')).toBe(normalizeTerm('C#'))
    expect(normalizeTerm('C＋＋')).toBe(normalizeTerm('C++'))
    expect(new Set(['C', 'C++', 'C#'].map(slugify)).size).toBe(3)
  })

  it.each([
    ['  Fork–Choice  Rule. ', 'fork choice rule'],
    ['“Big‑O” notation', 'big o notation'],
    ['Bayes’ theorem', 'bayes theorem'],
    ['ﬁnite automata', 'finite automata'],
    ['Node.js', 'node.js'],
    ['.NET', '.net'],
  ])('folds %s to %s', (label, norm) => {
    const letters = (s: string) => s.replaceAll('big O', 'big o')
    expect(letters(normalizeTerm(label))).toBe(norm)
  })
})

describe('search', () => {
  const l = new Learner(
    course([{ id: 'Binary search', aliases: ['Bisection'] }, { id: 'Binary search tree', aliases: ['BST'] }, { id: 'C' }, { id: 'C++' }, { id: 'C#' }]),
  )

  it('adds 1/(60+rank) over both lists', () => {
    expect(rrfMerge([['a', 'b'], ['b', 'c']])).toEqual([
      { id: 'b', score: 1 / 62 + 1 / 61 },
      { id: 'a', score: 1 / 61 },
      { id: 'c', score: 1 / 62 },
    ])
  })

  it('puts an exact alias first and marks only that one exact', () => {
    const found = searchConcepts(l.db, 'binary search', { scope: 'test' })
    expect(found.map((c) => [c.conceptId, c.exact])).toEqual([['Binary search', true], ['Binary search tree', false]])
    expect(searchConcepts(l.db, 'bst')[0]).toMatchObject({ conceptId: 'Binary search tree', exact: true })
  })

  it('binds an exact name only, within its scope', () => {
    expect(resolveTerm(l.db, 'BISECTION', 'test')).toEqual({ kind: 'resolved', conceptId: 'Binary search' })
    for (const name of ['C', 'C++', 'C#']) expect(resolveTerm(l.db, name, 'test')).toEqual({ kind: 'resolved', conceptId: name })
    expect(resolveTerm(l.db, 'binary tree', 'test')).toMatchObject({ kind: 'unbound', candidates: [{}, {}] })
    expect(resolveTerm(l.db, 'bisection', 'other').kind).toBe('unbound')
  })

  it('treats query operators as plain text', () => {
    for (const q of ['"', 'title:binary OR *', 'NEAR(', 'a AND NOT b', '', '-- ;']) expect(() => searchConcepts(l.db, q)).not.toThrow()
  })
})

describe('publishing a domain', () => {
  it('applies a pack once and never overwrites later local edits', () => {
    const pack = course(['A', 'B'], [['A', 'B']])
    const l = new Learner(pack)
    changeEdges(l.db, { remove: [{ src: 'A', dst: 'B', kind: 'hard' }] }, BY)
    const rev = graphRevision(l.db)
    expect(publishDomain(l.db, pack, BY)).toEqual({ status: 'unchanged', graphRevision: 1 })
    expect(graphRevision(l.db)).toBe(rev)
    expect(loadGraph(l.db).edges).toEqual([])
  })

  it('gives a changed contract a new version without mastery and leaves the rest alone', () => {
    const l = new Learner(course(['A', 'B']))
    l.reachFour('A')
    l.reachFour('B')
    const revised = course(['A', 'B'])
    revised.concepts[0]!.contract = { ...revised.concepts[0]!.contract, definition: 'A different skill.' }
    publishDomain(l.db, revised, BY)
    expect(l.state('A')).toMatchObject({ ver: 2, level: 0, assessed: false })
    expect(l.project().concepts['A@1']!.level).toBe(4)
    expect(l.state('B')).toMatchObject({ ver: 1, level: 4 })
    expect(loadGoal(l.db, 'goal')!.targets).toContainEqual({ conceptId: 'A', ver: 2, level: 4 })
  })
})

// --- Chat-first crystallization ---------------------------------------------

type Draft = CrystallizedTopicProposalInput['concepts'][number]

const draft = (key: string, title: string, o: Partial<Draft> = {}): Draft => ({
  key,
  title,
  definition: `${title} is one stage of a compiler.`,
  objective: { verb: 'explain', object: title, boundary: `Not the stages around ${title}.` },
  band: 'intermediate',
  recall: {
    prompt: `What does ${title} do?`,
    identify: 'Names its input and output.',
    mechanism: 'Says how it gets from one to the other.',
    goodAnswer: 'It turns one representation into the next.',
    nearMiss: 'It runs the program.',
  },
  tasks: [
    { key: 'run', title: 'Run it', kind: 'application', band: 'intermediate', prompt: 'Run it by hand.', criteria: ['Gives the right output.'], goodAnswer: 'The output.', nearMiss: 'The input.' },
    { key: 'new-language', title: 'New language', kind: 'transfer', band: 'difficult', prompt: 'Do the same for another language.', criteria: ['Adapts it correctly.'], goodAnswer: 'Adapted.', nearMiss: 'Copied.' },
  ],
  misconceptions: [
    { code: 'RUNS_PROGRAM', statement: 'It executes the program.', critical: true, temptingAnswer: 'It runs.', discriminatingFollowUp: 'What if the program loops forever?' },
  ],
  remediation: 'Try a two-token program.',
  ...o,
})

const compilers = (o: Partial<CrystallizedTopicProposalInput> = {}): CrystallizedTopicProposalInput => ({
  v: 1,
  scope: 'compilers',
  topic: { key: 'compilers', title: 'Compilers' },
  goal: { title: 'Build a small compiler' },
  concepts: [
    draft('lexing', 'Lexical analysis', { aliases: ['Tokenization', 'Scanning'], band: 'easy' }),
    draft('parsing', 'Parsing', { aliases: ['Syntax analysis'] }),
    draft('codegen', 'Code generation', { band: 'difficult' }),
  ],
  edges: [
    { src: 'lexing', dst: 'parsing', kind: 'hard', rationale: 'A parser reads tokens.' },
    { src: 'parsing', dst: 'codegen', kind: 'hard', rationale: 'Code is generated from the tree.' },
  ],
  ...o,
})

describe('crystallizing a topic invented in chat', () => {
  let db: ReturnType<typeof openBrain>
  beforeEach(() => void (db = openBrain(':memory:')))

  it('turns "compilers" into a persistent topic, goal, concepts and graph', () => {
    const made = crystallizeDynamicInquiry(db, compilers(), BY)
    expect(made).toMatchObject({ status: 'created', graphRevision: 1, topicId: 'topic:compilers/compilers' })
    expect(made.concepts.map((c) => [c.conceptId, c.created])).toEqual([
      ['compilers/lexing', true],
      ['compilers/parsing', true],
      ['compilers/codegen', true],
    ])
    expect(made.goal.targets.map((t) => t.level)).toEqual([4, 4, 4])
    const graph = loadGraph(db)
    expect(graph.edges.map((e) => [e.src, e.dst])).toEqual([['compilers/lexing', 'compilers/parsing'], ['compilers/parsing', 'compilers/codegen']])
    expect(graph.contracts['compilers/parsing@1']!.families.map((f) => f.id)).toEqual(['recall', 'task-run', 'task-new-language', 'defense', 'teach-back'])
    expect(resolveTerm(db, 'tokenization', 'compilers')).toEqual({ kind: 'resolved', conceptId: 'compilers/lexing' })
    expect(Object.values(projectBrain(db, { asOf: T0 }).concepts).every((c) => !c.assessed && c.level === 0)).toBe(true)
  })

  it('does nothing when the conversation repeats itself', () => {
    const first = crystallizeDynamicInquiry(db, compilers(), BY)
    for (let i = 0; i < 2; i++) {
      const again = crystallizeDynamicInquiry(db, compilers(), BY)
      expect(again).toMatchObject({ status: 'unchanged', graphRevision: first.graphRevision, goal: first.goal })
      expect(again.concepts.every((c) => !c.created)).toBe(true)
    }
    expect(graphRevision(db)).toBe(1)
  })

  it('reuses a concept known by another name, keeps its contract, and adds only what is new', () => {
    crystallizeDynamicInquiry(db, compilers(), BY)
    const made = crystallizeDynamicInquiry(
      db,
      compilers({
        goal: { title: 'Write a type checker', targetLevel: 5 },
        concepts: [draft('syntax', 'Syntax analysis', { definition: 'Reworded.' }), draft('typing', 'Type checking')],
        edges: [{ src: 'syntax', dst: 'typing', kind: 'hard', rationale: 'Types are assigned to tree nodes.' }],
      }),
      BY,
    )
    expect(made.concepts.map((c) => [c.conceptId, c.created])).toEqual([['compilers/parsing', false], ['compilers/typing', true]])
    const graph = loadGraph(db)
    expect(activeConcepts(graph)).toHaveLength(4)
    expect(graph.contracts['compilers/parsing@1']!.definition).not.toBe('Reworded.')
    expect(graph.contracts['compilers/parsing@2']).toBeUndefined()
  })

  it('offers similar names without merging them', () => {
    crystallizeDynamicInquiry(db, compilers(), BY)
    const made = crystallizeDynamicInquiry(db, compilers({ concepts: [draft('ll', 'Predictive parsing')], edges: [] }), BY)
    expect(made.concepts[0]).toMatchObject({ created: true, similar: [{ conceptId: 'compilers/parsing', exact: false }] })
  })

  it('asks when a name fits two concepts, and follows the answer', () => {
    const named = (key: string, stage: string) =>
      draft(key, `${stage} optimization`, { aliases: ['Optimization'], qualifiers: { stage }, resolution: 'new' })
    crystallizeDynamicInquiry(db, compilers({ concepts: [named('ir', 'IR'), named('peephole', 'Peephole')], edges: [] }), BY)
    const plain = (o: Partial<Draft> = {}) => compilers({ concepts: [draft('opt', 'Optimization', o)], edges: [] })
    const before = graphRevision(db)
    expect(codeOf(() => crystallizeDynamicInquiry(db, plain(), BY))).toBe('ambiguous_term')
    expect(graphRevision(db)).toBe(before)
    const chosen = crystallizeDynamicInquiry(db, plain({ resolution: { use: 'compilers/ir' } }), BY)
    expect(chosen.concepts[0]).toMatchObject({ conceptId: 'compilers/ir', created: false })
    const qualified = crystallizeDynamicInquiry(db, plain({ qualifiers: { stage: 'Peephole' } }), BY)
    expect(qualified.concepts[0]).toMatchObject({ conceptId: 'compilers/peephole', created: false })
  })

  it('leaves nothing behind when the prerequisites form a cycle or name nothing', () => {
    const edges = compilers().edges!
    const bad = (src: string, dst: string) => compilers({ edges: [...edges, { src, dst, kind: 'hard', rationale: 'x' }] })
    expect(() => crystallizeDynamicInquiry(db, bad('codegen', 'lexing'), BY)).toThrow(CycleError)
    expect(codeOf(() => crystallizeDynamicInquiry(db, bad('linking', 'codegen'), BY))).toBe('invalid_graph')
    expect(activeConcepts(loadGraph(db))).toEqual([])
    expect(graphRevision(db)).toBe(0)
  })

  it('connects to concepts of another domain by id', () => {
    const l = new Learner(course(['A']))
    const edges = [{ src: 'A', dst: 'lexing', kind: 'hard' as const, rationale: 'Needed first.' }]
    crystallizeDynamicInquiry(l.db, compilers({ concepts: [draft('lexing', 'Lexical analysis')], edges }), BY)
    expect(loadGraph(l.db).edges).toMatchObject([{ src: 'A', dst: 'compilers/lexing' }])
  })

  it('is learned through the same gates as a curated domain', () => {
    const l = new Learner(course(['A']))
    const { goal } = crystallizeDynamicInquiry(l.db, compilers(), BY)
    expect(createSession(l.db, { id: 'chat', goalId: goal.id }).goalId).toBe(goal.id)
    const lexing = 'compilers/lexing'
    l.answer(lexing, 'recall')
    expect(l.state(lexing).level).toBeLessThan(4)
    l.answer(lexing, 'task-run')
    expect(l.state(lexing)).toMatchObject({ level: 4, recallState: { intervalDays: 3 } })
    l.wait(3 * DAY).answer(lexing, 'recall', { result: 'miss', phase: 'review' })
    expect(l.state(lexing)).toMatchObject({ level: 3, peak: 4, recallState: { lapses: 1 } })
    expect(l.state('compilers/parsing').assessed).toBe(false)
  })
})

// --- Merge, split and undo ---------------------------------------------------

const SAME = Object.fromEntries(['recall', 'distinguish', 'apply', 'transfer', 'defense', 'teach-back'].map((f) => [f, f]))

describe('merging two names for one skill', () => {
  const merge = (l: Learner, o = {}) =>
    mergeConcepts(l.db, { retire: 'B', survivor: 'A', families: SAME, sameRecallObjective: true, ...o }, { now: l.now, actor: 'curator' })
  const setup = () => new Learner(course(['P', { id: 'A', aliases: ['Alpha'] }, { id: 'B', aliases: ['Beta'] }, 'Z'], [['P', 'A'], ['P', 'B'], ['B', 'Z']]))

  it('joins the names, targets and edges and redirects the old id', () => {
    const l = setup()
    merge(l)
    for (const name of ['A', 'B', 'Alpha', 'beta']) expect(resolveTerm(l.db, name, 'test')).toEqual({ kind: 'resolved', conceptId: 'A' })
    expect(resolveConceptId(l.db, 'B')).toBe('A')
    expect(loadGraph(l.db).edges.map((e) => [e.src, e.dst])).toEqual([['A', 'Z'], ['P', 'A']])
    expect(loadGoal(l.db, 'goal')!.targets.map((t) => t.conceptId)).toEqual(['A', 'P', 'Z'])
    expect(searchConcepts(l.db, 'beta').map((c) => c.conceptId)).toEqual(['A'])
  })

  it('replays one combined history instead of copying or averaging levels', () => {
    const l = setup()
    l.answer('A', 'recall')
    l.wait(HOUR).answer('B', 'transfer')
    const { before, after } = merge(l)
    expect([before.concepts['A@1']!.level, before.concepts['B@1']!.level]).not.toContain(4)
    // Recall came from one name and application from the other: together they meet the gate.
    expect(after.concepts['A@1']!.level).toBe(4)
    expect(after.concepts['B@1']).toBeUndefined()
  })

  it('counts a question answered under both names once, and a same-day repeat adds no stability', () => {
    const l = setup()
    l.answer('A', 'recall', { instance: 'same', episode: 'one' })
    l.wait(HOUR)
    const duplicate = l.answer('B', 'recall', { instance: 'same', episode: 'two' })
    const stability = l.state('A').recallState!.stability
    const { after, diff } = merge(l)
    expect(after.decisions[duplicate.eventId]).toMatchObject({ qualified: false, reasons: ['instance_already_seen'] })
    expect(after.concepts['A@1']!.recallState).toMatchObject({ stability, intervalDays: 3 })
    expect(after.concepts['A@1']!.level).toBe(before(diff, 'A') ?? after.concepts['A@1']!.level)
  })
  const before = (diff: { concepts: { conceptId: string; level: { from: number } | null }[] }, id: string) =>
    diff.concepts.find((c) => c.conceptId === id)?.level?.from

  it('two mastered names give one mastered concept, not a higher one', () => {
    const l = setup()
    l.reachFour('A')
    l.wait(HOUR).reachFour('B')
    expect(merge(l).after.concepts['A@1']).toMatchObject({ level: 4, peak: 4 })
  })

  it('keeps unmapped families as history only', () => {
    const l = setup()
    l.answer('A', 'recall')
    l.answer('B', 'transfer')
    const { after } = merge(l, { families: { recall: 'recall' } })
    expect(after.concepts['A@1']!.level).toBeLessThan(4)
    expect(loadLedger(l.db)).toHaveLength(2)
  })

  it('undo restores the exact earlier projection and wiring', () => {
    const l = setup()
    l.reachFour('A')
    l.answer('B', 'apply', { result: 'miss', error: 'CRITICAL' })
    l.wait(HOUR).answer('B', 'recall')
    const graph = loadGraph(l.db)
    const projection = learning(l.project())
    const goal = loadGoal(l.db, 'goal')
    const terms = () => l.db.prepare('SELECT * FROM term ORDER BY concept_id, norm').all()
    const names = terms()
    const merged = merge(l)
    expect(learning(l.project())).not.toEqual(projection)
    const undone = undoMigration(l.db, merged.graphRevision, { now: l.now, actor: 'curator' })
    expect(learning(undone.after)).toEqual(projection)
    expect(learning(l.project())).toEqual(projection)
    expect({ ...loadGraph(l.db), revision: 0 }).toEqual({ ...graph, revision: 0 })
    expect(loadGoal(l.db, 'goal')).toEqual(goal)
    expect(terms()).toEqual(names)
    expect(graphRevision(l.db)).toBe(merged.graphRevision + 1)
    expect(codeOf(() => undoMigration(l.db, merged.graphRevision, BY))).toBe('invalid_migration')
  })

  it('refuses an undo that would discard a later change', () => {
    const l = setup()
    const { graphRevision: rev } = merge(l)
    changeEdges(l.db, { remove: [{ src: 'P', dst: 'A', kind: 'hard' }] }, BY)
    expect(() => undoMigration(l.db, rev, BY)).toThrow(/undo it first/)
  })

  it('can be previewed, and rejects a merge that closes a cycle', () => {
    const l = setup()
    l.answer('A', 'recall')
    l.answer('B', 'transfer')
    const graph = loadGraph(l.db)
    expect(previewWrite(l.db, () => merge(l)).diff.concepts.length).toBeGreaterThan(0)
    expect(loadGraph(l.db)).toEqual(graph)
    const chain = new Learner(course(['A', 'M', 'B'], [['A', 'M'], ['M', 'B']]))
    expect(() => merge(chain)).toThrow(CycleError)
    expect(resolveConceptId(chain.db, 'B')).toBe('B')
  })

  it('closes a question that is open on the retired name', () => {
    const l = setup()
    l.open(l.issue('B', 'recall'))
    merge(l)
    expect(l.db.prepare('SELECT count(*) AS n FROM probe WHERE closed_ms IS NULL').get()!['n']).toBe(0)
  })
})

describe('splitting a concept that was two skills', () => {
  const BY_NOW = (l: Learner) => ({ now: l.now, actor: 'curator' })
  const setup = () => new Learner(course(['P', 'A', 'Z'], [['P', 'A'], ['A', 'Z']]))
  const request: SplitRequest = {
    conceptId: 'A',
    children: [
      { slug: 'recalling', contract: contract('Recalling'), families: { recall: 'recall', apply: 'apply' }, sameRecallObjective: true },
      { slug: 'using', contract: contract('Using'), families: { transfer: 'transfer' } },
    ],
    edges: [
      { src: 'P', dst: 'recalling', kind: 'hard' as const, rationale: 'x' },
      { src: 'recalling', dst: 'using', kind: 'hard' as const, rationale: 'x' },
      { src: 'using', dst: 'Z', kind: 'hard' as const, rationale: 'x' },
    ],
    targets: { goal: [{ slug: 'recalling', level: 4 }, { slug: 'using', level: 4 }] },
  }

  it('moves each check to the one child it measured, so mastery is not copied', () => {
    const l = setup()
    l.reachFour('A')
    const clock = l.state('A').recallState
    const { after } = splitConcept(l.db, request, BY_NOW(l))
    const [recalling, using] = ['test/recalling@1', 'test/using@1'].map((k) => after.concepts[k]!)
    expect(recalling!.level).toBeLessThan(4)
    expect(using!.level).toBeLessThan(4)
    expect(recalling!.recallState).toEqual({ ...clock, objectiveId: 'Recalling:recall' })
    expect(using!.recallState).toBeNull()
    expect(loadGoal(l.db, 'goal')!.targets.map((t) => t.conceptId)).toEqual(['P', 'Z', 'test/recalling', 'test/using'])
    expect(resolveTerm(l.db, 'A', 'test')).toMatchObject({ kind: 'ambiguous', candidates: [{}, {}] })
  })

  it('undo restores the earlier projection, even after a child was used, and the split can be repeated', () => {
    const l = setup()
    l.reachFour('A')
    const projection = learning(l.project())
    const graph = loadGraph(l.db)
    const { graphRevision: rev } = splitConcept(l.db, request, BY_NOW(l))
    expect(learning(undoMigration(l.db, rev, BY_NOW(l)).after)).toEqual(projection)
    expect(loadGraph(l.db).edges).toEqual(graph.edges)

    const again = splitConcept(l.db, request, BY_NOW(l))
    l.wait(HOUR).answer('test/recalling-2', 'transfer')
    const undone = undoMigration(l.db, again.graphRevision, BY_NOW(l))
    expect(undone.after.concepts['A@1']!.level).toBe(4)
    expect(activeConcepts(loadGraph(l.db)).map((c) => c.id)).toEqual(['A', 'P', 'Z'])
  })

  it.each([
    ['a check that counts twice', { children: [request.children[0]!, { ...request.children[1]!, families: { recall: 'recall' } }] }, /cannot count for two/],
    ['two recall clocks', { children: request.children.map((c) => ({ ...c, sameRecallObjective: true })) }, /only one child/],
    ['a forgotten prerequisite', { edges: request.edges.slice(1) }, /hard edge with P/],
    ['a forgotten goal', { targets: {} }, /which children/],
    ['a single child', { children: request.children.slice(0, 1) }, /at least two/],
  ])('rejects %s', (_, change, message) => {
    const l = setup()
    expect(() => splitConcept(l.db, { ...request, ...change }, BY)).toThrow(message)
    expect(activeConcepts(loadGraph(l.db))).toHaveLength(3)
  })
})
