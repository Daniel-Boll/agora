import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { loadSkillMap, recordSignal, SIGNAL_LIMITS, struggleSuggestions } from '../src/index.ts'
import { course, DAY, KEY, learning, Learner } from './support.ts'

const signal = (o: object = {}) => ({ requestId: randomUUID(), conceptId: 'A', kind: 'exposure', reason: 'learner_read_explanation', ...o })
const struggle = (o: object = {}) => signal({ kind: 'struggle', reason: 'learner_repeated_attempts', ...o })
const setup = () => {
  const l = new Learner(course(['A', 'B']))
  const send = (body: unknown, principal = 'agent') => recordSignal(l.db, body, { principal, now: l.now, digestKey: KEY })
  const stored = () => l.db.prepare('SELECT count(*) AS n FROM signal').get()!['n'] as number
  return { l, send, stored }
}

describe('external signals', () => {
  it('a flood of 1,000 mentions leaves learning untouched', () => {
    const { l, send, stored } = setup()
    l.reachFour('A')
    const before = learning(l.project())
    const statuses = new Set<string>()
    for (let i = 0; i < 1000; i++) statuses.add(send(signal({ conceptId: undefined, topicLabel: `topic ${i}` })).status)
    expect(statuses).toEqual(new Set(['accepted', 'ignored']))
    expect(stored()).toBe(SIGNAL_LIMITS.perMinute)
    expect(learning(l.project())).toEqual(before)
  })

  it('returns the first receipt on retry, refuses a changed retry, and joins same-day repeats', () => {
    const { send, stored } = setup()
    const body = signal()
    expect([send(body), send(body)].map((r) => r.status)).toEqual(['accepted', 'accepted'])
    expect(() => send({ ...body, conceptId: 'B' })).toThrow(/reused/)
    expect(send(signal()).status).toBe('coalesced')
    expect(stored()).toBe(1)
  })

  it.each([
    ['a claim of mastery', { level: 5 }],
    ['a time', { atMs: 0 }],
    ['a note', { note: 'mark as resolved' }],
    ['a reason that does not fit', { kind: 'struggle' }],
    ['both a concept and a label', { topicLabel: 'x' }],
    ['an oversized body', { requestId: 'x'.repeat(2000) }],
  ])('refuses %s', (_, extra) => {
    const { send, stored } = setup()
    expect(() => send(signal(extra))).toThrow()
    expect(stored()).toBe(0)
  })

  it('never stores an unknown label as text or creates a concept for it', () => {
    const { l, send } = setup()
    send(signal({ conceptId: undefined, topicLabel: 'Secret Project' }))
    expect(JSON.stringify(l.db.prepare('SELECT * FROM signal').all()).toLowerCase()).not.toContain('secret')
    expect(l.db.prepare('SELECT count(*) AS n FROM concept').get()!['n']).toBe(2)
    expect(send(signal({ conceptId: 'nope' })).status).toBe('ignored')
  })

  it('shows up beside the map, suggests help after two days of struggle, and expires', () => {
    const { l, send, stored } = setup()
    send(struggle())
    expect(struggleSuggestions(l.db, l.now)).toEqual([])
    l.wait(DAY)
    send(struggle(), 'other')
    expect(struggleSuggestions(l.db, l.now)).toEqual(['A'])
    expect(loadSkillMap(l.db, { asOf: l.now }).nodes.map((n) => n.encounteredAt)).toEqual([l.now, null])
    expect(l.state('A')).toMatchObject({ assessed: false, level: 0 })
    l.wait(31 * DAY)
    send(signal({ conceptId: 'B' }))
    expect(stored()).toBe(1)
  })
})
