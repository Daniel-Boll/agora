import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlignLeft, RotateCcw, Shapes, ShieldAlert } from 'lucide-react'
import { api } from '../api/client.ts'
import {
  DECLARATIVE_LIMITS,
  RESIZE_BOUNDS,
  StagePreflightError,
  clampStageHeight,
  compileStageBootstrap,
  isValidHello,
  newMountChallenge,
  randomBytes,
  sanitizeStageTheme,
  toHex,
  validateFrameAction,
  verifyDeclarativeSpec,
  type HostToFrame,
  type StageTheme,
  type StateValue,
} from '@agora/stage-runtime'

export interface DeclarativeAction {
  op: string
  data: Record<string, StateValue>
}

interface Props {
  /** Untrusted declarative scene; preflight runs again here before anything mounts. */
  spec: unknown
  /**
   * Hex manifest hash of a scene the daemon has verified and registered. When given, the frame loads from
   * `GET /api/stage/frame/:hash`, so its CSP arrives as a real response header rather than only a `<meta>` tag.
   * Without it the host compiles the scene itself into `srcdoc`.
   */
  frameHash?: string
  /** Host-owned caption and text equivalent. Fall back to the spec's own when omitted. */
  title?: string
  alt?: string
  /** Defaults to following `<html data-theme>`. */
  theme?: 'light' | 'dark'
  /** Freeze the frame (past turn, submitted answer, closed probe). */
  disabled?: boolean
  /** Validated semantic actions. A frame message never asserts a learner's answer or a pass. */
  onAction?: (action: DeclarativeAction, meta: { mount: string; seq: number }) => void
  onStatus?: (status: MountStatus) => void
}

export type MountStatus = 'mounting' | 'ready' | 'failed'

const HELLO_TIMEOUT_MS = 5000
const THEME_KEYS = ['bg', 'card', 'fg', 'muted', 'accent', 'border', 'line', 'sage', 'quiet', 'warm', 'leaf'] as const
const PERMISSIONS =
  "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; payment 'none'; usb 'none'; serial 'none'; bluetooth 'none'"

function readTheme(scheme: 'light' | 'dark', rev: number): StageTheme {
  const css = getComputedStyle(document.documentElement)
  const raw: Partial<StageTheme> = { rev, scheme, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches }
  for (const k of THEME_KEYS) raw[k] = css.getPropertyValue(`--${k}`).trim()
  return sanitizeStageTheme(raw)
}

function specText(spec: unknown, key: 'title' | 'alt'): string | undefined {
  if (spec && typeof spec === 'object' && typeof (spec as Record<string, unknown>)[key] === 'string') return (spec as Record<string, string>)[key]
  return undefined
}

/**
 * Hosts one Tier 2 declarative scene in `<iframe sandbox="allow-scripts">` (opaque origin, no same-origin, forms,
 * popups or navigation). The fixed bootstrap is pinned by CSP hash. Per mount the host generates a 128-bit
 * challenge; the frame creates a dedicated MessageChannel and posts `hello` with one port. The host accepts it
 * once, only from this iframe's exact window with origin "null", then talks over that port alone.
 */
function useDocumentTheme(): 'light' | 'dark' {
  const read = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const [theme, setTheme] = useState<'light' | 'dark'>(read)
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(read()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])
  return theme
}

/** Where the frame document comes from, plus the mount binding its `hello` must echo. */
type Prepared = { ok: true; mount: string; challenge: string; frame: { srcDoc: string } | { src: string } } | { ok: false; message: string }

function prepare(spec: unknown, frameHash: string | undefined, theme: 'light' | 'dark'): Prepared {
  try {
    if (frameHash !== undefined) {
      // The daemon verified this scene when it registered it; check again before pointing a frame at it.
      const checked = verifyDeclarativeSpec(spec)
      if (!checked.ok) return { ok: false, message: `Scene failed preflight (${checked.errors[0]?.code ?? 'invalid'}).` }
      if (checked.manifestHash !== `sha256:${frameHash}`) return { ok: false, message: 'Scene does not match its registered frame.' }
      const mount = `m-${toHex(randomBytes(8))}`
      const challenge = newMountChallenge()
      return { ok: true, mount, challenge, frame: { src: api.stageFrameUrl(frameHash, mount, challenge) } }
    }
    const parentOrigin = /^https?:\/\//.test(location.origin) ? location.origin : undefined
    const stage = compileStageBootstrap(spec, { parentOrigin, theme: readTheme(theme, 0) })
    return { ok: true, mount: stage.mount, challenge: stage.challenge, frame: { srcDoc: stage.html } }
  } catch (e) {
    if (e instanceof StagePreflightError) return { ok: false, message: `Scene failed preflight (${e.errors[0]?.code ?? 'invalid'}).` }
    return { ok: false, message: 'Scene could not be prepared.' }
  }
}

