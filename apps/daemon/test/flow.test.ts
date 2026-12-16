import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadLedger } from '@agora/brain-core'
import { CONCEPT_IDS } from '@agora/domain-blockchain'
import { countOf, DAY, replayed, reply, ScriptedProvider, textOf } from '../../../packages/tutor-engine/test/support.ts'
import * as S from '../src/schemas.ts'
import { HttpLab, HttpStudent } from './support.ts'

const concept = (lab: HttpLab, id: string) => lab.get(`/api/brain/concepts/${encodeURIComponent(id)}`, S.ConceptDetail)

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Answers correctly day after day until the course is complete. */
async function finish(student: HttpStudent): Promise<void> {
  for (let day = 0; day < 12; day++) {
    if (!student.probe) await student.submit({ text: 'ready' })
    await student.run(() => 'right')
    if ((await student.detail()).phase === 'complete') return
    student.lab.now += DAY
  }
  throw new Error('the course did not finish')
}

describe('the Brain before any session', () => {
  it('already holds the blockchain course, with nothing assessed', async () => {
    const lab = new HttpLab()
    const overview = await lab.get('/api/brain/overview', S.Overview)
    expect(overview).toMatchObject({ dueCount: 0, sessions: [], activeProvider: 'replay' })
    expect(overview.goals).toEqual([{ id: 'goal:blockchain-v1', title: expect.any(String), targetCount: 5, metCount: 0 }])
    const atlas = await lab.get('/api/brain/atlas?goalId=blockchain-v1', S.Atlas)
    expect(atlas.activeGoalId).toBe('goal:blockchain-v1')
    expect(atlas.concepts.map((c) => c.id).sort()).toEqual(Object.values(CONCEPT_IDS).sort())
    expect(atlas.concepts.every((c) => c.isGoalTarget && !c.projection.assessed && c.topicIds.length > 0)).toBe(true)
    expect(atlas.frontier).toMatchObject({ targetsMet: false, reviewQueueIds: [], repairQueueIds: [] })
    expect(atlas.frontier.frontierConceptIds).toContain(CONCEPT_IDS.hash)
    expect(atlas.edges.length).toBeGreaterThan(3)
    const build = await concept(lab, CONCEPT_IDS.build)
    expect(build.prerequisites.length).toBeGreaterThan(0)
    expect(build.evidence).toEqual([])
  })
})

describe('a novice', () => {
  it('goes from placement through teaching to a first promotion', async () => {
    const lab = await new HttpLab().pair()
    const student = await lab.start('Teach me blockchain from first principles')
    expect(await student.detail()).toMatchObject({ phase: 'placement', mood: 'contemplative', goalId: 'goal:blockchain-v1' })
    const placement = await student.run(() => 'blank', (p) => p.phase !== 'placement')
    expect(placement.length).toBeGreaterThanOrEqual(3)
    expect(placement.length).toBeLessThanOrEqual(5)
    expect((await student.detail()).phase).toBe('teaching')

    // Two misses on a Stage: first a narrower question, then a short explanation and another angle.
    const asked = student.probe!
    expect(asked.responseKind).toBe('stage')
    const first = await student.answer('wrong')
    expect(first.turn.mood).toBe('skeptical')
    expect(first.turn.blocks.some((b) => b.type === 'explanation')).toBe(false)
    const second = await student.answer('wrong')
    expect(second.turn.blocks.find((b) => b.type === 'explanation')).toMatchObject({ reveals: true })
    expect(student.probe!.family).not.toBe(asked.family)

    let level = 0
    const moods = new Set<string>()
    for (let day = 0; day < 4 && level === 0; day++) {
      if (!student.probe) await student.submit({ text: 'ready' })
      for (const turn of await student.run(() => 'right')) moods.add(turn.mood)
      level = (await concept(lab, asked.conceptId)).projection.level
      lab.now += DAY
    }
    expect(level).toBeGreaterThan(0)
    expect(moods).toContain('breakthrough')
    const { evidence, projection } = await concept(lab, asked.conceptId)
    expect(projection.transitions[0]).toMatchObject({ reason: 'promotion', from: 0 })
    expect(evidence.map((e) => e.kind)).toEqual(expect.arrayContaining(['check', 'cue']))
    expect(evidence.map((e) => e.seq)).toEqual(evidence.map((e) => e.seq).sort((a, b) => a - b))
  })
})

