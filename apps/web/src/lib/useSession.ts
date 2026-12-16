import { useCallback, useEffect, useRef, useState } from 'react'
import { api, newRequestId } from '../api/client.ts'
import type {
  Command,
  LearnerMessage,
  SessionDetail,
  SkillMapSnapshot,
  SocratesMood,
  StageAnswer,
  StatusPhase,
  TurnCommittedEvent,
} from '../api/types.ts'

export interface PendingTurn {
  requestId: string
  message: LearnerMessage
  phase: StatusPhase | 'sending'
}

export interface SessionState {
  detail: SessionDetail | null
  turns: TurnCommittedEvent[]
  learner: Record<string, LearnerMessage>
  skillMap: SkillMapSnapshot | null
  mood: SocratesMood
  pending: PendingTurn | null
  live: boolean
  error: string | null
  savedState: string | null
}

const COMMAND_TEXT: Record<Command, string> = {
  show_progress: 'Show my progress',
  harder: 'Make it harder',
  easier: 'Make it easier',
  just_tell_me: 'Just tell me',
  save_state: 'Save my state',
  focus_concept: 'Let’s focus on this concept',
  i_dont_recall: 'I don’t recall',
}

function mergeTurns(turns: TurnCommittedEvent[], incoming: TurnCommittedEvent): TurnCommittedEvent[] {
  if (turns.some((t) => t.cursor === incoming.cursor || t.requestId === incoming.requestId)) return turns
  return [...turns, incoming].sort((a, b) => a.cursor - b.cursor)
}

/**
 * One Socratic session: the committed transcript, the live SSE stream and submission.
 * Turns are deduplicated by cursor and requestId, so the HTTP response and the SSE echo of the same commit
 * never render twice. The learner's own message is shown optimistically until its turn commits.
 */
export function useSession(sessionId: string | null, initial?: SessionDetail | null) {
  const [state, setState] = useState<SessionState>(() => blank(initial ?? null))
  const cursorRef = useRef(0)

  useEffect(() => {
    cursorRef.current = Math.max(0, ...state.turns.map((t) => t.cursor))
  }, [state.turns])

  const load = useCallback(async () => {
    if (!sessionId) return
    try {
      const detail = await api.session(sessionId)
      setState((s) => ({ ...blank(detail), pending: s.pending, live: s.live }))
    } catch (e) {
      setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) }))
    }
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) {
      setState(blank(null))
      return
    }
    if (initial && initial.id === sessionId) setState(blank(initial))
    else {
      setState(blank(null))
      void load()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  useEffect(() => {
    if (!sessionId || !state.detail) return
    const stop = api.subscribe(sessionId, cursorRef.current, {
      onTurn: (turn) =>
        setState((s) => {
          const map = turn.blocks.find((b) => b.type === 'skill_map')
          return {
            ...s,
            turns: mergeTurns(s.turns, turn),
            mood: turn.mood,
            skillMap: map && map.type === 'skill_map' ? map.snapshot : s.skillMap,
            pending: s.pending?.requestId === turn.requestId ? null : s.pending,
          }
        }),
      onStatus: (st) =>
        setState((s) =>
          s.pending && s.pending.requestId === st.requestId && st.phase !== 'committed'
            ? { ...s, pending: { ...s.pending, phase: st.phase } }
            : s,
        ),
      onConnection: (live) => setState((s) => (s.live === live ? s : { ...s, live })),
    })
    return stop
    // Resubscribe only when the session changes; EventSource resumes with Last-Event-ID by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, state.detail?.id])

  const submit = useCallback(
    async (input: {
      text?: string
      stageAnswer?: StageAnswer
      command?: Command
      focusConceptId?: string
      usedHelp?: boolean
      probeId?: string | null
      display?: string
    }) => {
      if (!sessionId) return null
      const requestId = newRequestId()
      const message: LearnerMessage = {
        text: input.display ?? input.text ?? (input.command ? COMMAND_TEXT[input.command] : 'Submitted the instrument'),
        submittedAt: Date.now(),
        command: input.command,
      }
      setState((s) => ({
        ...s,
        error: null,
        learner: { ...s.learner, [requestId]: message },
        pending: { requestId, message, phase: 'sending' },
      }))
      try {
        const res = await api.submit(sessionId, {
          requestId,
          probeId: input.probeId ?? null,
          text: input.text,
          stageAnswer: input.stageAnswer,
          usedHelp: input.usedHelp || undefined,
          command: input.command,
          focusConceptId: input.focusConceptId,
        })
        setState((s) => ({
          ...s,
          turns: mergeTurns(s.turns, res.turn),
          skillMap: res.skillMap,
          mood: res.turn.mood,
          pending: null,
          savedState: res.savedState ?? s.savedState,
        }))
        return res
      } catch (e) {
        setState((s) => {
          const learner = { ...s.learner }
          delete learner[requestId]
          return { ...s, learner, pending: null, error: e instanceof Error ? e.message : String(e) }
        })
        return null
      }
    },
    [sessionId],
  )

  const dismissError = useCallback(() => setState((s) => ({ ...s, error: null })), [])

  return { ...state, submit, reload: load, dismissError }
}

function blank(detail: SessionDetail | null): SessionState {
  return {
    detail,
    turns: detail ? [...detail.turns].sort((a, b) => a.cursor - b.cursor) : [],
    learner: detail?.learnerMessages ?? {},
    skillMap: detail?.skillMap ?? null,
    mood: detail?.mood ?? 'contemplative',
    pending: null,
    live: false,
    error: null,
    savedState: null,
  }
}
