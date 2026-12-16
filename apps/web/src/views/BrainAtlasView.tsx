import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { List, Loader2, MessageCircleQuestion, Network, Target } from 'lucide-react'
import { api } from '../api/client.ts'
import type { AtlasConcept, AtlasEdge, BrainAtlas, ConceptProjection } from '../api/types.ts'
import { CalibrationReadout } from '../components/CalibrationReadout.tsx'
import { ConceptPanel, Drawer } from '../components/EpistemicLens.tsx'
import { MasteryRing, currentRecall } from '../components/primitives.tsx'

type Filter = 'all' | 'frontier' | 'due' | 'misconceptions'
type Layout = 'graph' | 'monograph'

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'frontier', label: 'Frontier' },
  { id: 'due', label: 'Due review' },
  { id: 'misconceptions', label: 'Misconceptions' },
]

const PREREQ = new Set(['hard', 'soft', 'refines'])

interface Pos {
  x: number
  y: number
}

/** Longest-path layering over prerequisite edges, then two barycentre sweeps to reduce crossings. */
function layoutDag(concepts: AtlasConcept[], edges: AtlasEdge[], vertical: boolean, width: number) {
  const ids = concepts.map((c) => c.id)
  const known = new Set(ids)
  const prereq = edges.filter((e) => PREREQ.has(e.kind) && known.has(e.src) && known.has(e.dst))
  const preds = new Map<string, string[]>()
  for (const e of prereq) preds.set(e.dst, [...(preds.get(e.dst) ?? []), e.src])
  const layer = new Map<string, number>()
  const visit = (id: string, stack: Set<string>): number => {
    if (layer.has(id)) return layer.get(id)!
    if (stack.has(id)) return 0
    stack.add(id)
    const l = Math.max(-1, ...(preds.get(id) ?? []).map((p) => visit(p, stack))) + 1
    stack.delete(id)
    layer.set(id, l)
    return l
  }
  for (const id of ids) visit(id, new Set())
  const depth = Math.max(0, ...layer.values()) + 1
  const layers: string[][] = Array.from({ length: depth }, () => [])
  for (const id of ids) layers[layer.get(id)!]!.push(id)

  const order = new Map<string, number>()
  layers.forEach((l) => l.forEach((id, i) => order.set(id, i)))
  const succ = new Map<string, string[]>()
  for (const e of prereq) succ.set(e.src, [...(succ.get(e.src) ?? []), e.dst])
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0
    const seq = down ? layers.slice(1) : layers.slice(0, -1).reverse()
    for (const l of seq) {
      const bary = (id: string) => {
        const nb = (down ? preds.get(id) : succ.get(id)) ?? []
        return nb.length ? nb.reduce((s, n) => s + order.get(n)!, 0) / nb.length : order.get(id)!
      }
      l.sort((a, b) => bary(a) - bary(b))
      l.forEach((id, i) => order.set(id, i))
    }
  }

  const tallest = Math.max(1, ...layers.map((l) => l.length))
  const along = vertical ? 136 : Math.max(180, Math.min(235, (width - 120) / Math.max(1, depth - 1 || 1)))
  const across = vertical ? Math.max(104, Math.min(156, (width - 60) / tallest)) : 142
  const pos = new Map<string, Pos>()
  layers.forEach((l, li) => {
    const offset = ((tallest - l.length) * across) / 2
    l.forEach((id, i) => {
      const a = 78 + li * along,
        b = 76 + offset + i * across
      pos.set(id, vertical ? { x: b, y: a } : { x: a, y: b })
    })
  })
  const w = vertical ? 76 * 2 + (tallest - 1) * across + 40 : 156 + (depth - 1) * along
  const h = vertical ? 156 + (depth - 1) * along : 80 + tallest * across + 34
  return { pos, layer, w: Math.max(w, 320), h, prereq }
}

