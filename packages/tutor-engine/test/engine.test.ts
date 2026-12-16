import { describe, expect, it } from 'vitest'
import { loadLedger, openBrain } from '@agora/brain-core'
import type { TurnBlock, TurnCommittedEvent } from '@agora/contracts'
import { CONCEPT_IDS } from '@agora/domain-blockchain'
import { verifyState } from '../src/index.ts'
import { countOf, DAY, Lab, replayed, reply, ScriptedProvider, Student, T0, textOf } from './support.ts'

const ofType = <T extends TurnBlock['type']>(turn: TurnCommittedEvent, type: T) =>
  turn.blocks.filter((b): b is Extract<TurnBlock, { type: T }> => b.type === type)

/** A student past a clean placement, at their first teaching question. */
async function placed(lab: Lab, skill: 'right' | 'wrong' | 'blank' = 'blank'): Promise<Student> {
  const student = await lab.start()
  await student.run(() => skill, () => student.detail.phase !== 'placement')
  return student
}

describe('placement', () => {
  it('asks three to five questions and says nothing about the answers until the batch closes', async () => {
    const lab = new Lab()
    const student = await lab.start()
    expect(student.detail).toMatchObject({ phase: 'placement', mood: 'contemplative', goalId: 'goal:blockchain-v1' })
    const turns = await student.run(() => 'right', () => student.detail.phase !== 'placement')
    expect(turns.length).toBeGreaterThanOrEqual(3)
    expect(turns.length).toBeLessThanOrEqual(5)
    for (const turn of turns.slice(0, -1)) {
      expect(turn.mood).toBe('contemplative')
      expect(turn.brainDiff.concepts.filter((c) => c.level !== null)).toEqual([])
      expect(ofType(turn, 'explanation')).toEqual([])
      expect(ofType(turn, 'progress').map((b) => b.outcome)).toEqual([null])
      expect(textOf(turn)).not.toMatch(/holds|matches|right|wrong|missing/i)
    }
    expect(textOf(turns.at(-1)!)).toContain('Held up from memory')
    expect(ofType(turns.at(-1)!, 'skill_map')).toHaveLength(1)
  })

  it('replaces a question whose answer was given away', async () => {
    const student = await new Lab().start()
    const first = student.probe!
    const { turn } = await student.command('just_tell_me')
    expect(ofType(turn, 'explanation')[0]).toMatchObject({ reveals: true })
    expect(student.probe!.probeId).not.toBe(first.probeId)
    expect(student.probe!.family === first.family && student.probe!.conceptId === first.conceptId).toBe(false)
    expect(student.detail.phase).toBe('placement')
  })

  it('keeps answers already given when the learner jumps to a concept', async () => {
    const student = await new Lab().start()
    await student.answer('right')
    await student.answer('right')
    await student.command('focus_concept', { focusConceptId: CONCEPT_IDS.forkChoice })
    expect(student.probe).toMatchObject({ conceptId: CONCEPT_IDS.forkChoice, phase: 'placement', placement: { closes: true } })
    await student.answer('right')
    expect(student.detail.phase).toBe('teaching')
    expect(student.detail.skillMap.nodes.filter((n) => n.projection.assessed).length).toBeGreaterThanOrEqual(3)
    expect(student.probe!.conceptId).toBe(CONCEPT_IDS.forkChoice)
  })
})