describe('an expert', () => {
  it('works the Stages, finishes, lapses after months, disputes and repairs, and finds it all after a restart', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'agora-daemon-'))
    folders.push(folder)
    const dbPath = join(folder, 'nested', 'brain.sqlite')
    let lab = await new HttpLab({ dbPath }).pair()
    const student = await lab.start('blockchain')
    await student.run(() => 'right', (p) => p.phase !== 'placement')

    // Each graded family of every kind of Stage is checked by the server from the stored seed.
    const kinds = new Set<string>()
    for (const id of [CONCEPT_IDS.hash, CONCEPT_IDS.merkle, CONCEPT_IDS.transactions, CONCEPT_IDS.forkChoice, CONCEPT_IDS.build]) {
      await student.submit({ command: 'focus_concept', focusConceptId: id })
      for (let i = 0; i < 4 && student.probe!.responseKind !== 'stage'; i++) await student.submit({ command: 'harder' })
      expect(student.probe!.responseKind).toBe('stage')
      const block = (await student.detail()).turns.at(-1)!.blocks.find((b) => b.type === 'stage')
      if (block?.type !== 'stage') throw new Error('expected a Stage')
      kinds.add(block.artifact.kind)
      expect(await student.act(block.mount, { kind: block.artifact.kind, action: { op: 'reset', data: {} } })).toMatchObject({ ok: true, n: 1 })
      lab.now += 2000
      expect((await student.act(block.mount, { kind: block.artifact.kind, action: { op: 'reset', data: {} } })).n).toBe(2)
      const { probeId } = student.probe!
      const { turn } = await student.answer('right')
      const outcome = turn.blocks.find((b) => b.type === 'progress')
      expect(outcome).toMatchObject({ outcome: expect.stringMatching(/pass/) })
      // The answered Stage takes no more actions.
      const late = await lab.post(`${student.path}/actions`, { probeId, mount: block.mount, action: { kind: block.artifact.kind, action: { op: 'reset', data: {} } } })
      expect(late.status).toBe(409)
    }
    expect(kinds.size).toBeGreaterThanOrEqual(4)

    await finish(student)
    const done = await lab.get('/api/brain/overview', S.Overview)
    expect(done.goals[0]).toMatchObject({ targetCount: 5, metCount: 5 })
    expect((await lab.get('/api/brain/atlas', S.Atlas)).frontier.targetsMet).toBe(true)

    // Months later the same session opens on a review, and a miss costs a level.
    lab.now += 120 * DAY
    expect((await lab.post('/api/inquiries', { requestId: 'expired', message: 'blockchain' })).status).toBe(401)
    await lab.pair()
    expect((await lab.get('/api/brain/overview', S.Overview)).dueCount).toBeGreaterThan(0)
    const back = await lab.start('blockchain')
    expect(back.sessionId).toBe(student.sessionId)
    const { conceptId } = back.probe!
    const before = (await concept(lab, conceptId)).projection.level
    await back.answer('wrong')
    const lapsed = await concept(lab, conceptId)
    expect(lapsed.projection.level).toBeLessThan(before)
    expect((await lab.get('/api/brain/atlas', S.Atlas)).frontier.repairQueueIds).toContain(conceptId)

    // Disputing the grade restores the level. The miss stays on record.
    const miss = lapsed.evidence.findLast((e) => e.kind === 'check')!
    const voided = await lab.send(`/api/brain/evidence/${encodeURIComponent(miss.eventId)}/void`, { reason: 'I misclicked, sorry' }, S.VoidResult)
    expect(voided).toMatchObject({ ok: true, conceptId, projection: { level: before, repairs: [] } })
    const after = await concept(lab, conceptId)
    expect(after.evidence).toHaveLength(lapsed.evidence.length + 1)
    expect(after.evidence.find((e) => e.eventId === miss.eventId)).toMatchObject({ voided: true })
    expect(after.evidence.at(-1)).toMatchObject({ kind: 'void', summary: expect.stringContaining('I misclicked, sorry') })
    expect(after.projection).toEqual(voided.projection)
    const again = await lab.post(`/api/brain/evidence/${encodeURIComponent(miss.eventId)}/void`, { reason: 'again' })
    expect(again.status).toBe(409)
    const ofVoid = await lab.post(`/api/brain/evidence/${encodeURIComponent(after.evidence.at(-1)!.eventId)}/void`, { reason: 'undo' })
    expect(ofVoid.status).toBe(409)
    expect((await lab.post('/api/brain/evidence/none/void', { reason: 'x' })).status).toBe(404)

    // Another lapse, left to stand this time, is repaired by new work.
    await back.run(() => 'right')
    lab.now += 200 * DAY
    await lab.pair()
    if (!back.probe) await back.submit({ text: 'ready' })
    const weak = back.probe!.conceptId
    await back.answer('wrong')
    const open = async () => (await concept(lab, weak)).projection.repairs.filter((r) => r.remaining.length > 0)
    expect(await open()).not.toEqual([])
    for (let day = 0; day < 12 && (await open()).length > 0; day++) {
      if (!back.probe) await back.submit({ text: 'ready' })
      await back.run(() => 'right')
      lab.now += DAY
    }
    expect(await open()).toEqual([])
    // Back at the goal's level. Anything above it has to be earned again.
    expect((await concept(lab, weak)).projection.level).toBeGreaterThanOrEqual(4)

    // A new process sees the same Brain, keeps the browser paired and goes on.
    const read = async () => [await back.detail(), await lab.get('/api/brain/atlas', S.Atlas), await concept(lab, weak)]
    const stored = await read()
    const { cookie, csrf, now } = lab
    await lab.daemon.close()
    expect(statSync(dbPath).mode & 0o077).toBe(0)
    expect(statSync(`${dbPath}.local.json`).mode & 0o077).toBe(0)
    const reopened = new HttpLab({ dbPath, start: now })
    Object.assign(reopened, { cookie, csrf })
    lab = reopened
    const resumed = new HttpStudent(lab, back.sessionId)
    expect([await resumed.detail(), await lab.get('/api/brain/atlas', S.Atlas), await concept(lab, weak)]).toEqual(stored)
    expect((await lab.post('/api/providers/select', { providerId: 'replay' })).status).toBe(200)
    expect((await lab.start('blockchain')).sessionId).toBe(back.sessionId)
    await lab.daemon.close()
  }, 60_000)
})

