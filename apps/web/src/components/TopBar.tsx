import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Cpu, Eye, Moon, Plug, Plus, Sun } from 'lucide-react'
import type { BrainOverview, ProvidersResponse } from '../api/types.ts'
import { AgoraMark } from './primitives.tsx'

export type View = 'symposium' | 'atlas'

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, close])
  return ref
}

export function TopBar({
  view,
  onView,
  theme,
  onTheme,
  overview,
  activeGoalTitle,
  activeGoalId,
  onPickGoal,
  onNewInquiry,
  providers,
  onProvider,
  lensOpen,
  onLens,
  onMcp,
}: {
  view: View
  onView: (v: View) => void
  theme: 'light' | 'dark'
  onTheme: () => void
  overview: BrainOverview | null
  activeGoalTitle: string | null
  activeGoalId: string | null
  onPickGoal: (goalId: string) => void
  onNewInquiry: () => void
  providers: ProvidersResponse | null
  onProvider: (id: string) => void
  lensOpen: boolean
  onLens: () => void
  /** Opens the external MCP grants dialog. */
  onMcp?: () => void
}) {
  const [goalsOpen, setGoalsOpen] = useState(false)
  const [provOpen, setProvOpen] = useState(false)
  const goalsRef = useDismiss(goalsOpen, () => setGoalsOpen(false))
  const provRef = useDismiss(provOpen, () => setProvOpen(false))
  const active = providers?.providers.find((p) => p.id === providers.active)

  return (
    <header className="topbar">
      <a className="brand" href="#main" aria-label="Agorá">
        <AgoraMark size={28} />
        <span>Agorá</span>
      </a>

      <div className="topic" ref={goalsRef}>
        <button type="button" className="topic-btn" aria-haspopup="listbox" aria-expanded={goalsOpen} onClick={() => setGoalsOpen((o) => !o)}>
          <span className="topic-title">{activeGoalTitle ?? 'Choose an inquiry'}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {goalsOpen && (
          <div className="menu enter" role="listbox" aria-label="Goals">
            {(overview?.goals ?? []).length === 0 && <p className="menu-empty">No goals yet.</p>}
            {overview?.goals.map((g) => (
              <button
                type="button"
                role="option"
                aria-selected={g.id === activeGoalId}
                key={g.id}
                className="menu-item"
                onClick={() => {
                  setGoalsOpen(false)
                  onPickGoal(g.id)
                }}
              >
                <span>{g.title}</span>
                <span className="mono subtle">
                  {g.metCount}/{g.targetCount}
                </span>
                {g.id === activeGoalId && <Check size={14} aria-hidden="true" className="sage" />}
              </button>
            ))}
            <div className="menu-rule" />
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setGoalsOpen(false)
                onNewInquiry()
              }}
            >
              <Plus size={14} aria-hidden="true" /> New inquiry
            </button>
          </div>
        )}
        <button type="button" className="btn ghost sm new-inquiry" onClick={onNewInquiry}>
          <Plus size={14} aria-hidden="true" /> New Inquiry
        </button>
      </div>

      <nav className="segmented view-switch" aria-label="View">
        <button type="button" className={view === 'symposium' ? 'on' : ''} aria-current={view === 'symposium' ? 'page' : undefined} onClick={() => onView('symposium')}>
          Dialogue
        </button>
        <button type="button" className={view === 'atlas' ? 'on' : ''} aria-current={view === 'atlas' ? 'page' : undefined} onClick={() => onView('atlas')}>
          Brain Atlas
          {overview && overview.dueCount > 0 && <span className="due-count mono">{overview.dueCount}</span>}
        </button>
      </nav>

      <div className="topbar-end">
        <div className="provider" ref={provRef}>
          <button type="button" className="pill-btn" aria-haspopup="listbox" aria-expanded={provOpen} onClick={() => setProvOpen((o) => !o)}>
            <Cpu size={14} aria-hidden="true" />
            <span>{active?.label ?? providers?.active ?? overview?.activeProvider ?? 'Provider'}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          {provOpen && providers && (
            <div className="menu right enter" role="listbox" aria-label="Tutor provider">
              {providers.providers.map((p) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={p.id === providers.active}
                  key={p.id}
                  disabled={!p.available}
                  className="menu-item"
                  onClick={() => {
                    setProvOpen(false)
                    onProvider(p.id)
                  }}
                >
                  <span>
                    {p.label}
                    {p.note && <span className="menu-note">{p.note}</span>}
                  </span>
                  <span className={`avail ${p.available ? 'ok' : ''}`}>{p.available ? 'ready' : 'unavailable'}</span>
                  {p.id === providers.active && <Check size={14} aria-hidden="true" className="sage" />}
                </button>
              ))}
            </div>
          )}
        </div>
        {onMcp && (
          <button type="button" className="pill-btn mcp-btn" onClick={onMcp} aria-haspopup="dialog" title="External agent access (MCP)">
            <Plug size={13} aria-hidden="true" />
            <span className="mono">MCP</span>
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={onTheme}
          aria-label={theme === 'dark' ? 'Switch to Athenian Marble (light)' : 'Switch to Nocturnal Symposium (dark)'}
          title={theme === 'dark' ? 'Athenian Marble' : 'Nocturnal Symposium'}
        >
          {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
        </button>
        <button type="button" className={`btn key lens-btn ${lensOpen ? 'on' : ''}`} aria-expanded={lensOpen} onClick={onLens}>
          <Eye size={15} aria-hidden="true" />
          <span>Epistemic Lens</span>
        </button>
      </div>
    </header>
  )
}