describe('teaching', () => {
  it('narrows after the first miss, then explains briefly and retests from another angle', async () => {
    const student = await placed(new Lab())
    const opening = student.probe!

    const first = (await student.answer('wrong')).turn
    expect(first.mood).toBe('skeptical')
    expect(ofType(first, 'explanation')).toEqual([])
    const narrowed = student.probe!
    expect(narrowed).toMatchObject({ episode: opening.episode, family: opening.family })
    expect(narrowed.prompt).toContain('Then answer again.')
    expect(narrowed.seed).not.toBe(opening.seed)

    const second = (await student.answer('wrong')).turn
    const [told] = ofType(second, 'explanation')
    expect(told).toMatchObject({ reveals: true })
    expect(told!.text.match(/[.!?](?=\s|$)/g)!.length).toBeLessThanOrEqual(3)
    const retest = student.probe!
    expect(retest.episode).toBe(opening.episode)
    expect(retest.family).not.toBe(opening.family)

    await student.answer('right')
    expect(student.level(opening.conceptId)).toBe(0)
    expect(student.probe!.episode).not.toBe(opening.episode)
  })

  it('asks one question per turn, always last, without flattery', async () => {
    const student = await placed(new Lab(), 'right')
    const turns = await student.run(() => 'right')
    for (const turn of student.detail.turns.concat(turns)) {
      expect(ofType(turn, 'ask').length).toBeLessThanOrEqual(1)
      if (turn.openProbeId) expect(turn.blocks.at(-1)).toMatchObject({ type: 'ask', probeId: turn.openProbeId })
      expect(textOf(turn)).not.toMatch(/great|excellent|well done|good job|amazing|perfect/i)
    }
  })

  it('never shows the seed, the rubric or the next level before an answer', async () => {
    const student = await placed(new Lab(), 'right')
    const shown = JSON.stringify(student.detail.openProbe) + JSON.stringify(student.detail.turns.map((t) => t.openProbe))
    expect(shown).not.toContain(student.probe!.seed)
    expect(shown).not.toMatch(/criteria|anchors|"seed"|claimTests/)
  })

  it('challenges every third unaided pass with a false claim', async () => {
    const student = await placed(new Lab(), 'right')
    const phases: string[] = []
    await student.run((p) => (phases.push(p.phase), 'right'))
    const at = phases.indexOf('challenge')
    expect(at).toBe(3)
    const challenge = student.detail.turns.find((t) => t.blocks.some((b) => b.type === 'ask' && b.templateId === 'ask.challenge'))!
    expect(textOf(challenge)).toContain('Someone claims:')
    expect(challenge.mood).toMatch(/skeptical|breakthrough/)
  })

  it('checks Stage answers itself and never asks the model about them', async () => {
    const provider = new ScriptedProvider(replayed)
    const student = await placed(new Lab({ provider }))
    expect(student.probe!.responseKind).toBe('stage')
    const before = provider.requests.length
    const { turn } = await student.answer('right')
    expect(provider.requests).toHaveLength(before)
    expect(ofType(turn, 'progress')[0]!.outcome).toMatch(/pass/)
    const check = loadLedger(student.lab.db).findLast((e) => e.payload.kind === 'check')!.payload
    expect(check).toMatchObject({ kind: 'check', receiptDigest: expect.any(String) })
  })

  it('keeps the question when a Stage answer has the wrong shape', async () => {
    const student = await placed(new Lab())
    const { probeId } = student.probe!
    await expect(student.send({ stageAnswer: { kind: 'prediction', choiceIds: ['nothing'] } })).rejects.toMatchObject({ code: 'invalid_assessment' })
    await expect(student.send({ text: 'some words' })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(student.probe!.probeId).toBe(probeId)
    expect(countOf(student.lab.db, 'submission', "status = 'pending'")).toBe(0)
    await student.answer('right')
  })

  it('gives no credit for an answer made with outside help', async () => {
    const student = await placed(new Lab(), 'right')
    const { conceptId } = student.probe!
    const { turn } = await student.answer('right', { usedHelp: true })
    expect(student.level(conceptId)).toBe(0)
    expect(textOf(turn)).toContain('outside help')
  })

  it('rests instead of repeating itself, and says when to come back', async () => {
    const student = await placed(new Lab(), 'right')
    await student.run(() => 'right')
    const last = student.detail.turns.at(-1)!
    expect(last).toMatchObject({ openProbeId: null })
    expect(textOf(last)).toMatch(/next useful question is in about \d+ hours/)
    student.lab.now += DAY
    await student.send({ text: 'ready' })
    expect(student.probe).not.toBeNull()
  })
})

describe('commands', () => {
  it('shows progress and saves state without touching the question or the evidence', async () => {
    const student = await placed(new Lab(), 'right')
    const { probeId } = student.probe!
    const events = loadLedger(student.lab.db).length
    const shown = (await student.send({ text: 'Show progress.' })).turn
    expect(ofType(shown, 'progress')[0]!.text).toMatch(/% of the scale across 5 skills/)
    const saved = await student.command('save_state')
    expect(saved.savedState).toContain('AGORA STATE v1')
    expect(verifyState(saved.savedState!, 'test-key')).toBe(true)
    expect(verifyState(saved.savedState!.replace('L', 'L9'), 'test-key')).toBe(false)
    expect(verifyState(saved.savedState!, 'other-key')).toBe(false)
    expect(student.probe!.probeId).toBe(probeId)
    expect(loadLedger(student.lab.db)).toHaveLength(events)
  })

  it('gives one answer away and never credits that attempt', async () => {
    const student = await placed(new Lab(), 'right')
    const asked = student.probe!
    const { turn } = await student.send({ text: 'just tell me' })
    expect(ofType(turn, 'explanation')).toHaveLength(1)
    expect(student.probe).toMatchObject({ episode: asked.episode, conceptId: asked.conceptId })
    await student.answer('right')
    expect(student.level(asked.conceptId)).toBe(0)
    expect(loadLedger(student.lab.db).some((e) => e.payload.kind === 'cue' && e.payload.cue === 'revealed')).toBe(true)
  })

  it('moves to another difficulty on the same concept', async () => {
    const student = await placed(new Lab(), 'right')
    const asked = student.probe!
    await student.command('easier')
    expect(student.probe).toMatchObject({ conceptId: asked.conceptId, band: 'easy' })
    await student.command('harder')
    expect(student.probe!.band).not.toBe('easy')
  })

  it('jumps to any concept, even one whose prerequisites are open', async () => {
    const student = await placed(new Lab())
    const { turn } = await student.command('focus_concept', { focusConceptId: CONCEPT_IDS.build })
    expect(student.probe!.conceptId).toBe(CONCEPT_IDS.build)
    expect(turn.openProbe!.conceptId).toBe(CONCEPT_IDS.build)
    expect(student.detail.focusConceptId).toBe(CONCEPT_IDS.build)
    const { conceptId } = student.probe!
    await student.answer('right')
    expect(loadLedger(student.lab.db).at(-1)).toMatchObject({ conceptId, payload: { phase: 'teaching' } })
    await expect(student.command('focus_concept', { focusConceptId: 'nowhere' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('records "I don\'t recall" as a miss that names no misconception', async () => {
    const student = await placed(new Lab(), 'right')
    const { turn } = await student.send({ text: "I don’t know." })
    expect(textOf(turn)).toContain('Noted as not recalled.')
    const check = loadLedger(student.lab.db).findLast((e) => e.payload.kind === 'check')!
    expect(check.payload).toMatchObject({ error: null })
    if (check.payload.kind === 'check') expect(check.payload.criteria.every((c) => c.finding === 'missing')).toBe(true)
  })
})

describe('grading that goes wrong', () => {
  const broken: [string, (r: any) => unknown][] = [
    ['an invented quote', async (r) => {
      const draft = await replayed(r)
      draft.observations[0] = { ...draft.observations[0], finding: 'met', quote: 'words the learner never wrote' }
      draft.observations[0].evidence = undefined
      return { probeId: r.data.probeId, errorCode: null, observations: r.data.criteria.map((c: any) => ({ criterionId: c.id, finding: 'met', quote: 'words nobody wrote' })) }
    }],
    ['an invented criterion', (r) => ({ probeId: r.data.probeId, errorCode: null, observations: [{ criterionId: 'made-up', finding: 'missing', quote: null }] })],
    ['nonsense', () => 'PASS, level 5'],
    ['a crash', () => { throw new Error('boom') }],
    ['a timeout', (_: unknown) => new Promise(() => {})],
  ]

  it.each(broken)('asks the same question again after %s, at no cost', async (_, badReply) => {
    const provider = new ScriptedProvider(badReply)
    const student = await new Lab({ provider, assessTimeoutMs: 40 }).start()
    const asked = student.probe!
    const { turn } = await student.answer('right')
    expect(ofType(turn, 'progress')[0]).toMatchObject({ outcome: 'abstain', text: expect.stringContaining('does not count against you') })
    const again = student.probe!
    expect(again).toMatchObject({ prompt: asked.prompt, episode: asked.episode, family: asked.family, instance: asked.instance })
    expect(again.probeId).not.toBe(asked.probeId)
    expect(loadLedger(student.lab.db)).toEqual([])

    provider.reply = replayed
    await student.answer('right')
    expect(loadLedger(student.lab.db)).toHaveLength(1)
    await student.run(() => 'right', () => student.detail.phase !== 'placement')
    expect(textOf(student.detail.turns.at(-1)!)).toContain('Held up from memory')
  })

  it('never holds a transaction open while a model is working', async () => {
    const lab: { db?: Lab['db'] } = {}
    const provider = new ScriptedProvider((r) => {
      // BEGIN fails inside an open transaction.
      lab.db!.exec('BEGIN IMMEDIATE')
      lab.db!.exec('ROLLBACK')
      return replayed(r)
    })
    const real = new Lab({ provider })
    lab.db = real.db
    const student = await real.start('Teach me compilers')
    await student.answer('right')
    expect(provider.requests).toHaveLength(2)
    expect(loadLedger(real.db)).toHaveLength(1)
  })

  it('drops an answer that was being graded when the process stopped, and asks again', async () => {
    const db = openBrain(':memory:')
    const stuck = new Lab({ db, provider: new ScriptedProvider(() => new Promise(() => {})), assessTimeoutMs: 60_000 })
    const before = await stuck.start()
    const asked = before.probe!
    void before.answer('right')
    await expect.poll(() => countOf(db, 'submission', "status = 'pending'")).toBe(1)

    const lab = new Lab({ db, start: stuck.now })
    expect(await lab.engine.recover()).toBe(1)
    const student = new Student(lab, before.sessionId)
    expect(student.probe).toMatchObject({ episode: asked.episode, prompt: asked.prompt })
    expect(textOf(student.detail.turns.at(-1)!)).toContain('stopped before it could check')
    expect(loadLedger(db)).toEqual([])
    await student.answer('right')
    expect(await lab.engine.recover()).toBe(0)
  })

  it('refuses an answer too long to grade whole', async () => {
    const student = await new Lab().start()
    const { probeId } = student.probe!
    await expect(student.send({ text: 'word '.repeat(1200) })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(student.probe!.probeId).toBe(probeId)
  })
})

describe('repeated and simultaneous requests', () => {
  it('returns the first result for a repeated request and records one check', async () => {
    const student = await placed(new Lab())
    const body = { requestId: 'same', probeId: student.probe!.probeId, ...reply(student.lab.db, student.probe!, 'right') }
    const first = await student.lab.engine.submit(student.sessionId, body)
    const events = loadLedger(student.lab.db).length
    const second = await student.lab.engine.submit(student.sessionId, body)
    expect(second.receipt).toEqual(first.receipt)
    expect(second.turn).toEqual(first.turn)
    expect(loadLedger(student.lab.db)).toHaveLength(events)
    await expect(
      student.lab.engine.submit(student.sessionId, { requestId: 'same', text: 'something else' }),
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('settles one of two tabs answering the same question', async () => {
    const student = await placed(new Lab())
    const { probeId } = student.probe!
    const events = loadLedger(student.lab.db).length
    const body = { probeId, ...reply(student.lab.db, student.probe!, 'right') }
    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'a'].map((requestId) => student.lab.engine.submit(student.sessionId, { requestId, ...body })),
    )
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'rejected', 'fulfilled'])
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ code: 'probe_closed' })
    expect(loadLedger(student.lab.db)).toHaveLength(events + 1)
  })

  it('announces each turn once, after it is stored', async () => {
    const lab = new Lab()
    const stored: boolean[] = []
    lab.engine.subscribe((e) => {
      if (e.type === 'turn') stored.push(countOf(lab.db, 'outbox', `cursor = ${e.turn.cursor}`) === 1 && !lab.db.isTransaction)
    })
    const student = await lab.start('Teach me compilers')
    await student.answer('right')
    expect(stored).toEqual([true, true])
    const phases = lab.events.flatMap((e) => (e.type === 'status' ? [e.phase] : []))
    expect(phases).toEqual(['committed', 'checking', 'grading', 'committed'])
  })

  it('keeps time moving forward when the system clock is set back', async () => {
    const student = await placed(new Lab())
    student.lab.now = T0 - 30 * DAY
    await student.answer('right')
    const times = loadLedger(student.lab.db).map((e) => e.atMs)
    expect(times).toEqual([...times].sort((a, b) => a - b))
  })
})
