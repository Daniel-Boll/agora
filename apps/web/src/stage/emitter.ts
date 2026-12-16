import { useCallback, useEffect, useRef, useState } from 'react'
import { STAGE_LIMITS_CLIENT } from './limits.ts'
import { api } from '../api/client.ts'
import type { StageAction } from '../api/types.ts'

export type StageKindName = StageAction['kind']
export type ActionOf<K extends StageKindName> = Extract<StageAction, { kind: K }>['action']
export type Emit<K extends StageKindName> = (action: ActionOf<K>, debounceKey?: string) => void

interface Pending {
  action: StageAction
}

/**
 * Sends semantic Stage actions to `POST /api/sessions/:id/actions`.
 * - Keyed actions (typing a nonce, editing data) are debounced so only the settled value is sent.
 * - A token bucket keeps the stream under the daemon's 10 actions per second.
 * - After 200 actions in one attempt the emitter stops and says so instead of being rejected.
 * Actions never carry a verdict: there is no `pass` op, and grading happens on submit.
 */
export function useStageEmitter<K extends StageKindName>(opts: {
  sessionId: string
  probeId: string | null
  mount: string
  kind: K
  enabled: boolean
}) {
  const { sessionId, probeId, mount, kind, enabled } = opts
  const queue = useRef<Pending[]>([])
  const timers = useRef(new Map<string, { t: number; action: StageAction }>())
  const sent = useRef(0)
  const lastSend = useRef<number[]>([])
  const pump = useRef<number | null>(null)
  const [count, setCount] = useState(0)
  const [capped, setCapped] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const drain = useCallback(() => {
    pump.current = null
    if (!probeId) {
      queue.current = []
      return
    }
    const now = performance.now()
    lastSend.current = lastSend.current.filter((t) => now - t < 1000)
    while (queue.current.length && lastSend.current.length < STAGE_LIMITS_CLIENT.actionsPerSecond) {
      if (sent.current >= STAGE_LIMITS_CLIENT.actionsPerAttempt) {
        setCapped(true)
        queue.current = []
        return
      }
      const next = queue.current.shift()!
      sent.current++
      lastSend.current.push(now)
      setCount(sent.current)
      api
        .sendAction(sessionId, { probeId, mount, action: next.action })
        .then(() => setError(null))
        .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Action not recorded'))
    }
    if (queue.current.length) pump.current = window.setTimeout(drain, 120)
  }, [sessionId, probeId, mount])

  const push = useCallback(
    (action: StageAction) => {
      queue.current.push({ action })
      if (pump.current === null) pump.current = window.setTimeout(drain, 0)
    },
    [drain],
  )

  const emit = useCallback<Emit<K>>(
    (action, debounceKey) => {
      if (!enabled) return
      const wrapped = { kind, action } as StageAction
      if (debounceKey) {
        const prev = timers.current.get(debounceKey)
        if (prev) window.clearTimeout(prev.t)
        const t = window.setTimeout(() => {
          timers.current.delete(debounceKey)
          push(wrapped)
        }, 380)
        timers.current.set(debounceKey, { t, action: wrapped })
        return
      }
      push(wrapped)
    },
    [enabled, kind, push],
  )

  /** Sends any debounced value immediately. The host calls this before submitting. */
  const flush = useCallback(() => {
    for (const [key, pending] of timers.current) {
      window.clearTimeout(pending.t)
      timers.current.delete(key)
      push(pending.action)
    }
  }, [push])

  useEffect(
    () => () => {
      for (const p of timers.current.values()) window.clearTimeout(p.t)
      if (pump.current !== null) window.clearTimeout(pump.current)
    },
    [],
  )

  return { emit, flush, count, capped, error }
}
