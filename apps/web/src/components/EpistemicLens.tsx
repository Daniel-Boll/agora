import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Ban, Eye, GitBranch, Link as LinkIcon, MessageCircleQuestion, X } from 'lucide-react'
import type { ConceptProjection, FacetSummary } from '@agora/contracts'
import { api } from '../api/client.ts'
import type { ConceptDetail, EvidenceEntry } from '../api/types.ts'
import { LEVEL_NAMES, MasteryRing, RetentionCurve, currentRecall, relativeTime, supportSentence } from './primitives.tsx'

/** Right-hand drawer. Escape closes it and focus returns to whatever opened it. */
export function Drawer({
  open,
  onClose,
  label,
  children,
  wide = false,
}: {
  open: boolean
  onClose: () => void
  label: string
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLElement>(null)
  const opener = useRef<Element | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    opener.current = document.activeElement
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus()
    }
  }, [open])
  if (!open) return null
  return (
    <aside ref={ref} className={`drawer enter-side ${wide ? 'wide' : ''}`} aria-label={label} tabIndex={-1}>
      <button type="button" className="icon-btn drawer-close" aria-label={`Close ${label}`} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
      {children}
    </aside>
  )
}

const FACETS: Array<{ key: keyof ConceptProjection['facets']; label: string }> = [
  { key: 'recall', label: 'Recall' },
  { key: 'explanation', label: 'Explain' },
  { key: 'application', label: 'Apply' },
  { key: 'critique', label: 'Critique' },
]

function FacetRow({ label, f }: { label: string; f: FacetSummary }) {
  const ratio = f.attempts ? f.passes / f.attempts : 0
  return (
    <div className="facet">
      <span className="facet-name">{label}</span>
      <span className="facet-bar" aria-hidden="true">
        <i style={{ width: `${Math.round(ratio * 100)}%` }} className={f.lastResult ?? 'untested'} />
      </span>
      <span className="mono facet-num">
        {f.attempts ? `${f.passes}/${f.attempts}` : 'untested'}
        {f.assistedPasses > 0 && <span className="subtle"> +{f.assistedPasses} aided</span>}
      </span>
    </div>
  )
}

function EvidenceRow({ e, onVoid }: { e: EvidenceEntry; onVoid: (eventId: string, reason: string) => Promise<void> }) {
  const [disputing, setDisputing] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const voidable = e.kind === 'check' && !e.voided
  return (
    <li className={`evidence ${e.voided ? 'voided' : ''} k-${e.kind}`}>
      <div className="evidence-line">
        <span className={`outcome mono o-${e.outcome ?? e.kind}`}>{e.outcome ?? e.kind}</span>
        <span className="evidence-summary">{e.summary}</span>
      </div>
      <div className="evidence-meta mono">
        <span>#{e.seq}</span>
        {e.probeType && <span>{e.probeType}</span>}
        {e.assistance && e.assistance !== 'none' && <span className="warn">{e.assistance}</span>}
        <span>{relativeTime(e.atMs)}</span>
        {e.voided && <span className="warn">voided</span>}
        {voidable && !disputing && (
          <button type="button" className="link-btn" onClick={() => setDisputing(true)}>
            <Ban size={12} aria-hidden="true" /> Dispute / Void
          </button>
        )}
      </div>
      {disputing && (
        <form
          className="void-form"
          onSubmit={async (ev) => {
            ev.preventDefault()
            if (!reason.trim()) return
            setBusy(true)
            try {
              await onVoid(e.eventId, reason.trim())
              setDisputing(false)
            } finally {
              setBusy(false)
            }
          }}
        >
          <input
            autoFocus
            value={reason}
            onChange={(ev) => setReason(ev.target.value)}
            placeholder="Why should this check not count?"
            aria-label="Reason for voiding this check"
            maxLength={400}
          />
          <button type="submit" className="btn sm danger" disabled={busy || !reason.trim()}>
            Void check
          </button>
          <button type="button" className="btn ghost sm" onClick={() => setDisputing(false)}>
            Cancel
          </button>
        </form>
      )}
    </li>
  )
}

/**
 * Everything the ledger knows about one concept. Shared by the Symposium's Epistemic Lens and the Atlas inspector.
 * Levels, facets and retention are always read from the daemon's projection; the client never estimates them.
 */
