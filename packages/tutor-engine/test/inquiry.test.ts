import { describe, expect, it } from 'vitest'
import { loadGraph } from '@agora/brain-core'
import { asksForBlockchain } from '../src/index.ts'
import { countOf, Lab, replayed, ScriptedProvider, textOf } from './support.ts'

describe('starting from a message', () => {
  it.each(['Teach me blockchain', 'How do Merkle proofs work?', 'explain the UTXO model', 'what is proof of work', 'Bitcoin!'])(
    'opens the blockchain course for "%s"', (m) => expect(asksForBlockchain(m)).toBe(true))
  it.each(['Teach me compilers', 'Rust lifetimes', 'building blocks of chemistry', 'supply chains'])(
    'does not for "%s"', (m) => expect(asksForBlockchain(m)).toBe(false))

  it('turns any other topic into a goal with a first question', async () => {
    const lab = new Lab()
    const before = loadGraph(lab.db).revision
    const student = await lab.start('Teach me compilers')
    const { detail } = student
    expect(detail).toMatchObject({ phase: 'placement', sessionRev: 1 })
    expect(detail.goalTitle).toMatch(/compiler/i)
    expect(detail.turns).toHaveLength(1)
    expect(detail.openProbe!.prompt.length).toBeGreaterThan(10)
    expect(detail.skillMap.nodes.length).toBeGreaterThanOrEqual(4)
    expect(detail.skillMap.nodes.every((n) => !n.projection.assessed)).toBe(true)
    expect(loadGraph(lab.db).revision).toBeGreaterThan(before)
  })

  it('can be learned to the end offline, like a curated course', async () => {
    const lab = new Lab()
    const student = await lab.start('Teach me linear algebra')
    for (let day = 0; day < 15 && student.detail.phase !== 'complete'; day++) {
      if (!student.probe) await student.send({ text: 'ready' })
      await student.run(() => 'right')
      lab.now += 86_400_000
    }
    expect(student.detail.phase).toBe('complete')
    expect(student.detail.skillMap.goal!.targets.every((t) => student.level(t.conceptId) >= t.level)).toBe(true)
  })

  it('returns to the open session instead of starting another', async () => {
    const lab = new Lab()
    const first = await lab.start('Teach me blockchain')
    const { probeId } = first.probe!
    const second = await lab.start('bitcoin again', { goalId: 'blockchain-v1' })
    expect(second.sessionId).toBe(first.sessionId)
    expect(second.probe!.probeId).toBe(probeId)
    expect(textOf(second.detail.turns.at(-1)!)).toContain('continues where you stopped')
    await expect(lab.start('x', { goalId: 'nowhere' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('creates one goal however often the same request arrives', async () => {
    const lab = new Lab({ provider: new ScriptedProvider(replayed) })
    const request = { requestId: 'one', message: 'Teach me compilers' }
    const [a, b] = await Promise.all([lab.engine.startInquiry(request), lab.engine.startInquiry(request)])
    const c = await lab.engine.startInquiry(request)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
    expect(countOf(lab.db, 'session')).toBe(1)
    expect(countOf(lab.db, 'goal')).toBe(2)
    await expect(lab.engine.startInquiry({ ...request, message: 'Teach me botany' })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('asks which concept was meant, then uses the answer on the same outline', async () => {
    let outlines = 0
    const provider = new ScriptedProvider(async (r) => {
      const draft = await replayed(r)
      if ((r.data as any).task !== 'course') return draft
      outlines++
      const [lexing, parsing] = draft.concepts
      if (outlines === 1) for (const c of [lexing, parsing]) c.aliases = ['Front end']
      else Object.assign(lexing, { key: 'front-end', title: 'Front end', aliases: [] })
      draft.edges = []
      return draft
    })
    const lab = new Lab({ provider })
    await lab.start('Teach me compilers', { resolutions: { lexing: 'new', parsing: 'new' } })
    const goals = countOf(lab.db, 'goal')
    const ask = { requestId: 'q1', message: 'Teach me more about compilers' }
    const asked = await lab.engine.startInquiry(ask)
    if (asked.kind !== 'disambiguation') throw new Error('expected a question')
    expect(countOf(lab.db, 'session')).toBe(1)
    expect(countOf(lab.db, 'goal')).toBe(goals)
    // Every unclear name is asked about at once.
    expect(asked.ambiguities.map((a) => a.key)).toEqual(['front-end', 'parsing'])
    const [choice] = asked.ambiguities
    expect(choice).toMatchObject({ key: 'front-end', term: 'Front end' })
    expect(choice!.candidates.map((c) => c.conceptId)).toEqual(['compilers/lexing', 'compilers/parsing'])
    expect(choice!.candidates.every((c) => c.definition.length > 10)).toBe(true)

    const settled = await lab.engine.startInquiry({ ...ask, requestId: 'q2', resolutions: { 'front-end': 'new', parsing: { use: 'compilers/parsing' } } })
    if (settled.kind !== 'started') throw new Error('expected a session')
    expect(outlines).toBe(2)
    expect(settled.session.skillMap.goal!.targets.map((t) => t.conceptId)).toEqual(expect.arrayContaining(['compilers/front-end', 'compilers/parsing']))
    await expect(
      lab.engine.startInquiry({ ...ask, requestId: 'q3', resolutions: { 'no-such-key': 'new' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('leaves nothing behind when the outline fails or breaks a rule', async () => {
    for (const bad of [
      () => { throw new Error('offline') },
      () => ({ topicTitle: 'x' }),
      async (r: any) => ({ ...(await replayed(r)), edges: [] as unknown[], concepts: [] }),
    ]) {
      const lab = new Lab({ provider: new ScriptedProvider(bad) })
      await expect(lab.start('Teach me compilers')).rejects.toMatchObject({ code: 'provider_failed' })
      expect(countOf(lab.db, 'goal')).toBe(1)
      expect(countOf(lab.db, 'session')).toBe(0)
    }
  })

  it('keeps an exploration short and without a final', async () => {
    const lab = new Lab()
    const student = await lab.start('Teach me botany', { mode: 'explore' })
    expect(student.detail.skillMap.goal!.targets).toHaveLength(2)
    const phases = new Set<string>()
    for (let day = 0; day < 10 && student.detail.phase !== 'complete'; day++) {
      if (!student.probe) await student.send({ text: 'ready' })
      await student.run((p) => (phases.add(p.phase), 'right'))
      lab.now += 86_400_000
    }
    expect(student.detail.phase).toBe('complete')
    expect(phases).not.toContain('final')
  })
})
