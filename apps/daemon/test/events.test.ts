import { serve, type ServerType } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { TurnCommittedEvent } from '@agora/contracts'
import { replayed, ScriptedProvider } from '../../../packages/tutor-engine/test/support.ts'
import * as S from '../src/schemas.ts'
import { EventReader, HttpLab, SECRET, type Frame } from './support.ts'

const cursors = (frames: Frame[]) => frames.map((f) => Number(f.id))

async function session(answers = 3) {
  const lab = await new HttpLab().pair()
  const student = await lab.start('Teach me compilers')
  for (let i = 0; i < answers; i++) await student.answer('right')
  const open = async (query = '', headers: Record<string, string> = {}) => {
    const res = await lab.raw(`${student.path}/events${query}`, { headers })
    expect(res.status).toBe(200)
    return { res, events: new EventReader(res) }
  }
  return { lab, student, open }
}

describe('the event stream', () => {
  it('sends every stored turn first, as the transcript has them', async () => {
    const { student, open } = await session()
    const { res, events } = await open()
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const frames = await events.take(4)
    expect(frames.every((f) => f.event === 'TurnCommitted')).toBe(true)
    const { turns } = await student.detail()
    expect(frames.map((f) => TurnCommittedEvent.parse(f.data))).toEqual(turns)
    expect(cursors(frames)).toEqual(turns.map((t) => t.cursor))
    await events.close()
  })

  it('sends only what came after the cursor, and prefers Last-Event-ID', async () => {
    const { student, open } = await session()
    const all = (await student.detail()).turns.map((t) => t.cursor)
    const byQuery = await open(`?cursor=${all[1]}`)
    expect(cursors(await byQuery.events.take(2))).toEqual(all.slice(2))
    const byHeader = await open(`?cursor=0`, { 'Last-Event-ID': String(all[2]) })
    expect(cursors(await byHeader.events.take(1))).toEqual(all.slice(3))
    const unreadable = await open('?cursor=abc')
    expect(cursors(await unreadable.events.take(4))).toEqual(all)
    await Promise.all([byQuery, byHeader, unreadable].map((s) => s.events.close()))
  })

  it('reports grading live to every open tab, then the turn', async () => {
    const { lab, student, open } = await session(1)
    const last = (await student.detail()).turns.at(-1)!.cursor
    const tabs = await Promise.all([open(`?cursor=${last}`), open(`?cursor=${last}`)])
    const { receipt, turn } = await student.answer('right')
    for (const { events } of tabs) {
      const frames = await events.take(4)
      const statuses = frames.filter((f) => f.event === 'status')
      expect(statuses.map((f) => S.StatusEvent.parse(f.data))).toEqual(
        ['checking', 'grading', 'committed'].map((phase) => ({ phase, requestId: receipt.requestId })),
      )
      expect(statuses.every((f) => f.id === undefined)).toBe(true)
      const committed = frames.filter((f) => f.event === 'TurnCommitted')
      expect(committed.map((f) => f.data)).toEqual([turn])
      await events.close()
    }
    expect(lab.daemon.engine.turns(student.sessionId, last)).toEqual([turn])
  })

  it('delivers what a disconnected client missed, once each, when it comes back', async () => {
    const { student, open } = await session(0)
    const first = await open()
    const seen = cursors(await first.events.take(1))
    await first.events.close()
    await student.answer('right')
    await student.answer('wrong')
    const second = await open('?cursor=0', { 'Last-Event-ID': String(seen.at(-1)) })
    seen.push(...cursors(await second.events.take(2)))
    const live = student.answer('right')
    while (seen.length < 4) {
      const frame = await second.events.next()
      if (frame.event === 'TurnCommitted') seen.push(Number(frame.id))
    }
    await live
    expect(seen).toEqual((await student.detail()).turns.map((t) => t.cursor))
    await second.events.close()
  })

  it('keeps other sessions out', async () => {
    const { lab, student, open } = await session(0)
    const other = await lab.start('Teach me botany')
    const { events } = await open()
    await other.answer('right')
    await student.answer('right')
    const frames = await events.take(5)
    const turns = frames.filter((f) => f.event === 'TurnCommitted')
    expect(new Set(turns.map((f) => f.data.sessionId))).toEqual(new Set([student.sessionId]))
    await events.close()
  })

  it('ends when the daemon stops', async () => {
    const { lab, open } = await session(0)
    const { events } = await open()
    await events.take(1)
    const ended = events.ended()
    await lab.daemon.close()
    expect(await ended).toBe(true)
  })
})

describe('over a real socket', () => {
  let server: ServerType | undefined
  afterEach(async () => {
    await new Promise((done) => (server ? server.close(done) : done(null)))
    server = undefined
  })

  it('pairs on loopback, streams, and lets go of closed connections', async () => {
    const provider = new ScriptedProvider(replayed)
    const lab = new HttpLab({ model: provider, devAutoPair: true })
    const listening = await new Promise<AddressInfo>((ready) => {
      server = serve({ fetch: lab.daemon.app.fetch, hostname: '127.0.0.1', port: 0 }, ready)
    })
    const base = `http://127.0.0.1:${listening.port}`
    const paired = await fetch(`${base}/api/auth/bootstrap`, { method: 'POST' })
    expect(paired.status).toBe(200)
    const headers = {
      Cookie: paired.headers.get('set-cookie')!.split(';')[0]!,
      'X-Agora-CSRF': S.AuthGrant.parse(await paired.json()).csrfToken,
    }
    const started = await fetch(`${base}/api/inquiries`, { method: 'POST', headers, body: JSON.stringify({ requestId: 'r1', message: 'Teach me compilers' }) })
    const result = S.InquiryResult.parse(await started.json())
    if (result.kind !== 'started') throw new Error('expected a session')

    let listeners = 0
    const { engine } = lab.daemon
    const subscribe = engine.subscribe.bind(engine)
    engine.subscribe = (listener) => {
      listeners++
      const stop = subscribe(listener)
      return () => (listeners--, stop())
    }
    const url = `${base}/api/sessions/${result.session.id}`
    const abort = new AbortController()
    const events = new EventReader(await fetch(`${url}/events`, { headers: { Cookie: headers.Cookie }, signal: abort.signal }))
    expect(await events.next()).toMatchObject({ event: 'TurnCommitted' })
    expect(listeners).toBe(1)
    const answered = await fetch(`${url}/submissions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: 'r2', probeId: result.session.openProbe!.probeId, text: 'A compiler translates source code.' }),
    })
    expect(answered.status).toBe(200)
    expect((await events.take(4)).map((f) => f.event)).toContain('TurnCommitted')
    abort.abort()
    await expect.poll(() => listeners).toBe(0)

    // A page elsewhere that resolves its own name to this address is turned away.
    const { request } = await import('node:http')
    const status = await new Promise((done, fail) =>
      request({ host: '127.0.0.1', port: listening.port, path: '/api/auth/pair', method: 'POST', headers: { Host: 'evil.example' } }, (res) => (res.resume(), done(res.statusCode)))
        .on('error', fail)
        .end(JSON.stringify({ secret: SECRET })),
    )
    expect(status).toBe(403)
  })
})