export function BrainAtlasView({
  initialGoalId,
  onSummon,
}: {
  initialGoalId: string | null
  onSummon: (conceptId: string, goalId: string | null) => void
}) {
  const [goalId, setGoalId] = useState<string | null>(initialGoalId)
  const [atlas, setAtlas] = useState<BrainAtlas | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [layout, setLayout] = useState<Layout>('graph')
  const [selected, setSelected] = useState<string | null>(null)
  const [width, setWidth] = useState(1000)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    setError(null)
    api
      .atlas(goalId)
      .then((a) => {
        if (!alive) return
        setAtlas(a)
        if (!goalId && a.activeGoalId) setGoalId(a.activeGoalId)
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [goalId])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [layout, atlas !== null])

  const vertical = width < 630
  const concepts = atlas?.concepts ?? []
  const graph = useMemo(() => layoutDag(concepts, atlas?.edges ?? [], vertical, width), [concepts, atlas?.edges, vertical, width])

  const frontier = useMemo(() => new Set(atlas?.frontier.frontierConceptIds ?? []), [atlas])
  const review = useMemo(() => new Set(atlas?.frontier.reviewQueueIds ?? []), [atlas])

  const matches = (c: AtlasConcept): boolean => {
    switch (filter) {
      case 'all':
        return true
      case 'frontier':
        return frontier.has(c.id) || c.inFrontier
      case 'due':
        return review.has(c.id) || Boolean(c.projection.recallState?.due)
      case 'misconceptions':
        return c.projection.claims.some((k) => k.status !== 'resolved')
    }
  }

  const replaceProjection = (p: ConceptProjection) =>
    setAtlas((a) => (a ? { ...a, concepts: a.concepts.map((c) => (c.id === p.conceptId ? { ...c, projection: p } : c)) } : a))

  const sel = concepts.find((c) => c.id === selected) ?? null
  const counts = {
    all: concepts.length,
    frontier: concepts.filter((c) => frontier.has(c.id) || c.inFrontier).length,
    due: concepts.filter((c) => review.has(c.id) || c.projection.recallState?.due).length,
    misconceptions: concepts.filter((c) => c.projection.claims.some((k) => k.status !== 'resolved')).length,
  }

  return (
    <div className={`atlas ${selected ? 'inspecting' : ''}`}>
      <header className="atlas-head">
        <div>
          <span className="kicker accent">Brain Atlas{atlas ? ` · rev ${atlas.graphRevision}` : ''}</span>
          <h1 className="stoa">Where each idea stands</h1>
        </div>
        <div className="atlas-controls">
          {atlas && atlas.goals.length > 0 && (
            <label className="select-pill">
              <Target size={14} aria-hidden="true" />
              <span className="sr-only">Goal</span>
              <select value={goalId ?? ''} onChange={(e) => setGoalId(e.target.value || null)}>
                <option value="">Every concept</option>
                {atlas.goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="segmented" role="radiogroup" aria-label="Atlas layout">
            <button type="button" role="radio" aria-checked={layout === 'graph'} className={layout === 'graph' ? 'on' : ''} onClick={() => setLayout('graph')}>
              <Network size={14} aria-hidden="true" /> Graph
            </button>
            <button type="button" role="radio" aria-checked={layout === 'monograph'} className={layout === 'monograph' ? 'on' : ''} onClick={() => setLayout('monograph')}>
              <List size={14} aria-hidden="true" /> Monograph
            </button>
          </div>
        </div>
      </header>

      <div className="filters" role="toolbar" aria-label="Filter concepts">
        {FILTERS.map((f) => (
          <button type="button" key={f.id} className={`pill ${filter === f.id ? 'on' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
            <span className="mono">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      <CalibrationReadout refreshKey={atlas?.asOf} />

      {error && <p className="hint warn">{error}</p>}
      {!atlas && !error && (
        <div className="loading-thread">
          <Loader2 size={18} className="spin" aria-hidden="true" /> Reading the ledger…
        </div>
      )}
      {atlas && concepts.length === 0 && <p className="hint">No concepts yet. Begin an inquiry and they will appear here as Socrates maps the subject.</p>}

      {atlas && concepts.length > 0 && layout === 'graph' && (
        <div className="atlas-sheet" ref={box}>
          <div className="atlas-scroll">
          <div className="atlas-canvas" style={{ width: graph.w, height: graph.h }}>
            <svg className="atlas-edges" width={graph.w} height={graph.h} aria-hidden="true">
              <defs>
                <marker id="route-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" className="route-head" />
                </marker>
              </defs>
              {(atlas.edges ?? []).map((e, i) => {
                const a = graph.pos.get(e.src),
                  b = graph.pos.get(e.dst)
                if (!a || !b) return null
                const route = PREREQ.has(e.kind) && (frontier.has(e.dst) || concepts.find((c) => c.id === e.dst)?.isGoalTarget) && concepts.find((c) => c.id === e.src)?.projection.ready
                const dimmed = filter !== 'all' && !(matches(concepts.find((c) => c.id === e.src)!) || matches(concepts.find((c) => c.id === e.dst)!))
                const span = Math.abs((graph.layer.get(e.dst) ?? 0) - (graph.layer.get(e.src) ?? 0))
                let pathD: string
                if (span > 1 && !vertical) {
                  const midY = graph.h / 2
                  const bow = a.y <= midY ? -64 : 64
                  pathD = `M${a.x} ${a.y} C${a.x + (b.x - a.x) * 0.35} ${a.y + bow} ${a.x + (b.x - a.x) * 0.65} ${b.y + bow} ${b.x} ${b.y}`
                } else {
                  const mid = vertical ? `C${a.x} ${(a.y + b.y) / 2} ${b.x} ${(a.y + b.y) / 2}` : `C${(a.x + b.x) / 2} ${a.y} ${(a.x + b.x) / 2} ${b.y}`
                  pathD = `M${a.x} ${a.y}${mid} ${b.x} ${b.y}`
                }
                return (
                  <path
                    key={i}
                    d={pathD}
                    className={`edge k-${e.kind} ${route ? 'route' : ''} ${dimmed ? 'dim' : ''}`}
                    markerEnd={route ? 'url(#route-arrow)' : undefined}
                  >
                    <title>{e.rationale}</title>
                  </path>
                )
              })}
            </svg>
            {concepts.map((c) => {
              const p = graph.pos.get(c.id)
              if (!p) return null
              const recall = currentRecall(c.projection.recallState)
              const decaying = recall !== null && recall < 0.75
              const fractured = c.projection.claims.some((k) => k.status === 'active' || k.status === 'challenged')
              return (
                <button
                  type="button"
                  key={c.id}
                  className={`concept ${c.isGoalTarget ? 'goal' : ''} ${c.projection.assessed ? 'verified' : 'ghost'} ${decaying ? 'due' : ''} ${matches(c) ? '' : 'dim'} ${selected === c.id ? 'selected' : ''} ${frontier.has(c.id) ? 'frontier' : ''}`}
                  style={{ left: p.x, top: p.y }}
                  onClick={() => setSelected(c.id)}
                  aria-label={`${c.title}. ${c.projection.assessed ? `Level ${c.projection.level} of 5` : 'Unassessed'}${c.isGoalTarget ? `, goal target ${c.targetLevel}` : ''}${decaying ? `, recall ${Math.round(recall! * 100)} percent` : ''}${fractured ? ', active misconception' : ''}`}
                >
                  <MasteryRing level={c.projection.level} assessed={c.projection.assessed} size={46} decaying={decaying} contested={fractured} />
                  <span className="label">{c.title}</span>
                  {c.isGoalTarget && <span className="target mono">→ {c.targetLevel}/5</span>}
                  {decaying && <span className="retrieval mono">R {Math.round(recall! * 100)}%</span>}
                </button>
              )
            })}
          </div>
          </div>
          <footer className="legend" aria-label="Legend">
            <span>
              <i className="solid" />
              Verified
            </span>
            <span>
              <i className="infer" />
              Inferred / unassessed
            </span>
            <span>
              <i className="decay" />R &lt; 75%
            </span>
            <span>
              <i className="fracture" />
              Misconception
            </span>
            <span>
              <i className="path" />
              Frontier route
            </span>
          </footer>
        </div>
      )}

      {atlas && concepts.length > 0 && layout === 'monograph' && (
        <ol className="monograph" ref={box as never}>
          {[...concepts]
            .sort((a, b) => (graph.pos.get(a.id)?.x ?? 0) - (graph.pos.get(b.id)?.x ?? 0) || a.title.localeCompare(b.title))
            .map((c, i) => {
              const recall = currentRecall(c.projection.recallState)
              return (
                <li key={c.id} className={matches(c) ? '' : 'dim'}>
                  <button type="button" className="mono-row" onClick={() => setSelected(c.id)}>
                    <span className="mono idx">{String(i + 1).padStart(2, '0')}</span>
                    <MasteryRing level={c.projection.level} assessed={c.projection.assessed} size={30} decaying={recall !== null && recall < 0.75} />
                    <span className="mono-body">
                      <span className="mono-title">
                        {c.title}
                        {c.isGoalTarget && <span className="kicker accent"> &nbsp;target {c.targetLevel}/5</span>}
                      </span>
                      <span className="mono-def">{c.definition}</span>
                    </span>
                    <span className="mono stat">
                      {c.projection.assessed ? `${c.projection.level}/5` : '—/5'}
                      <br />
                      <span className={recall !== null && recall < 0.75 ? 'accent' : 'subtle'}>{recall === null ? 'R —' : `R ${Math.round(recall * 100)}%`}</span>
                    </span>
                  </button>
                </li>
              )
            })}
        </ol>
      )}

      <Drawer open={selected !== null} onClose={() => setSelected(null)} label="Concept inspector" wide>
        {selected && (
          <ConceptPanel
            key={selected}
            conceptId={selected}
            fallbackTitle={sel?.title}
            fallbackProjection={sel?.projection}
            onProjection={replaceProjection}
            showGraph
            onNavigate={setSelected}
            actions={
              <button type="button" className="btn primary" onClick={() => onSummon(selected, goalId)}>
                <MessageCircleQuestion size={15} aria-hidden="true" /> Summon Socrates to probe
              </button>
            }
          />
        )}
      </Drawer>
    </div>
  )
}
