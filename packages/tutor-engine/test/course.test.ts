import { describe, expect, it } from 'vitest'
import { loadGraph, loadLedger, openBrain, projectBrain, voidEvidence } from '@agora/brain-core'
import { CONCEPT_IDS } from '@agora/domain-blockchain'
import { DAY, Lab, Student, T0, textOf, type Skill } from './support.ts'

/** Repeats a day's session until the course is complete. */
async function study(student: Student, skill: () => Skill, days = 40, perDay = 14): Promise<string[]> {
  const phases: string[] = []
  for (let day = 0; day < days && student.detail.phase !== 'complete'; day++) {
    if (!student.probe) await student.send({ text: 'ready' })
    let n = 0
    await student.run((p) => (phases.push(p.phase), skill()), () => n++ >= perDay)
    if (student.detail.phase !== 'complete') student.lab.now += DAY
  }
  return phases
}

const dice = (seed: number) => {
  let x = seed * 7919
  return () => (x = (x * 48271) % 2147483647) / 2147483647
}

describe('a whole course', () => {
  it('takes an expert from placement to a mixed final in three days', async () => {
    const student = await new Lab().start()
    const phases = await study(student, () => 'right')
    expect(student.lab.now - T0).toBeLessThan(4 * DAY)
    expect(phases.indexOf('final')).toBeGreaterThan(phases.indexOf('teaching'))
    expect(phases.filter((p) => p === 'final')).toHaveLength(6)
    const last = student.detail.turns.at(-1)!
    expect(last.mood).toBe('breakthrough')
    expect(textOf(last)).toContain('Course complete')
    for (const id of Object.values(CONCEPT_IDS)) expect(student.level(id)).toBeGreaterThanOrEqual(4)
  })

  it.each([1, 2, 3, 4])('takes an uneven learner to the end (run %i)', async (seed) => {
    const roll = dice(seed)
    const student = await new Lab().start()
    let answers = 0
    await study(student, () => (roll() < Math.min(0.95, 0.2 + answers++ * 0.01) ? 'right' : roll() < 0.3 ? 'blank' : 'wrong'))
    expect(student.detail.phase).toBe('complete')
    // The projection is a function of the ledger alone.
    const asOf = student.lab.now
    expect(projectBrain(student.lab.db, { asOf }).concepts).toEqual(projectBrain(student.lab.db, { asOf }).concepts)
  })

  it('reviews after weeks away, drops a lapsed skill, repairs it and honors a correction', async () => {
    const lab = new Lab()
    const student = await lab.start()
    await study(student, () => 'right')

    lab.now += 120 * DAY
    const back = await lab.start('blockchain')
    expect(back.sessionId).toBe(student.sessionId)
    const asked = back.probe!
    expect(asked).toMatchObject({ phase: 'review' })
    const was = back.level(asked.conceptId)
    await back.answer('wrong')
    expect(back.level(asked.conceptId)).toBeLessThan(was)
    const node = () => back.detail.skillMap.nodes.find((n) => n.concept.id === asked.conceptId)!
    expect(node().projection.repairs.length).toBeGreaterThan(0)
    const lapse = loadLedger(lab.db).findLast((e) => e.payload.kind === 'check')!

    // A learner who disputes the grade gets the level back, and the record keeps both events.
    const total = loadLedger(lab.db).length
    await lab.engine.exclusive((now) =>
      voidEvidence(lab.db, { eventId: 'void_1', voidsEventId: lapse.eventId, reason: 'grade_disputed', actor: 'learner', now }),
    )
    expect(back.level(asked.conceptId)).toBe(was)
    expect(node().projection.repairs).toEqual([])
    expect(loadLedger(lab.db)).toHaveLength(total + 1)
  })

  it('repairs a lapse with new work on later days', async () => {
    const lab = new Lab()
    await study(await lab.start(), () => 'right')
    lab.now += 120 * DAY
    const back = await lab.start('blockchain')
    const { conceptId } = back.probe!
    const was = back.level(conceptId)
    const node = () => back.detail.skillMap.nodes.find((n) => n.concept.id === conceptId)!
    const repairs = () => node().projection.repairs.filter((r) => r.remaining.length > 0)
    await back.answer('wrong')
    expect(back.level(conceptId)).toBeLessThan(was)
    expect(repairs()).not.toEqual([])
    // The same day's retries sit in a helped episode, so they cannot repair it.
    await back.answer('wrong')
    await back.answer('right')
    expect(repairs()).not.toEqual([])
    for (let day = 0; day < 12 && back.detail.phase !== 'complete'; day++) {
      if (!back.probe) await back.send({ text: 'ready' })
      await back.run(() => 'right')
      lab.now += DAY
    }
    expect(repairs()).toEqual([])
    expect(back.level(conceptId)).toBe(was)
  })

  it('resumes the same conversation on another engine over the same database', async () => {
    const db = openBrain(':memory:')
    const student = await new Lab({ db }).start()
    await student.run(() => 'right', () => student.detail.phase !== 'placement')
    const later = new Student(new Lab({ db, start: student.lab.now }), student.sessionId)
    expect(later.detail).toEqual(student.detail)
    expect(loadGraph(db).revision).toBe(student.detail.skillMap.graphRevision)
    await later.answer('right')
  })
})