describe('any other topic', () => {
  it('turns "Teach me compilers" into a goal, concepts and a first question', async () => {
    const lab = await new HttpLab().pair()
    const before = await lab.get('/api/brain/atlas', S.Atlas)
    const student = await lab.start('Teach me compilers')
    const detail = await student.detail()
    expect(detail).toMatchObject({ phase: 'placement', sessionRev: 1 })
    expect(detail.goalTitle).toMatch(/compiler/i)
    expect(detail.turns).toHaveLength(1)
    expect(detail.openProbe!.prompt).not.toBe('')

    const atlas = await lab.get('/api/brain/atlas', S.Atlas)
    expect(atlas.graphRevision).toBeGreaterThan(before.graphRevision)
    expect(atlas.activeGoalId).toBe(detail.goalId)
    expect(atlas.goals).toHaveLength(2)
    expect(atlas.concepts.filter((c) => c.isGoalTarget).length).toBeGreaterThanOrEqual(4)
    expect(atlas.concepts.length).toBe(before.concepts.length + atlas.concepts.filter((c) => c.scope === 'compilers').length)

    // These ids contain a slash. Both ways of writing them work.
    const { conceptId } = detail.openProbe!
    expect(conceptId).toContain('/')
    expect(await lab.get(`/api/brain/concepts/${conceptId}`, S.ConceptDetail)).toEqual(await concept(lab, conceptId))

    await student.run(() => 'right', (p) => p.phase !== 'placement')
    expect((await student.detail()).phase).toBe('teaching')
    const { sessions } = await lab.get('/api/sessions', S.SessionList)
    expect(sessions).toMatchObject([{ id: student.sessionId, goalId: detail.goalId, phase: 'teaching' }])
  })

  it('passes an unclear name back as a question, then uses the answer', async () => {
    let outlines = 0
    const model = new ScriptedProvider(async (r) => {
      const draft = await replayed(r)
      if ((r.data as { task?: string }).task !== 'course') return draft
      const [lexing, parsing] = draft.concepts
      if (++outlines === 1) for (const c of [lexing, parsing]) c.aliases = ['Front end']
      else Object.assign(lexing, { key: 'front-end', title: 'Front end', aliases: [] })
      draft.edges = []
      return draft
    })
    const lab = await new HttpLab({ model }).pair()
    await lab.start('Teach me compilers', { resolutions: { lexing: 'new', parsing: 'new' } })
    const ask = { message: 'Teach me more about compilers' }
    const asked = await lab.send('/api/inquiries', { requestId: 'q1', ...ask }, S.InquiryResult)
    if (asked.kind !== 'disambiguation') throw new Error('expected a question')
    expect(asked.ambiguities[0]).toMatchObject({ key: 'front-end', term: 'Front end' })
    const resolutions = Object.fromEntries(asked.ambiguities.map((a) => [a.key, a.key === 'front-end' ? 'new' : { use: a.candidates[0]!.conceptId }]))
    expect((await lab.send('/api/inquiries', { requestId: 'q2', ...ask, resolutions }, S.InquiryResult)).kind).toBe('started')
  })

  it('says so when the model cannot outline a topic', async () => {
    const lab = await new HttpLab({ model: new ScriptedProvider(() => { throw new Error('offline') }) }).pair()
    const res = await lab.post('/api/inquiries', { requestId: 'a', message: 'Teach me compilers' })
    expect(res.status).toBe(503)
    expect(S.ErrorBody.parse(await res.json()).error.code).toBe('provider_failed')
  })
})

