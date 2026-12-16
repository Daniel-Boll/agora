import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Loader2, X } from 'lucide-react'
import type { SocratesMood, StageAnswer } from '@agora/contracts'
import type { Ambiguity, Command, Resolution, SessionSummary } from '../api/types.ts'
import type { useSession } from '../lib/useSession.ts'
import { InquiryComposer, ResponseComposer } from './Composers.tsx'
import { SkillSpine } from './SkillSpine.tsx'
import { LearnerBubble, TurnView } from './TurnView.tsx'

type Session = ReturnType<typeof useSession>

const PHASE_TEXT: Record<string, string> = {
  sending: 'Sending…',
  checking: 'Socrates is checking your reasoning…',
  grading: 'Grading against the rubric…',
  committed: 'Committed',
}

export function SymposiumView({
  session,
  sessionId,
  theme,
  inquiry,
  recent,
  blockchainGoalId,
  onStartInquiry,
  onResume,
  onInspect,
  onAtlas,
}: {
  session: Session
  sessionId: string | null
  theme: string
  inquiry: { busy: boolean; error: string | null; ambiguities: Ambiguity[] | null }
  recent: SessionSummary[]
  blockchainGoalId: string | null
  onStartInquiry: (input: { message: string; targetLevel: 4 | 5; goalId?: string; resolutions?: Record<string, Resolution> }) => void
  onResume: (sessionId: string) => void
  onInspect: (conceptId: string) => void
  onAtlas: () => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const threadEnd = useRef<HTMLDivElement>(null)
  const { turns, learner, pending, skillMap, detail } = session

  const latest = turns.at(-1) ?? null
  const openProbe = latest ? latest.openProbe : (detail?.openProbe ?? null)
  const openProbeId = latest ? latest.openProbeId : (detail?.openProbe?.probeId ?? null)
  const focusConceptId = openProbe?.conceptId ?? detail?.focusConceptId ?? null
  const mood: SocratesMood = sessionId ? session.mood : 'contemplative'

  const titles = useMemo(() => new Map(skillMap?.nodes.map((n) => [n.concept.id, n.concept.title]) ?? []), [skillMap])
  const titleOf = useCallback((id: string) => titles.get(id) ?? id, [titles])

  useEffect(() => {
    threadEnd.current?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'end' })
  }, [turns.length, pending?.requestId])

  const busy = pending !== null
  const send = (text: string, usedHelp: boolean) => void session.submit({ text, usedHelp, probeId: openProbeId })
  const command = (c: Command, usedHelp: boolean) => void session.submit({ command: c, usedHelp, probeId: openProbeId })
  const stageSubmit = (probeId: string, stageAnswer: StageAnswer) =>
    void session.submit({ stageAnswer, probeId, display: 'Submitted my answer on the instrument.' })

  const learnerIds = new Set(turns.map((t) => t.requestId))
  const placeholder =
    openProbe?.responseKind === 'stage'
      ? 'Work the instrument above, or explain your reasoning…'
      : openProbe
        ? 'Explain your reasoning…'
        : 'Reply to Socrates…'

  return (
    <div className={`symposium ${collapsed ? 'rail-collapsed' : ''}`}>
      <SkillSpine
        mood={mood}
        theme={theme}
        skillMap={skillMap}
        focusConceptId={focusConceptId}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        onInspect={onInspect}
        onAtlas={onAtlas}
      />
      <main className="dialogue" id="main">
        {!sessionId ? (
          <InquiryComposer
            busy={inquiry.busy}
            error={inquiry.error}
            ambiguities={inquiry.ambiguities}
            recent={recent}
            blockchainGoalId={blockchainGoalId}
            onStart={onStartInquiry}
            onResume={onResume}
          />
        ) : !detail ? (
          <div className="loading-thread">
            <Loader2 size={18} className="spin" aria-hidden="true" /> Opening the symposium…
            {session.error && <p className="hint warn">{session.error}</p>}
          </div>
        ) : (
          <>
            <header className="thread-head">
              <span className="kicker accent">
                Symposium &nbsp;/&nbsp; {detail.goalTitle}
                {detail.phase && <span className="subtle"> &nbsp;·&nbsp; {detail.phase}</span>}
              </span>
              <h1 className="stoa">{focusConceptId ? titleOf(focusConceptId) : detail.goalTitle}</h1>
            </header>
            <div className="thread" aria-live="polite" aria-relevant="additions">
              {turns.map((t) => (
                <TurnView
                  key={t.cursor}
                  turn={t}
                  learner={learner[t.requestId]}
                  sessionId={detail.id}
                  open={t === latest && t.openProbeId !== null && !busy}
                  submitting={busy}
                  titleOf={titleOf}
                  onStageSubmit={stageSubmit}
                />
              ))}
              {pending && !learnerIds.has(pending.requestId) && (
                <>
                  <LearnerBubble message={pending.message} pending={PHASE_TEXT[pending.phase]} />
                  <div className="thinking" role="status">
                    <span className="dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    {PHASE_TEXT[pending.phase]}
                  </div>
                </>
              )}
              <div ref={threadEnd} />
            </div>
            {session.error && (
              <div className="toast warn" role="alert">
                <span>{session.error}</span>
                <button type="button" className="icon-btn ghost" aria-label="Dismiss" onClick={session.dismissError}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            {session.savedState && (
              <div className="toast saved" role="status">
                <span className="kicker sage">Saved state</span>
                <code className="mono">{session.savedState}</code>
                <button type="button" className="icon-btn ghost" aria-label="Copy saved state" onClick={() => void navigator.clipboard?.writeText(session.savedState ?? '')}>
                  <Copy size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            <ResponseComposer
              busy={busy}
              phase={pending ? PHASE_TEXT[pending.phase] ?? null : session.live ? null : 'reconnecting…'}
              placeholder={placeholder}
              onSend={send}
              onCommand={command}
            />
          </>
        )}
      </main>
    </div>
  )
}
