import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DeclarativeStageSpec, StageSpec, VideoCheckpointStageSpec } from '@agora/contracts'
import { BOOTSTRAP_SCRIPT_HASH, buildStageCsp, type VideoCheckpointSpec } from '@agora/stage-runtime'
import { DAY, MINUTE, reply } from '../../../packages/tutor-engine/test/support.ts'
import { partitionScene } from '../../../packages/stage-runtime/test/fixtures.ts'
import * as S from '../src/schemas.ts'
import { HttpLab, ORIGIN, type HttpStudent } from './support.ts'

let folder: string
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'agora-stage-'))
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const CHALLENGE = '00112233445566778899aabbccddeeff'
const codeOf = async (res: Response) => S.ErrorBody.parse(await res.json()).error.code
const nonceOf = (html: string) => /<style nonce="([^"]+)">/.exec(html)![1]!

// --- Tier 2 frame host ------------------------------------------------------

describe('GET /api/stage/frame/:hash', () => {
  it('registers a verified scene with exactly the ops its controls emit', () => {
    const spec = new HttpLab().daemon.stageFrames.register(partitionScene())
    expect(DeclarativeStageSpec.parse(spec)).toEqual(spec)
    expect(spec.allowedOps).toEqual(['partition'])
    expect(spec.manifestHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(StageSpec.safeParse(spec).success).toBe(true)
  })

  it('serves the frame with its exact strict CSP as a response header', async () => {
    const lab = new HttpLab()
    const hash = lab.daemon.stageFrames.register(partitionScene()).manifestHash.slice('sha256:'.length)
    const res = await lab.raw(`/api/stage/frame/${hash}?mount=m-host-1&challenge=${CHALLENGE}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    const nonce = nonceOf(html)
    expect(res.headers.get('content-security-policy')).toBe(buildStageCsp(BOOTSTRAP_SCRIPT_HASH, nonce, ORIGIN))
    expect(res.headers.get('content-security-policy')).toBe(
      `default-src 'none'; script-src '${BOOTSTRAP_SCRIPT_HASH}'; style-src 'nonce-${nonce}'; connect-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; object-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${ORIGIN}`,
    )
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('permissions-policy')).toContain('camera=()')
    expect(res.headers.get('cache-control')).toBe('no-store')
    // The mount binding the host chose is what the frame's hello will echo, and it may post only to the app.
    expect(html).toContain('"mount":"m-host-1"')
    expect(html).toContain(`"challenge":"${CHALLENGE}"`)
    expect(html).toContain(`"parentOrigin":"${ORIGIN}"`)
    // A fresh style nonce per response.
    expect(nonceOf(await (await lab.raw(`/api/stage/frame/${hash}`)).text())).not.toBe(nonce)
  })

  it('may be framed only by the app origin that asked for it', async () => {
    const lab = new HttpLab()
    const hash = lab.daemon.stageFrames.register(partitionScene()).manifestHash.slice(7)
    const res = await lab.raw(`/api/stage/frame/${hash}`, { headers: { Host: 'localhost:5173' } })
    expect(res.headers.get('content-security-policy')).toMatch(/; frame-ancestors http:\/\/localhost:5173$/)
    expect((await lab.raw(`/api/stage/frame/${hash}`, { headers: { Host: 'evil.example' } })).status).toBe(403)
  })

  it('keeps the strict defaults on every other route', async () => {
    const res = await new HttpLab().raw('/api/health')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('answers 404 for an unknown or malformed hash and 400 for a bad mount binding', async () => {
    const lab = new HttpLab()
    const hash = lab.daemon.stageFrames.register(partitionScene()).manifestHash.slice(7)
    for (const path of [`/api/stage/frame/${'0'.repeat(64)}`, '/api/stage/frame/xyz', `/api/stage/frame/${hash.toUpperCase()}`]) {
      const res = await lab.raw(path)
      expect(res.status, path).toBe(404)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(await codeOf(res)).toBe('not_found')
    }
    expect((await lab.raw(`/api/stage/frame/${hash}?challenge=short`)).status).toBe(400)
    expect((await lab.raw(`/api/stage/frame/${hash}?mount=${encodeURIComponent('<script>')}`)).status).toBe(400)
  })

  it('refuses a scene that fails preflight and keeps registered frames across a restart', async () => {
    const dbPath = join(folder, 'frames.sqlite')
    const first = new HttpLab({ dbPath })
    expect(() => first.daemon.stageFrames.register({ ...partitionScene(), root: { type: 'script', text: 'alert(1)' } })).toThrow(/preflight/)
    const hash = first.daemon.stageFrames.register(partitionScene()).manifestHash.slice(7)
    await first.daemon.close()
    const second = new HttpLab({ dbPath })
    expect((await second.raw(`/api/stage/frame/${hash}`)).status).toBe(200)
    await second.daemon.close()
  })
})

describe('declarative actions', () => {
  it('records only the ops the mounted scene can emit', async () => {
    const lab = await new HttpLab().pair()
    const student = await lab.start('blockchain')
    const spec = lab.daemon.stageFrames.register(partitionScene())
    const hash = spec.manifestHash.slice(7)
    const { db } = lab.daemon
    // Mount the scene on the open question, as a course that issues Tier 2 Stages would.
    db.prepare("INSERT INTO artifact(hash, kind, manifest, status) VALUES (?, 'declarative', '{}', 'verified')").run(hash)
    const probe = { ...student.probe!, stage: { hash, kind: 'declarative', rendererVersion: '1', scenarioId: 'partition', title: 'Partition', alt: 'Five voters.', spec } }
    db.prepare('UPDATE probe SET spec_json = ? WHERE id = ?').run(JSON.stringify(probe), probe.probeId)

    const act = (action: unknown) => lab.post(`${student.path}/actions`, { probeId: probe.probeId, mount: 'm1', action })
    expect(S.ActionReceipt.parse(await (await act({ kind: 'declarative', action: { op: 'partition', data: { left: 2, total: 5 } } })).json()).n).toBe(1)
    const foreign = await act({ kind: 'declarative', action: { op: 'reveal', data: {} } })
    expect(foreign.status).toBe(400)
    expect(S.ErrorBody.parse(await foreign.json()).error.message).toMatch(/cannot emit/)
    expect((await act({ kind: 'declarative', action: { op: 'pass', data: {} } })).status).toBe(400)
    expect((await act({ kind: 'video-checkpoint', action: { op: 'set-rate', data: { rate: 1 } } })).status).toBe(400)
  })
})

// --- Tier 3 checkpoint unlock -----------------------------------------------

const clip: VideoCheckpointSpec = {
  kind: 'video-checkpoint',
  title: 'Leader election under partition',
  alt: 'Five servers split two and three; the clip pauses before showing which side elects a leader.',
  transcript: 'Five servers share term 7. The network splits two from three.',
  preCheckpointSrc: '/api/media/raft-partition/pre.mp4',
  postCheckpointSrc: '/api/media/raft-partition/post.mp4',
  postTranscript: 'Only the three-node side can gather a majority of the original five.',
  checkpointSec: 18,
  durationSec: 42,
  question: 'Which side can elect a leader, and why?',
}

async function withClip(): Promise<{ lab: HttpLab; student: HttpStudent; probeId: string; unlock: (body: unknown) => Promise<Response> }> {
  const lab = await new HttpLab().pair()
  const student = await lab.start('blockchain')
  const probeId = student.probe!.probeId
  const publicSpec = lab.daemon.videoCheckpoints.register(probeId, clip)
  expect(VideoCheckpointStageSpec.parse(publicSpec)).toEqual(publicSpec)
  expect(JSON.stringify(publicSpec)).not.toMatch(/post\.mp4|three-node side/)
  return { lab, student, probeId, unlock: (body) => lab.post(`${student.path}/video/unlock`, body) }
}

describe('POST /api/sessions/:sessionId/video/unlock', () => {
  it('never admits the post-checkpoint cut in a public spec', () => {
    const { postCheckpointSrc: _, postTranscript: __, ...locked } = clip
    expect(VideoCheckpointStageSpec.safeParse({ ...locked, unlocked: false }).success).toBe(true)
    expect(StageSpec.safeParse({ ...locked, unlocked: false, postCheckpointSrc: clip.postCheckpointSrc }).success).toBe(false)
    expect(StageSpec.safeParse({ ...locked, unlocked: true }).success).toBe(false)
  })

  it('withholds the rest of the clip until an answer on that probe is locked', async () => {
    const { lab, student, probeId, unlock } = await withClip()
    const requestId = 'locked-answer'
    const early = await unlock({ probeId, requestId })
    expect(early.status).toBe(409)
    const text = await early.text()
    expect(JSON.parse(text).error.code).toBe('prediction_not_locked')
    expect(text).not.toContain('post.mp4')

    lab.now += MINUTE
    await lab.send(`${student.path}/submissions`, { requestId, probeId, ...reply(lab.daemon.db, student.probe!, 'right') }, S.SubmissionResult)
    const released = S.VideoUnlockResult.parse(await (await unlock({ probeId, requestId })).json())
    expect(released).toEqual({
      unlocked: true,
      probeId,
      lockedAt: lab.now,
      postCheckpointSrc: clip.postCheckpointSrc,
      postTranscript: clip.postTranscript,
    })
    // Another request id on the same probe does not count as a lock of its own, but the lock already stands.
    expect((await unlock({ probeId, requestId: 'someone-else' })).status).toBe(200)
  })

  it('records a prediction first, and the first one stands', async () => {
    const { lab, probeId, unlock } = await withClip()
    const first = S.VideoUnlockResult.parse(await (await unlock({ probeId, predictionText: 'The three-node side.' })).json())
    expect(first.postCheckpointSrc).toBe(clip.postCheckpointSrc)
    lab.now += MINUTE
    const again = S.VideoUnlockResult.parse(await (await unlock({ probeId, predictionText: 'Actually, neither.' })).json())
    expect(again.lockedAt).toBe(first.lockedAt)
    expect(lab.daemon.db.prepare('SELECT prediction FROM video_unlock WHERE probe_id = ?').get(probeId)).toEqual({ prediction: 'The three-node side.' })
  })

  it('needs the session cookie and its CSRF token', async () => {
    const { lab, student, probeId } = await withClip()
    const url = `${student.path}/video/unlock`
    const body = JSON.stringify({ probeId, predictionText: 'guess' })
    const anonymous = await lab.raw(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body })
    expect(anonymous.status).toBe(401)
    const forged = await lab.raw(url, { method: 'POST', headers: { ...lab.headers(), 'X-Agora-CSRF': 'forged' }, body })
    expect(forged.status).toBe(403)
    expect(await codeOf(forged)).toBe('bad_csrf')
    expect(lab.daemon.db.prepare('SELECT count(*) AS n FROM video_unlock').get()).toEqual({ n: 0 })
  })

  it('refuses a malformed body, another session\'s probe and a probe without a clip', async () => {
    const { lab, student, probeId, unlock } = await withClip()
    for (const body of [{ probeId }, { probeId, predictionText: '   ' }, { probeId, predictionText: 'x', requestId: 'r' }, { predictionText: 'x' }])
      expect((await unlock(body)).status, JSON.stringify(body)).toBe(400)
    expect((await unlock({ probeId: 'nope', predictionText: 'x' })).status).toBe(404)
    const elsewhere = await lab.post('/api/sessions/other-session/video/unlock', { probeId, predictionText: 'x' })
    expect(elsewhere.status).toBe(404)

    await student.answer('right')
    const plain = student.probe!.probeId
    expect(await codeOf(await unlock({ probeId: plain, predictionText: 'x' }))).toBe('not_found')
  })
})

// --- Recall calibration -----------------------------------------------------

describe('GET /api/brain/calibration', () => {
  it('is a clean empty report on a fresh Brain', async () => {
    const report = await new HttpLab().get('/api/brain/calibration', S.Calibration)
    expect(report).toMatchObject({
      sampleCount: 0,
      recalled: 0,
      baselineP: 0.9,
      brier: null,
      baselineBrier: null,
      skillDelta: null,
      skillScore: null,
      ece: null,
      mce: null,
    })
    expect(report.bins).toHaveLength(10)
    expect(report.bins.every((b) => b.count === 0 && b.observedRate === null)).toBe(true)
  })

  it('scores every pre-review FSRS forecast against what was recalled', async () => {
    const lab = await new HttpLab().pair()
    const student = await lab.start('blockchain')
    // A week of daily work: the course completes, then due reviews keep coming.
    for (let day = 0; day < 7; day++) {
      if (!student.probe) await student.submit({ text: 'ready' })
      await student.run(() => 'right')
      lab.now += DAY
    }
    // Months later, some reviews are missed.
    lab.now += 120 * DAY
    await lab.pair()
    const back = await lab.start('blockchain')
    await back.answer('wrong')
    await back.run((p) => (p.retrieval ? 'wrong' : 'right'))

    // The expected samples, read from the public concept endpoint: each scored review after the first.
    const atlas = await lab.get('/api/brain/atlas', S.Atlas)
    const samples: { p: number; o: number }[] = []
    for (const { id } of atlas.concepts) {
      const { projection } = await lab.get(`/api/brain/concepts/${encodeURIComponent(id)}`, S.ConceptDetail)
      for (const review of projection.recallState?.history ?? [])
        if (review.forecast !== null) samples.push({ p: review.forecast, o: review.rating > 1 ? 1 : 0 })
    }
    expect(samples.length).toBeGreaterThanOrEqual(3)
    expect(samples.some((s) => s.o === 0)).toBe(true)

    const report = await lab.get('/api/brain/calibration', S.Calibration)
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const brier = mean(samples.map((s) => (s.p - s.o) ** 2))
    const baselineBrier = mean(samples.map((s) => (0.9 - s.o) ** 2))
    const bins = Array.from({ length: 10 }, (_, k) => samples.filter((s) => Math.min(9, Math.floor(s.p * 10)) === k))
    const ece = bins.reduce((sum, g) => (g.length ? sum + (g.length / samples.length) * Math.abs(mean(g.map((s) => s.p)) - mean(g.map((s) => s.o))) : sum), 0)

    expect(report.sampleCount).toBe(samples.length)
    expect(report.recalled).toBe(samples.filter((s) => s.o === 1).length)
    expect(report.brier).toBeCloseTo(brier, 12)
    expect(report.baselineBrier).toBeCloseTo(baselineBrier, 12)
    expect(report.skillDelta).toBeCloseTo(baselineBrier - brier, 12)
    expect(report.skillScore).toBeCloseTo(1 - brier / baselineBrier, 12)
    expect(report.ece).toBeCloseTo(ece, 12)
    expect(report.bins.map((b) => b.count)).toEqual(bins.map((g) => g.length))
  })
})
