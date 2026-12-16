import { useEffect, useMemo } from 'react'
import { Crosshair } from 'lucide-react'
import { Ticks } from '../components/primitives.tsx'
import type { StageProps } from './types.ts'

/** Rows ordered by prerequisite depth so the map reads from foundations to the goal. */
export function SkillMapStage({ spec, disabled, emit, onAnswer, onSummary }: StageProps<'skill-map'>) {
  const depth = useMemo(() => {
    const d = new Map<string, number>()
    const preds = new Map<string, string[]>()
    for (const e of spec.edges) preds.set(e.dst, [...(preds.get(e.dst) ?? []), e.src])
    const visit = (id: string, seen: Set<string>): number => {
      if (d.has(id)) return d.get(id)!
      if (seen.has(id)) return 0
      seen.add(id)
      const v = Math.max(-1, ...(preds.get(id) ?? []).map((p) => visit(p, seen))) + 1
      d.set(id, v)
      return v
    }
    for (const r of spec.rows) visit(r.conceptId, new Set())
    return d
  }, [spec])

  useEffect(() => {
    onAnswer(null)
    const met = spec.rows.filter((r) => r.level >= 4).length
    onSummary(`${met} of ${spec.rows.length} concepts at independent use or above`)
  }, [spec, onAnswer, onSummary])

  const rows = [...spec.rows].sort((a, b) => (depth.get(a.conceptId) ?? 0) - (depth.get(b.conceptId) ?? 0))
  return (
    <ul className="stage-visual skillmap">
      {rows.map((r) => (
        <li key={r.conceptId} className={r.focus ? 'focus' : ''} style={{ paddingInlineStart: 12 + (depth.get(r.conceptId) ?? 0) * 14 }}>
          <button
            type="button"
            className="skillmap-row"
            disabled={disabled}
            onClick={() => emit({ op: 'focus-concept', data: { conceptId: r.conceptId } })}
            aria-label={`${r.title}, ${r.assessed ? `level ${r.level} of 5` : 'unassessed'}${r.focus ? ', current focus' : ''}. Focus here`}
          >
            {r.focus ? <Crosshair size={13} aria-hidden="true" className="accent" /> : <span className="dot" aria-hidden="true" />}
            <span className="title">{r.title}</span>
            <Ticks level={r.level} assessed={r.assessed} tone={r.focus ? 'accent' : 'sage'} />
            <span className="mono lvl">{r.assessed ? `${r.level}/5` : '—/5'}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
