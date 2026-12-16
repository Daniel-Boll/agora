import type { TutorEngine, EngineEvent } from '@agora/tutor-engine'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'

const HEARTBEAT_MS = 15_000

/** The cursor a client already has. A reconnecting browser repeats its last id, which is newer than its URL. */
export function cursorOf(c: Context): number {
  for (const value of [c.req.header('last-event-id'), c.req.query('cursor')])
    if (value !== undefined && /^\d{1,15}$/.test(value.trim())) return Number(value)
  return 0
}

/**
 * Streams one session: first every committed turn after the cursor, read from the database, then live ones.
 * Listening starts before the read, so a turn committed in between is neither lost nor sent twice.
 */
export function streamSession(c: Context, engine: TutorEngine, sessionId: string, after: number, closing: AbortSignal): Response {
  // An unknown session is an error response, not an empty stream.
  engine.session(sessionId)
  c.header('X-Accel-Buffering', 'no')
  return streamSSE(c, async (stream) => {
    const live: EngineEvent[] = []
    let wake = () => {}
    const unsubscribe = engine.subscribe((event) => {
      if ((event.type === 'turn' ? event.turn.sessionId : event.sessionId) !== sessionId) return
      live.push(event)
      wake()
    })
    const stop = () => wake()
    stream.onAbort(stop)
    closing.addEventListener('abort', stop)
    const isOpen = () => !stream.aborted && !stream.closed && !closing.aborted
    let sent = after
    const send = async (event: EngineEvent) => {
      if (event.type === 'status') {
        const { phase, requestId } = event
        return stream.writeSSE({ event: 'status', data: JSON.stringify({ phase, requestId }) })
      }
      const { turn } = event
      if (turn.cursor <= sent) return
      sent = turn.cursor
      return stream.writeSSE({ id: String(turn.cursor), event: 'TurnCommitted', data: JSON.stringify(turn) })
    }
    try {
      // Sends the headers at once, so a client knows it is connected while nothing happens.
      await stream.write(': connected\n\n')
      for (const turn of engine.turns(sessionId, after)) {
        if (!isOpen()) return
        await send({ type: 'turn', turn })
      }
      while (isOpen()) {
        const next = live.shift()
        if (next) {
          await send(next)
          continue
        }
        let timer: NodeJS.Timeout | undefined
        const woken = await new Promise<boolean>((resolve) => {
          wake = () => resolve(true)
          timer = setTimeout(() => resolve(false), HEARTBEAT_MS)
        })
        clearTimeout(timer)
        wake = () => {}
        // Keeps proxies from closing a quiet stream, and notices a client that has gone.
        if (!woken) await stream.write(': still here\n\n')
      }
    } finally {
      unsubscribe()
      closing.removeEventListener('abort', stop)
    }
  })
}
