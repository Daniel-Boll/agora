import type { ReactNode } from 'react'
import { ArrowRight, TrendingUp } from 'lucide-react'
import type { BrainDiff, ConceptProjection, RecallStateView } from '@agora/contracts'

export const LEVEL_NAMES = ['Unseen', 'Exposed', 'Following', 'Guided', 'Independent', 'Teaches & defends'] as const

export function AgoraMark({ size = 30 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 36 38"
      width={size}
      height={(size * 38) / 36}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      className="mark"
    >
      <path d="M3 35 15 3h6l12 32" />
      <path d="M9 35 18 11l9 24" />
      <path d="M15 35l3-8 3 8" />
      <path d="M1 35h34" />
    </svg>
  )
}

/** Five flat segments: the compact form used in lists and the skill spine. */
export function Ticks({ level, assessed = true, tone = 'sage' }: { level: number; assessed?: boolean; tone?: 'sage' | 'accent' }) {
  return (
    <span className={`ticks ${assessed ? '' : 'inferred'} ${tone}`} aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} className={i < level ? 'on' : ''} />
      ))}
    </span>
  )
}

/** The 0–5 ring: five arcs, solid when verified, dashed halo when inferred or unassessed. */
export function MasteryRing({
  level,
  assessed,
  size = 32,
  stroke = 3.5,
  decaying = false,
  contested = false,
  label,
}: {
  level: number
  assessed: boolean
  size?: number
  stroke?: number
  decaying?: boolean
  contested?: boolean
  label?: string
}) {
  const r = 13
  return (
    <span
      className={`ring ${assessed ? 'verified' : 'inferred'} ${decaying ? 'decaying' : ''} ${contested ? 'contested' : ''}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={label ?? `Mastery ${level} of 5${assessed ? '' : ', unassessed'}`}
    >
      <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
        {!assessed && <circle cx="16" cy="16" r="15.2" className="ring-halo" />}
        {Array.from({ length: 5 }, (_, i) => (
          <circle
            key={i}
            cx="16"
            cy="16"
            r={r}
            pathLength={100}
            transform={`rotate(${i * 72 - 90 + 2} 16 16)`}
            className={i < level ? 'seg on' : 'seg'}
            fill="none"
            strokeWidth={stroke}
            strokeDasharray="17 83"
          />
        ))}
      </svg>
      {contested && <span className="fracture" aria-hidden="true" />}
    </span>
  )
}

export function Kicker({ children, tone }: { children: ReactNode; tone?: 'sage' | 'accent' | 'muted' }) {
  return <span className={`kicker ${tone ?? ''}`}>{children}</span>
}

/** Every level change the mastery engine adjudicated in this turn. Nothing is shown before the commit. */
export function BrainDiffPill({ diff, titleOf }: { diff: BrainDiff; titleOf: (id: string) => string }) {
  const changes = diff.concepts.filter((c) => c.level && c.level.from !== c.level.to)
  const claims = diff.concepts.flatMap((c) => c.claims.filter((k) => k.from !== k.to).map((k) => ({ c, k })))
  if (changes.length === 0 && claims.length === 0) return null
  return (
    <div className="diff-row" role="status">
      {changes.map((c) => {
        const up = c.level!.to > c.level!.from
        return (
          <span key={c.conceptId} className={`diff-pill ${up ? 'up' : 'down'}`}>
            <TrendingUp size={13} aria-hidden="true" className={up ? '' : 'flip'} />
            <span>{titleOf(c.conceptId)}</span>
            <span className="mono">
              {c.level!.from} <ArrowRight size={11} aria-hidden="true" /> {c.level!.to}
            </span>
          </span>
        )
      })}
      {claims.map(({ c, k }) => (
        <span key={`${c.conceptId}-${k.code}`} className={`diff-pill claim ${k.to === 'resolved' ? 'up' : 'down'}`}>
          <span className="fracture-dot" aria-hidden="true" />
          <span>
            {titleOf(c.conceptId)} · {k.code}
          </span>
          <span className="mono">{k.to ?? 'cleared'}</span>
        </span>
      ))}
    </div>
  )
}

/** R(t) = 1 / (1 + t / (9S)), the illustrative curve from the design spec. */
export const retrievability = (days: number, stability: number) => 1 / (1 + days / (9 * stability))

/** Hidden until the first successful retrieval: before that the clock is only a follow-up schedule. */
export const currentRecall = (state: RecallStateView | null): number | null => state?.estimatedRecall ?? null

/** Retention curve over the next horizon with the past reviews plotted as ticks. */
export function RetentionCurve({
  state,
  width = 260,
  height = 72,
  horizonDays = 45,
  now = Date.now(),
}: {
  state: RecallStateView
  width?: number
  height?: number
  horizonDays?: number
  now?: number
}) {
  const day = 86_400_000
  const since = Math.max(0, (now - state.lastReviewAt) / day)
  const pad = 4
  const xOf = (d: number) => pad + (d / horizonDays) * (width - pad * 2)
  const yOf = (r: number) => pad + (1 - r) * (height - pad * 2)
  const pts: string[] = []
  for (let d = 0; d <= horizonDays; d += horizonDays / 60) pts.push(`${xOf(d).toFixed(1)},${yOf(retrievability(d, state.stability)).toFixed(1)}`)
  const nowX = xOf(Math.min(since, horizonDays))
  const nowR = retrievability(since, state.stability)
  const threshold = yOf(0.75)
  const dueX = xOf(Math.min(horizonDays, Math.max(0, (state.dueAt - state.lastReviewAt) / day)))
  return (
    <svg
      className="retention"
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      role="img"
      aria-label={`Estimated recall ${Math.round(nowR * 100)} percent today, stability ${state.stability.toFixed(1)} days`}
    >
      <line x1={pad} x2={width - pad} y1={threshold} y2={threshold} className="threshold" />
      <polyline points={pts.join(' ')} className="curve" fill="none" />
      <line x1={dueX} x2={dueX} y1={pad} y2={height - pad} className="due-line" />
      <circle cx={nowX} cy={yOf(nowR)} r={3.2} className={nowR < 0.75 ? 'now decaying' : 'now'} />
    </svg>
  )
}

export function supportSentence(p: ConceptProjection): string {
  const s = p.support
  const parts: string[] = []
  parts.push(`${s.independentChecks} independent check${s.independentChecks === 1 ? '' : 's'}`)
  parts.push(`${s.coldRecalls} cold recall${s.coldRecalls === 1 ? '' : 's'}`)
  if (s.checks > s.qualifiedPasses) parts.push(`${s.checks - s.qualifiedPasses} not counted`)
  return parts.join(', ')
}

export function relativeTime(ms: number, now = Date.now()): string {
  const d = (now - ms) / 1000
  if (Math.abs(d) < 60) return 'just now'
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (Math.abs(d) < 3600) return fmt.format(-Math.round(d / 60), 'minute')
  if (Math.abs(d) < 86400) return fmt.format(-Math.round(d / 3600), 'hour')
  return fmt.format(-Math.round(d / 86400), 'day')
}
