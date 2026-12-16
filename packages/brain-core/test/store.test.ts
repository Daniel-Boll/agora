import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  canonicalJson,
  loadLedger,
  openBrain,
  POLICY_V1,
  previewWrite,
  projectBrain,
  refreshState,
  SCHEMA_VERSION,
  voidEvidence,
  withWrite,
} from '../src/index.ts'
import { course, DAY, learning, Learner } from './support.ts'

let dir: string
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'agora-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const pragma = (db: DatabaseSync, name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]
const count = (db: DatabaseSync, table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!['n']

describe('database', () => {
  it('opens in WAL mode with foreign keys, strict tables and full-text search', () => {
    const db = openBrain(join(dir, 'brain.db'))
    expect([pragma(db, 'journal_mode'), pragma(db, 'foreign_keys'), pragma(db, 'recursive_triggers')]).toEqual(['wal', 1, 1])
    expect(pragma(db, 'user_version')).toBe(SCHEMA_VERSION)
    const tables = db.prepare("SELECT name, type, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%'").all()
    const plain = tables.filter((t) => t['type'] === 'table')
    expect(plain).toHaveLength(21)
    expect(plain.every((t) => t['strict'] === 1)).toBe(true)
    expect(tables.filter((t) => t['type'] === 'virtual').map((t) => t['name'])).toEqual(['concept_search'])
    db.close()
  })

  it('keeps everything across a restart and refuses a newer schema', () => {
    const path = join(dir, 'brain.db')
    const l = new Learner(course(['A']), path)
    l.reachFour('A')
    const before = l.project()
    l.db.close()
    const again = openBrain(path)
    expect(projectBrain(again, { asOf: l.now })).toEqual(before)
    again.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    again.close()
    expect(() => openBrain(path)).toThrow(/newer than this build/)
  })
})

describe('transactions', () => {
  it('roll back on any error, join when nested, and refuse async work', () => {
    const { db } = new Learner(course(['A']))
    const add = (id: string) => db.prepare('INSERT INTO goal VALUES (?, ?)').run(id, id)
    expect(() => withWrite<void>(db, () => { add('x'); withWrite<void>(db, () => void add('y')); throw new Error('stop') })).toThrow('stop')
    expect(count(db, 'goal')).toBe(1)
    expect(() => withWrite(db, (async () => void add('z')) as never)).toThrow(/synchronous/)
    expect(count(db, 'goal')).toBe(1)
    expect(db.isTransaction).toBe(false)
  })

  it('previews without writing', () => {
    const { db } = new Learner(course(['A']))
    expect(previewWrite(db, () => Number(db.prepare("INSERT INTO goal VALUES ('p', 'p')").run().changes))).toBe(1)
    expect(count(db, 'goal')).toBe(1)
  })

  it('makes a second writer wait for the lock', () => {
    const path = join(dir, 'brain.db')
    const a = openBrain(path)
    const b = openBrain(path)
    b.exec('PRAGMA busy_timeout = 0')
    withWrite<void>(a, () => expect(() => withWrite<void>(b, () => undefined)).toThrow(/locked/))
    expect(() => withWrite<void>(b, () => undefined)).not.toThrow()
    a.close()
    b.close()
  })
})

describe('the ledger refuses invalid writes', () => {
  let l: Learner
  let check: string
  beforeEach(() => {
    l = new Learner(course(['A', 'B']))
    check = l.answer('A', 'recall').eventId
    l.answer('B', 'recall')
    l.cue('A', 'taught')
    l.open(l.issue('A', 'apply'))
  })

  const row = (o: Record<string, string | number | null>) => {
    const r = {
      event_id: 'new', concept_id: 'A', ver: 1, at_ms: 1, kind: 'cue', submission_id: null, probe_id: null, voids: null,
      policy: POLICY_V1.id, payload: '{}', ...o,
    }
    return `INSERT INTO evidence_event(${Object.keys(r)}) VALUES (${Object.values(r).map((v) => (v === null ? 'NULL' : typeof v === 'number' ? v : `'${v}'`))})`
  }
  const seq = (where: string) => l.db.prepare(`SELECT * FROM evidence_event WHERE ${where}`).get() as Record<string, number & string>

  const cases: [string, () => string[], RegExp][] = [
    ['updating an event', () => ["UPDATE evidence_event SET payload = '{}'"], /append only/],
    ['deleting an event', () => ['DELETE FROM evidence_event'], /append only/],
    ['replacing an event', () => [row({ event_id: check }).replace('INSERT', 'INSERT OR REPLACE')], /append only/],
    ['a check without a submission', () => [row({ kind: 'check' })], /CHECK/],
    ['a cue that claims a submission', () => { const c = seq("kind='check'"); return [row({ submission_id: c['submission_id']!, probe_id: c['probe_id']! })] }, /CHECK|UNIQUE/],
    ['a second check for one submission', () => { const c = seq("kind='check'"); return [row({ kind: 'check', submission_id: c['submission_id']!, probe_id: c['probe_id']! })] }, /UNIQUE/],
    ['a check filed under another concept', () => [
      "INSERT INTO submission SELECT 's', id, 1, 'x', NULL, '{}', 'pending' FROM probe WHERE closed_ms IS NULL",
      row({ kind: 'check', concept_id: 'B', submission_id: 's', probe_id: String(l.db.prepare('SELECT id FROM probe WHERE closed_ms IS NULL').get()!['id']) }),
    ], /FOREIGN KEY/],
    ['an event for an unknown concept', () => [row({ concept_id: 'nope' })], /FOREIGN KEY/],
    ['a correction without a target', () => [row({ kind: 'void' })], /CHECK|invalid correction/],
    ['a correction of another concept', () => [row({ kind: 'void', voids: seq("concept_id='B'")['seq']! })], /invalid correction/],
    ['a correction of a correction', () => {
      voidEvidence(l.db, { eventId: 'v', voidsEventId: check, reason: 'grade_disputed', actor: 'me', now: l.now })
      return [row({ kind: 'void', voids: seq("kind='void'")['seq']! })]
    }, /invalid correction/],
    ['correcting one event twice', () => {
      voidEvidence(l.db, { eventId: 'v', voidsEventId: check, reason: 'grade_disputed', actor: 'me', now: l.now })
      return [row({ kind: 'void', voids: seq("kind='check'")['seq']! })]
    }, /UNIQUE/],
    ['malformed JSON', () => [row({ payload: '{' })], /CHECK/],
    ['a second open question', () => ["INSERT INTO probe SELECT 'p2', session_id, concept_id, ver, graph_rev, family, episode, 1, '{}', NULL FROM probe WHERE closed_ms IS NULL"], /UNIQUE/],
    ['two answers to one question', () => ["INSERT INTO submission SELECT 's' || id, probe_id, 1, 'x', NULL, '{}', 'done' FROM submission"], /UNIQUE/],
    ['an edge to itself', () => ["INSERT INTO edge VALUES ('A','A','hard','x')"], /CHECK/],
    ['a symmetric edge stored backwards', () => ["INSERT INTO edge VALUES ('B','A','contrast','x')"], /CHECK/],
    ['a merged concept without a redirect', () => ["UPDATE concept SET status = 'merged' WHERE id = 'A'"], /CHECK/],
    ['a level above 5', () => ["UPDATE skill_state SET level = 6, peak = 6"], /CHECK/],
    ['a peak below the level', () => ['UPDATE skill_state SET level = 3, peak = 2'], /CHECK/],
    ['a review due before it happened', () => ['UPDATE recall_state SET due_ms = last_ms'], /CHECK/],
    ['text in a number column', () => ["UPDATE skill_state SET level = 'high'"], /INTEGER column|datatype/],
  ]

  it.each(cases)('%s', (_, statements, message) => {
    const sql = statements()
    const before = loadLedger(l.db)
    for (const s of sql.slice(0, -1)) l.db.exec(s)
    expect(() => l.db.exec(sql.at(-1)!)).toThrow(message)
    expect(loadLedger(l.db)).toEqual(before)
  })
})

describe('corrections and replay', () => {
  it('removes a disputed grade and everything that rested on it, and keeps the original row', () => {
    const l = new Learner(course(['A']))
    l.answer('A', 'recall')
    const bad = l.answer('A', 'transfer')
    expect(l.state('A').level).toBe(4)
    const after = voidEvidence(l.db, { eventId: 'v', voidsEventId: bad.eventId, reason: 'grade_disputed', actor: 'curator', now: l.now })
    expect(after.concepts['A@1']).toMatchObject({ level: 0, peak: 0, transitions: [], recallState: { lapses: 0 } })
    expect(after.decisions[bad.eventId]).toMatchObject({ qualified: false, reasons: ['voided'] })
    expect(loadLedger(l.db).some((e) => e.eventId === bad.eventId)).toBe(true)
  })

  it('undoes a wrongly failed review, including its lapse and repair', () => {
    const l = new Learner(course(['A']))
    l.reachFour('A')
    l.wait(3 * DAY)
    const bad = l.answer('A', 'recall', { result: 'miss', phase: 'review' })
    expect(l.state('A')).toMatchObject({ level: 3, recallState: { lapses: 1 } })
    voidEvidence(l.db, { eventId: 'v', voidsEventId: bad.eventId, reason: 'grade_disputed', actor: 'curator', now: l.now })
    expect(l.state('A')).toMatchObject({ level: 4, repairs: [], recallState: { lapses: 0, intervalDays: 3 } })
  })

  it('still counts a voided question as seen', () => {
    const l = new Learner(course(['A']))
    const bad = l.answer('A', 'transfer', { instance: 'same' })
    voidEvidence(l.db, { eventId: 'v', voidsEventId: bad.eventId, reason: 'technical_failure', actor: 'curator', now: l.now })
    expect(l.answer('A', 'transfer', { instance: 'same' }).reasons).toEqual(['instance_already_seen'])
  })

  it('rebuilds identical state tables from the ledger alone', () => {
    const l = new Learner(course(['A', 'B'], [['A', 'B']]))
    l.reachFour('A')
    l.answer('B', 'apply', { result: 'miss', error: 'CRITICAL' })
    l.wait(3 * DAY)
    const wrong = l.answer('A', 'recall', { result: 'miss', phase: 'review' })
    voidEvidence(l.db, { eventId: 'v', voidsEventId: wrong.eventId, reason: 'grade_disputed', actor: 'curator', now: l.now })
    const tables = () => ['skill_state', 'recall_state', 'claim_state'].map((t) => l.db.prepare(`SELECT * FROM ${t} ORDER BY concept_id`).all())
    const before = tables()
    const projection = learning(l.project())
    l.db.exec('DELETE FROM skill_state; DELETE FROM recall_state; DELETE FROM claim_state;')
    expect(learning(refreshState(l.db, { asOf: l.now }))).toEqual(projection)
    expect(tables()).toEqual(before)
    expect(before.every((t) => t.length > 0)).toBe(true)
  })

  it('serializes JSON the same way whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: undefined }] })).toBe(canonicalJson({ a: [{ d: 1 }], b: 1 }))
  })
})
