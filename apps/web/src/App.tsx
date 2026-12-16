import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, PlugZap, RefreshCw } from 'lucide-react'
import { api, newRequestId, type AuthState } from './api/client.ts'
import type { Ambiguity, BrainOverview, ProvidersResponse, Resolution, SessionDetail } from './api/types.ts'
import { EpistemicLens } from './components/EpistemicLens.tsx'
import { McpGrantsModal } from './components/McpGrantsModal.tsx'
import { PairingModal } from './components/PairingModal.tsx'
import { AgoraMark } from './components/primitives.tsx'
import { TopBar, type View } from './components/TopBar.tsx'
import { useSession } from './lib/useSession.ts'
import { BrainAtlasView } from './views/BrainAtlasView.tsx'
import { SymposiumView } from './views/SymposiumView.tsx'

type Theme = 'light' | 'dark'

function readRoute(): { view: View; sessionId: string | null } {
  const h = location.hash.replace(/^#\/?/, '')
  if (h.startsWith('atlas')) return { view: 'atlas', sessionId: new URLSearchParams(h.split('?')[1] ?? '').get('s') }
  if (h.startsWith('s/')) return { view: 'symposium', sessionId: decodeURIComponent(h.slice(2)) || null }
  return { view: 'symposium', sessionId: null }
}

function writeRoute(view: View, sessionId: string | null) {
  const next = view === 'atlas' ? `#/atlas${sessionId ? `?s=${encodeURIComponent(sessionId)}` : ''}` : sessionId ? `#/s/${encodeURIComponent(sessionId)}` : '#/'
  if (location.hash !== next) history.replaceState(null, '', next)
}

export function App() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  const [auth, setAuth] = useState<AuthState>(api.state)
  const initialRoute = useMemo(readRoute, [])
  const [view, setView] = useState<View>(initialRoute.view)
  const [sessionId, setSessionId] = useState<string | null>(initialRoute.sessionId)
  const [seed, setSeed] = useState<SessionDetail | null>(null)
  const [overview, setOverview] = useState<BrainOverview | null>(null)
  const [providers, setProviders] = useState<ProvidersResponse | null>(null)
  const [inquiry, setInquiry] = useState<{ busy: boolean; error: string | null; ambiguities: Ambiguity[] | null }>({
    busy: false,
    error: null,
    ambiguities: null,
  })
  const [lensOpen, setLensOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [lensConcept, setLensConcept] = useState<string | null>(null)
  const pendingFocus = useRef<string | null>(null)

  const session = useSession(sessionId, seed)

  // --- Theme ---------------------------------------------------------------
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('agora.theme', theme)
    } catch {
      /* ignore */
    }
  }, [theme])

  // --- Auth ----------------------------------------------------------------
  useEffect(() => {
    const off = api.onAuth(setAuth)
    void api.bootstrap()
    return () => {
      off()
    }
  }, [])

  const refreshOverview = useCallback(() => {
    api.overview().then(setOverview).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (auth.kind !== 'ready') return
    refreshOverview()
    api.providers().then(setProviders).catch(() => undefined)
  }, [auth.kind, refreshOverview])

  // Overview counts (due reviews, goals met) move with every commit.
  useEffect(() => {
    if (auth.kind === 'ready' && session.turns.length) refreshOverview()
  }, [session.turns.length, auth.kind, refreshOverview])

  useEffect(() => writeRoute(view, sessionId), [view, sessionId])

  // --- Focus requests that wait for their session to load -------------------
  useEffect(() => {
    const target = pendingFocus.current
    if (!target || !session.detail || session.detail.id !== sessionId || session.pending) return
    pendingFocus.current = null
    const latest = session.turns.at(-1)
    void session.submit({
      command: 'focus_concept',
      focusConceptId: target,
      probeId: latest?.openProbeId ?? session.detail.openProbe?.probeId ?? null,
    })
  }, [session.detail, sessionId, session])

  const openSession = useCallback((id: string, detail: SessionDetail | null = null) => {
    setSeed(detail)
    setSessionId(id)
    setView('symposium')
    setInquiry({ busy: false, error: null, ambiguities: null })
  }, [])

  const startInquiry = useCallback(
    async (input: { message: string; targetLevel: 4 | 5; goalId?: string; resolutions?: Record<string, Resolution> }) => {
      setInquiry((s) => ({ ...s, busy: true, error: null }))
      try {
        const res = await api.startInquiry({
          requestId: newRequestId(),
          message: input.message,
          mode: 'course',
          targetLevel: input.targetLevel,
          goalId: input.goalId,
          resolutions: input.resolutions,
        })
        if (res.kind === 'disambiguation') {
          setInquiry({ busy: false, error: null, ambiguities: res.ambiguities })
          return null
        }
        openSession(res.session.id, res.session)
        refreshOverview()
        return res.session
      } catch (e) {
        setInquiry({ busy: false, error: e instanceof Error ? e.message : String(e), ambiguities: null })
        return null
      }
    },
    [openSession, refreshOverview],
  )

  const pickGoal = useCallback(
    (goalId: string) => {
      const existing = overview?.sessions.filter((s) => s.goalId === goalId).sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (existing) openSession(existing.id)
      else {
        const title = overview?.goals.find((g) => g.id === goalId)?.title ?? 'this goal'
        setView('symposium')
        setSessionId(null)
        void startInquiry({ message: `Continue ${title}`, targetLevel: 4, goalId })
      }
    },
    [overview, openSession, startInquiry],
  )

  const summon = useCallback(
    async (conceptId: string, goalId: string | null) => {
      pendingFocus.current = conceptId
      const sameGoal = session.detail && (!goalId || session.detail.goalId === goalId)
      if (sameGoal && sessionId) {
        setView('symposium')
        // Already loaded: the effect fires on the next render.
        setSeed(null)
        return
      }
      const existing = overview?.sessions.filter((s) => !goalId || s.goalId === goalId).sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (existing) openSession(existing.id)
      else if (goalId) {
        setView('symposium')
        await startInquiry({ message: 'Probe my understanding of this concept', targetLevel: 4, goalId })
      }
    },
    [session.detail, sessionId, overview, openSession, startInquiry],
  )

  const selectProvider = useCallback((providerId: string) => {
    api
      .selectProvider(providerId)
      .then(({ active }) => setProviders((p) => (p ? { ...p, active } : p)))
      .catch(() => undefined)
  }, [])

  // --- Lens ------------------------------------------------------------------
  const latest = session.turns.at(-1)
  const focusConceptId = latest?.openProbe?.conceptId ?? session.detail?.openProbe?.conceptId ?? session.detail?.focusConceptId ?? null
  const lensId = lensConcept ?? focusConceptId
  const lensNode = session.skillMap?.nodes.find((n) => n.concept.id === lensId) ?? null

  const goalTitle = session.detail?.goalTitle ?? null
  const blockchainGoalId = overview?.goals.find((g) => /blockchain/i.test(g.title) || /blockchain/i.test(g.id))?.id ?? null

  if (auth.kind === 'unknown') {
    return (
      <div className="splash">
        <AgoraMark size={42} />
        <span className="mono">
          <Loader2 size={14} className="spin" aria-hidden="true" /> Opening the Agorá…
        </span>
      </div>
    )
  }
  if (auth.kind === 'offline') {
    return (
      <div className="splash">
        <AgoraMark size={42} />
        <h1 className="stoa">The daemon is quiet.</h1>
        <p className="lede">
          Start it with <code className="mono">pnpm --filter @agora/daemon dev</code>, then try again.
        </p>
        <p className="hint mono">{auth.message}</p>
        <button type="button" className="btn primary" onClick={() => void api.bootstrap()}>
          <RefreshCw size={15} aria-hidden="true" /> Reconnect
        </button>
      </div>
    )
  }
  if (auth.kind === 'pairing') {
    return (
      <div className="app">
        <PairingModal onPair={async (secret) => void (await api.pair(secret))} />
      </div>
    )
  }

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to dialogue
      </a>
      <TopBar
        view={view}
        onView={setView}
        theme={theme}
        onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        overview={overview}
        activeGoalTitle={goalTitle}
        activeGoalId={session.detail?.goalId ?? null}
        onPickGoal={pickGoal}
        onNewInquiry={() => {
          setSessionId(null)
          setSeed(null)
          setView('symposium')
          setInquiry({ busy: false, error: null, ambiguities: null })
        }}
        providers={providers}
        onProvider={selectProvider}
        lensOpen={lensOpen}
        onLens={() => {
          setLensConcept(null)
          setLensOpen((o) => !o)
        }}
        onMcp={() => setMcpOpen(true)}
      />
      {view === 'symposium' ? (
        <SymposiumView
          session={session}
          sessionId={sessionId}
          theme={theme}
          inquiry={inquiry}
          recent={overview?.sessions ?? []}
          blockchainGoalId={blockchainGoalId}
          onStartInquiry={(i) => void startInquiry(i)}
          onResume={(id) => openSession(id)}
          onInspect={(id) => {
            setLensConcept(id)
            setLensOpen(true)
          }}
          onAtlas={() => setView('atlas')}
        />
      ) : (
        <main id="main" className="atlas-main">
          <BrainAtlasView initialGoalId={session.detail?.goalId ?? null} onSummon={(c, g) => void summon(c, g)} />
        </main>
      )}
      <EpistemicLens
        open={lensOpen}
        onClose={() => setLensOpen(false)}
        conceptId={lensId}
        title={lensNode?.concept.title}
        projection={lensNode?.projection ?? null}
        onProbe={
          sessionId
            ? (id) => {
                setLensOpen(false)
                void summon(id, session.detail?.goalId ?? null)
              }
            : undefined
        }
      />
      {mcpOpen && (
        <McpGrantsModal onClose={() => setMcpOpen(false)} subjects={(overview?.topics ?? []).map((t) => ({ id: t.id, title: t.title }))} />
      )}
      {auth.kind === 'ready' && !session.live && sessionId && session.detail && (
        <span className="conn mono" role="status">
          <PlugZap size={12} aria-hidden="true" /> live stream reconnecting
        </span>
      )}
    </div>
  )
}
