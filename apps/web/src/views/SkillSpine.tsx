import { ArrowUpRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import type { SkillMapSnapshot, SocratesMood } from '@agora/contracts'
import { Ticks } from '../components/primitives.tsx'
import { MOOD_LABEL, SocratesPortrait } from '../components/SocratesPortrait.tsx'

export function spineNodes(map: SkillMapSnapshot | null) {
  if (!map) return []
  const targets = map.goal?.targets.map((t) => t.conceptId)
  const byId = new Map(map.nodes.map((n) => [n.concept.id, n]))
  const base = targets ? targets.map((id) => byId.get(id)).filter((n): n is NonNullable<typeof n> => Boolean(n)) : map.nodes
  const list = base.length ? base : map.nodes
  const allowed = new Set(list.map((n) => n.concept.id))
  const preds = new Map<string, string[]>()
  for (const e of map.edges) {
    if ((e.kind === 'hard' || e.kind === 'soft' || e.kind === 'refines') && allowed.has(e.src) && allowed.has(e.dst))
      preds.set(e.dst, [...(preds.get(e.dst) ?? []), e.src])
  }
  const depth = new Map<string, number>()
  const visit = (id: string, stack: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!
    if (stack.has(id)) return 0
    stack.add(id)
    const d = Math.max(-1, ...(preds.get(id) ?? []).map((p) => visit(p, stack))) + 1
    stack.delete(id)
    depth.set(id, d)
    return d
  }
  for (const n of list) visit(n.concept.id, new Set())
  return [...list].sort((a, b) => (depth.get(a.concept.id) ?? 0) - (depth.get(b.concept.id) ?? 0) || a.concept.title.localeCompare(b.concept.title))
}

/** Direction B's left rail: the astrolabe theatre over the live mastery spine. */
export function SkillSpine({
  mood,
  theme,
  skillMap,
  focusConceptId,
  collapsed,
  onToggle,
  onInspect,
  onAtlas,
}: {
  mood: SocratesMood
  theme: string
  skillMap: SkillMapSnapshot | null
  focusConceptId: string | null
  collapsed: boolean
  onToggle: () => void
  onInspect: (conceptId: string) => void
  onAtlas: () => void
}) {
  const nodes = spineNodes(skillMap)
  const targetLevel = new Map(skillMap?.goal?.targets.map((t) => [t.conceptId, t.level]) ?? [])
  return (
    <aside className={`spine ${collapsed ? 'collapsed' : ''}`} aria-label="Socrates and skill mastery">
      <SocratesPortrait mood={mood} theme={theme} />
      <div className="spine-id">
        <h2>Socrates</h2>
        <span className={`state-label mono m-${mood}`} aria-live="polite">
          <i aria-hidden="true" />
          {MOOD_LABEL[mood]}
        </span>
        <button type="button" className="icon-btn ghost" aria-label={collapsed ? 'Expand skill spine' : 'Collapse skill spine'} aria-expanded={!collapsed} onClick={onToggle}>
          {collapsed ? <ChevronsRight size={15} aria-hidden="true" /> : <ChevronsLeft size={15} aria-hidden="true" />}
        </button>
      </div>
      {!collapsed && (
        <section className="mastery">
          <div className="row-between">
            <span className="kicker">Skill mastery</span>
            <button type="button" className="link-btn sage" onClick={onAtlas}>
              Brain Atlas <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          </div>
          {nodes.length === 0 ? (
            <p className="hint">Skills appear as soon as an inquiry begins.</p>
          ) : (
            <ol className="spine-list">
              {nodes.map((n) => {
                const focus = n.concept.id === focusConceptId
                const p = n.projection
                return (
                  <li key={n.concept.id} className={`${focus ? 'focus' : ''} ${p.assessed ? 'assessed' : 'inferred'}`}>
                    <button type="button" className="spine-row" onClick={() => onInspect(n.concept.id)} aria-label={`${n.concept.title}: ${p.assessed ? `${p.level} of 5` : 'unassessed'}${focus ? ', current focus' : ''}. Open in Epistemic Lens`}>
                      <span className="node" aria-hidden="true" />
                      <span className="title">{n.concept.title}</span>
                      <Ticks level={p.level} assessed={p.assessed} tone={focus ? 'accent' : 'sage'} />
                      <span className="mono lvl">
                        {p.assessed ? p.level : '—'}/{targetLevel.get(n.concept.id) ?? 5}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          )}
          {skillMap && (
            <p className="spine-foot mono">
              {skillMap.scaleProgress}% of goal · rev {skillMap.graphRevision}
            </p>
          )}
        </section>
      )}
    </aside>
  )
}