export function DeclarativeStage({ spec, frameHash, title, alt, theme: themeProp, disabled = false, onAction, onStatus }: Props) {
  const documentTheme = useDocumentTheme()
  const theme = themeProp ?? documentTheme
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const portRef = useRef<MessagePort | null>(null)
  const outSeq = useRef(0)
  const inSeq = useRef(0)
  const themeRev = useRef(0)
  const loads = useRef(0)
  const actionTimes = useRef<number[]>([])
  const actionTotal = useRef(0)
  const sizing = useRef({ last: 0, dir: 0, reversals: 0, lastAt: 0, locked: false })
  const onActionRef = useRef(onAction)
  const onStatusRef = useRef(onStatus)
  const disabledRef = useRef(disabled)
  onActionRef.current = onAction
  onStatusRef.current = onStatus
  disabledRef.current = disabled

  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState<MountStatus>('mounting')
  const [problem, setProblem] = useState<string | null>(null)
  const [height, setHeight] = useState<number>(RESIZE_BOUNDS.min + 120)
  const [textView, setTextView] = useState(false)
  const [actions, setActions] = useState(0)

  const caption = title ?? specText(spec, 'title') ?? 'Interactive scene'
  const fallback = alt ?? specText(spec, 'alt') ?? 'No text description was provided.'

  // A fresh challenge, nonce and mount id per generation. Preflight failure renders the text fallback.
  // Theme changes are synced over the channel, not by recompiling.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const compiled = useMemo(() => prepare(spec, frameHash, theme), [spec, frameHash, generation])

  const report = useCallback((s: MountStatus, message: string | null = null) => {
    setStatus(s)
    setProblem(message)
    onStatusRef.current?.(s)
    if (s === 'failed') setTextView(true)
  }, [])

  const post = useCallback(
    <T extends HostToFrame['type']>(type: T, body: Extract<HostToFrame, { type: T }>['body']) => {
      const port = portRef.current
      if (!port || !compiled.ok) return
      outSeq.current += 1
      port.postMessage({ v: 1, mount: compiled.mount, seq: outSeq.current, type, body })
    },
    [compiled],
  )

  const revoke = useCallback(
    (message: string | null) => {
      const port = portRef.current
      portRef.current = null
      if (port) {
        try {
          port.postMessage({ v: 1, mount: compiled.ok ? compiled.mount : '', seq: outSeq.current + 1, type: 'dispose', body: {} })
        } catch {
          /* already closed */
        }
        port.onmessage = null
        port.close()
      }
      if (message) report('failed', message)
    },
    [compiled, report],
  )

  const applyHeight = useCallback((reported: number) => {
    const s = sizing.current
    if (s.locked) return
    const next = clampStageHeight(reported, window.innerHeight)
    const delta = next - s.last
    if (Math.abs(delta) < RESIZE_BOUNDS.jitterPx) return
    const now = performance.now()
    const dir = Math.sign(delta)
    if (s.dir !== 0 && dir !== s.dir && now - s.lastAt < 1200) s.reversals += 1
    else if (now - s.lastAt >= 1200) s.reversals = 0
    s.dir = dir
    s.lastAt = now
    s.last = next
    // Stop oscillation after repeated reversals: keep the larger height and let the frame scroll internally.
    if (s.reversals >= 4) {
      s.locked = true
      setHeight((h) => Math.max(h, next))
      return
    }
    setHeight(next)
  }, [])

  // Bootstrap listener: accept exactly one hello for this mount, then drop the listener. A layout effect, so the
  // listener exists before the srcdoc document can run.
  useLayoutEffect(() => {
    if (!compiled.ok) {
      report('failed', compiled.message)
      return
    }
    const { mount, challenge } = compiled
    let used = false
    outSeq.current = 0
    inSeq.current = 0
    loads.current = 0
    actionTimes.current = []
    actionTotal.current = 0
    sizing.current = { last: 0, dir: 0, reversals: 0, lastAt: 0, locked: false }
    setActions(0)
    report('mounting')

    const onPortMessage = (e: MessageEvent) => {
      const m = e.data as { v?: unknown; mount?: unknown; seq?: unknown; type?: unknown; body?: unknown } | null
      if (!m || typeof m !== 'object' || m.v !== 1 || m.mount !== mount || typeof m.seq !== 'number' || !Number.isSafeInteger(m.seq)) return
      if (m.seq <= inSeq.current) return // duplicate or replay
      if (m.seq !== inSeq.current + 1) {
        // A gap means lost or forged traffic: freeze and fall back rather than guess.
        post('freeze', { frozen: true })
        revoke('The scene lost sync and was frozen.')
        return
      }
      inSeq.current = m.seq
      switch (m.type) {
        case 'ready':
          report('ready')
          break
        case 'resize': {
          const h = (m.body as { height?: unknown } | null)?.height
          if (typeof h === 'number') applyHeight(h)
          break
        }
        case 'action': {
          if (disabledRef.current) return
          const action = validateFrameAction(m.body)
          if (!action) return
          const now = performance.now()
          actionTimes.current = actionTimes.current.filter((t) => now - t < 1000)
          if (actionTimes.current.length >= DECLARATIVE_LIMITS.actionsPerSecond || actionTotal.current >= DECLARATIVE_LIMITS.actionsPerAttempt) return
          actionTimes.current.push(now)
          actionTotal.current += 1
          setActions(actionTotal.current)
          post('ack', { seq: m.seq })
          onActionRef.current?.(action, { mount, seq: m.seq })
          break
        }
        case 'error':
          report('failed', 'The scene reported a runtime error.')
          break
        default:
          break
      }
    }

    const onWindowMessage = (e: MessageEvent) => {
      const frame = iframeRef.current
      if (used || !frame || e.source !== frame.contentWindow) return
      if (e.origin !== 'null') return
      if (!isValidHello(e.data, { mount, challenge })) return
      if (e.ports.length !== 1) return
      used = true
      window.removeEventListener('message', onWindowMessage)
      window.clearTimeout(timer)
      const port = e.ports[0]!
      portRef.current = port
      port.onmessage = onPortMessage
      themeRev.current += 1
      post('theme', readTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', themeRev.current))
      if (disabledRef.current) post('freeze', { frozen: true })
    }

    window.addEventListener('message', onWindowMessage)
    const timer = window.setTimeout(() => {
      if (!used) {
        window.removeEventListener('message', onWindowMessage)
        report('failed', 'The scene did not start.')
      }
    }, HELLO_TIMEOUT_MS)
    return () => {
      window.removeEventListener('message', onWindowMessage)
      window.clearTimeout(timer)
      revoke(null)
    }
  }, [compiled, post, revoke, report, applyHeight])

  // Theme sync: wait a frame so [data-theme] custom properties resolve, then send a newer revision.
  useEffect(() => {
    if (!portRef.current) return
    const id = requestAnimationFrame(() => {
      themeRev.current += 1
      post('theme', readTheme(theme, themeRev.current))
    })
    return () => cancelAnimationFrame(id)
  }, [theme, post])

  useEffect(() => {
    post('freeze', { frozen: disabled })
  }, [disabled, post, status])

  const reload = () => {
    revoke(null)
    setTextView(false)
    setGeneration((g) => g + 1)
  }

  return (
    <figure className={`stage-frame declarative-stage ${textView ? 'text-view' : ''} ${disabled ? 'record' : 'live'}`} aria-label={caption}>
      <header className="stage-head">
        <div className="stage-title">
          <Shapes size={15} aria-hidden="true" className="stage-glyph" />
          <h3>{caption}</h3>
          <span className="term mono">Scene</span>
          <span className="term mono subtle" title="Sandboxed, script-hash pinned, no network">
            sandboxed
          </span>
        </div>
        <div className="stage-tools">
          <button type="button" className={`btn ghost sm ${textView ? 'on' : ''}`} aria-pressed={textView} onClick={() => setTextView((t) => !t)}>
            <AlignLeft size={14} aria-hidden="true" /> Text view
          </button>
          <button type="button" className="btn ghost sm" onClick={reload} title="Remount with a fresh challenge">
            <RotateCcw size={14} aria-hidden="true" /> Reload
          </button>
        </div>
      </header>

      {textView && (
        <div className="stage-alt" role="document">
          {fallback}
        </div>
      )}

      <div className="stage-body declarative-body" hidden={status === 'failed'}>
        {compiled.ok && (
          <iframe
            key={compiled.mount}
            ref={iframeRef}
            title={caption}
            className="declarative-frame"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow={PERMISSIONS}
            {...compiled.frame}
            style={{ height }}
            onLoad={() => {
              loads.current += 1
              // The frame may never navigate or reload itself; a second load revokes the mount.
              if (loads.current > 1) revoke('The scene tried to reload and was disconnected.')
            }}
          />
        )}
      </div>

      <footer className="stage-foot">
        <span className="stage-summary">
          <i className="sq" aria-hidden="true" />
          <span aria-live="polite">
            {status === 'failed'
              ? (problem ?? 'Scene unavailable.')
              : status === 'mounting'
                ? 'Preparing the scene…'
                : disabled
                  ? 'Recorded scene'
                  : 'Explore freely; nothing is graded here.'}
          </span>
          {actions > 0 && <span className="mono subtle">· {actions} action{actions === 1 ? '' : 's'}</span>}
          {status === 'failed' && <ShieldAlert size={13} aria-hidden="true" className="warn" />}
        </span>
      </footer>
    </figure>
  )
}