describe('commands', () => {
  it('runs each one', async () => {
    const lab = await new HttpLab().pair()
    const student = await lab.start('blockchain')
    await student.run(() => 'right', (p) => p.phase !== 'placement')
    const { probeId } = student.probe!
    const progress = await student.submit({ command: 'show_progress' })
    expect(progress.turn.openProbeId).toBe(probeId)
    const saved = await student.submit({ command: 'save_state' })
    expect(saved.savedState).toContain('AGORA STATE v1')
    await student.submit({ command: 'easier' })
    expect(student.probe!.band).toBe('easy')
    await student.submit({ command: 'harder' })
    expect((await student.submit({ command: 'just_tell_me' })).turn.blocks.some((b) => b.type === 'explanation')).toBe(true)
    expect(textOf((await student.submit({ command: 'i_dont_recall' })).turn)).toContain('Noted as not recalled.')
    await student.submit({ command: 'focus_concept', focusConceptId: CONCEPT_IDS.merkle })
    const detail = await student.detail()
    expect(detail.focusConceptId).toBe(CONCEPT_IDS.merkle)
    expect(Object.values(detail.learnerMessages).flatMap((m) => m.command ?? [])).toEqual(
      expect.arrayContaining(['show_progress', 'save_state', 'easier', 'harder', 'just_tell_me', 'i_dont_recall', 'focus_concept']),
    )
    expect((await lab.post(`${student.path}/submissions`, { requestId: 'x', command: 'focus_concept', focusConceptId: 'none' })).status).toBe(404)
  })
})

describe('simultaneous and repeated submissions', () => {
  it('grades one of many tabs and replays a repeated request', async () => {
    const lab = await new HttpLab().pair()
    const student = await lab.start('blockchain')
    await student.run(() => 'blank', (p) => p.phase !== 'placement')
    const ledger = () => loadLedger(lab.daemon.db).length
    const before = ledger()
    const body = { probeId: student.probe!.probeId, ...reply(lab.daemon.db, student.probe!, 'right') }
    const post = (requestId: string, extra = {}) => lab.post(`${student.path}/submissions`, { requestId, ...body, ...extra })
    const results = await Promise.all(['a', 'b', 'a', 'c', 'd', 'a'].map((id) => post(id)))
    expect(results.map((r) => r.status)).toEqual([200, 409, 200, 409, 409, 200])
    const [first, , second, , , third] = await Promise.all(results.map((r) => r.json() as Promise<any>))
    expect(second).toEqual(first)
    expect(third).toEqual(first)
    expect(ledger()).toBe(before + 1)

    const later = S.SubmissionResult.parse(await (await post('a')).json())
    expect(later.receipt).toEqual(first.receipt)
    expect(later.turn).toEqual(first.turn)
    expect(ledger()).toBe(before + 1)
    expect(countOf(lab.daemon.db, 'submission', "id = 'a'")).toBe(1)
    const reused = await post('a', { usedHelp: true })
    expect(reused.status).toBe(409)
    expect(S.ErrorBody.parse(await reused.json()).error.code).toBe('conflict')
  })

  it('opens one goal for a repeated inquiry', async () => {
    const lab = await new HttpLab().pair()
    const body = { requestId: 'same', message: 'Teach me compilers' }
    const [a, b] = await Promise.all([lab.post('/api/inquiries', body), lab.post('/api/inquiries', body)])
    expect(await b!.json()).toEqual(await a!.json())
    expect((await lab.get('/api/sessions', S.SessionList)).sessions).toHaveLength(1)
  })
})

describe('settings of this computer', () => {
  it('never appear in a response', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'agora-daemon-'))
    folders.push(folder)
    const dbPath = join(folder, 'brain.sqlite')
    const lab = await new HttpLab({ dbPath }).pair()
    const { key } = JSON.parse(readFileSync(`${dbPath}.local.json`, 'utf8'))
    const student = await lab.start('blockchain')
    const texts = await Promise.all(['/api/health', '/api/auth/status', '/api/providers', student.path].map(async (p) => (await lab.raw(p, { headers: lab.headers() })).text()))
    for (const text of texts) {
      expect(text).not.toContain(key)
      expect(text).not.toContain(student.probe!.seed ?? '\0')
    }
    await lab.daemon.close()
  })
})