export function ConceptPanel({
  conceptId,
  fallbackTitle,
  fallbackProjection,
  onProjection,
  actions,
  showGraph = false,
  onNavigate,
}: {
  conceptId: string
  fallbackTitle?: string
  fallbackProjection?: ConceptProjection | null
  onProjection?: (p: ConceptProjection) => void
  actions?: ReactNode
  showGraph?: boolean
  onNavigate?: (conceptId: string) => void
}) {
  const [detail, setDetail] = useState<ConceptDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setDetail(null)
    setError(null)
    api
      .concept(conceptId)
      .then((d) => alive && setDetail(d))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [conceptId])

  const projection = detail?.projection ?? fallbackProjection ?? null
  const title = detail?.concept.title ?? fallbackTitle ?? conceptId
  const recall = projection ? currentRecall(projection.recallState) : null

  const onVoid = async (eventId: string, reason: string) => {
    const res = await api.voidEvidence(eventId, reason)
    onProjection?.(res.projection)
    const fresh = await api.concept(conceptId)
    setDetail(fresh)
  }

  const checks = detail?.evidence.filter((e) => e.kind !== 'cue') ?? []
  const claims = projection?.claims.filter((c) => c.status !== 'resolved') ?? []

  return (
    <div className="concept-panel">
      <header className="panel-head">
        <span className="kicker">Epistemic Lens</span>
        <h2>{title}</h2>
        {detail?.concept.definition && <p className="definition">{detail.concept.definition}</p>}
      </header>

      {projection ? (
        <>
          <section className="mastery-block">
            <MasteryRing
              level={projection.level}
              assessed={projection.assessed}
              size={84}
              stroke={3}
              decaying={recall !== null && recall < 0.75}
              contested={projection.contested}
            />
            <div>
              <div className="mastery-num">
                <span className="serif big">{projection.assessed ? projection.level : '—'}</span>
                <span className="mono subtle">/5</span>
              </div>
              <p className="mastery-name">{projection.assessed ? LEVEL_NAMES[projection.level] : 'Unassessed'}</p>
              <p className="support mono">{supportSentence(projection)}</p>
              {projection.peak > projection.level && <p className="hint mono">peak {projection.peak}/5</p>}
            </div>
          </section>

          <section className="facets" aria-label="Cognitive facets">
            {FACETS.map((f) => (
              <FacetRow key={f.key} label={f.label} f={projection.facets[f.key]} />
            ))}
          </section>

          <section className="fsrs">
            <div className="row-between">
              <span className="kicker">Retention · FSRS</span>
              {projection.recallState ? (
                <span className="mono">
                  S: {projection.recallState.stability.toFixed(1)}d &nbsp; R:{' '}
                  {recall === null ? 'hidden' : <b className={recall < 0.75 ? 'accent' : 'sage'}>{Math.round(recall * 100)}%</b>}
                </span>
              ) : (
                <span className="mono subtle">no retrieval yet</span>
              )}
            </div>
            {projection.recallState && (
              <>
                <RetentionCurve state={projection.recallState} />
                <p className="hint mono">
                  Estimated R(t) = 1 / (1 + t / 9S) · due {relativeTime(projection.recallState.dueAt).replace('ago', 'overdue')}
                  {projection.recallState.lapses > 0 && ` · ${projection.recallState.lapses} lapse${projection.recallState.lapses === 1 ? '' : 's'}`}
                </p>
              </>
            )}
          </section>

          {claims.length > 0 && (
            <section className="claims">
              <span className="kicker accent">Active misconceptions</span>
              {claims.map((c) => (
                <div key={c.code} className={`fault ${c.blocking ? 'blocking' : ''}`}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <div>
                    <p>{c.statement}</p>
                    <p className="mono subtle">
                      {c.status} · seen {c.occurrences}×{c.blocking ? ' · blocks level 4+' : ''}
                    </p>
                  </div>
                </div>
              ))}
            </section>
          )}

          {projection.repairs.some((r) => r.clearedAt === null) && (
            <section className="repairs">
              <span className="kicker">Open repairs</span>
              <ul>
                {projection.repairs
                  .filter((r) => r.clearedAt === null)
                  .map((r) => (
                    <li key={r.id} className="mono">
                      retest: {r.remaining.join(', ')}
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        !error && <p className="hint">Loading the ledger…</p>
      )}

      {showGraph && detail && (detail.prerequisites.length > 0 || detail.analogies.length > 0) && (
        <section className="relations">
          {detail.prerequisites.length > 0 && (
            <>
              <span className="kicker">Prerequisites</span>
              <ul>
                {detail.prerequisites.map((p) => (
                  <li key={p.conceptId}>
                    <button type="button" className="rel" onClick={() => onNavigate?.(p.conceptId)}>
                      <GitBranch size={13} aria-hidden="true" />
                      <span>{p.title}</span>
                      <span className="mono subtle">
                        {p.kind} · {p.level}/5
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {detail.analogies.length > 0 && (
            <>
              <span className="kicker">Analogies</span>
              <ul>
                {detail.analogies.map((a) => (
                  <li key={a.conceptId}>
                    <button type="button" className="rel" onClick={() => onNavigate?.(a.conceptId)}>
                      <LinkIcon size={13} aria-hidden="true" />
                      <span>{a.title}</span>
                      <span className="mono subtle">{a.level}/5</span>
                    </button>
                    <p className="hint">{a.rationale}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <section className="ledger-list">
        <div className="row-between">
          <span className="kicker">Evidence ledger</span>
          {detail && <span className="mono subtle">{checks.length} entries</span>}
        </div>
        {error && <p className="hint warn">{error}</p>}
        {detail && checks.length === 0 && <p className="hint">No direct evidence yet. Inferred levels stay dashed until a check is graded.</p>}
        <ul>
          {checks
            .slice()
            .reverse()
            .map((e) => (
              <EvidenceRow key={e.eventId} e={e} onVoid={onVoid} />
            ))}
        </ul>
      </section>

      {actions && <footer className="panel-actions">{actions}</footer>}
    </div>
  )
}

export function EpistemicLens(props: {
  open: boolean
  onClose: () => void
  conceptId: string | null
  title?: string
  projection?: ConceptProjection | null
  onProbe?: (conceptId: string) => void
}) {
  return (
    <Drawer open={props.open} onClose={props.onClose} label="Epistemic Lens">
      {props.conceptId ? (
        <ConceptPanel
          key={props.conceptId}
          conceptId={props.conceptId}
          fallbackTitle={props.title}
          fallbackProjection={props.projection}
          actions={
            props.onProbe && (
              <button type="button" className="btn ghost" onClick={() => props.onProbe?.(props.conceptId!)}>
                <MessageCircleQuestion size={15} aria-hidden="true" /> Focus Socrates here
              </button>
            )
          }
        />
      ) : (
        <div className="concept-panel empty">
          <span className="kicker">Epistemic Lens</span>
          <p className="hint">
            <Eye size={13} aria-hidden="true" /> Once Socrates is probing a concept, its evidence, facets and retention appear here.
          </p>
        </div>
      )}
    </Drawer>
  )
}
