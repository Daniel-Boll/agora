import { useEffect, useId, useRef, useState } from 'react'
import { Box, Dices, RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import type { SocratesMood } from '@agora/contracts'
import {
  DEFAULT_SETTINGS,
  DITHER_MODES,
  MOODS,
  buildRelief,
  createPortrait,
  loadBakedRelief,
  type Relief,
  type DitherMode,
  type MoodIndex,
  type PortraitRenderer,
  type PortraitSettings,
} from './sculpture.ts'

type Tunable = Omit<PortraitSettings, 'mood'>
const STORE = 'agora.portrait'
const SOURCE_STORE = 'agora.portrait.source'
type ReliefSource = 'sculpt' | 'procedural'

function loadSource(): ReliefSource {
  try {
    return localStorage.getItem(SOURCE_STORE) === 'procedural' ? 'procedural' : 'sculpt'
  } catch {
    return 'sculpt'
  }
}

function loadTuning(): Tunable {
  const { mood: _mood, ...base } = DEFAULT_SETTINGS
  try {
    const raw = localStorage.getItem(STORE)
    if (raw) return { ...base, ...(JSON.parse(raw) as Partial<Tunable>) }
  } catch {
    /* private mode */
  }
  return base
}

export const MOOD_LABEL: Record<SocratesMood, string> = {
  contemplative: 'Contemplative',
  probing: 'Probing',
  skeptical: 'Skeptical',
  breakthrough: 'Breakthrough',
}

interface Props {
  mood: SocratesMood
  /** Changing this re-reads the stone and etch pigments. */
  theme: string
  /** Show the astrolabe drafting behind the bust (Direction B theatre). */
  astrolabe?: boolean
  tunable?: boolean
  className?: string
}

/**
 * Live dithered marble bust. The relief is carved once (≈ a few hundred ms) after first paint and shared by every
 * instance; each canvas then only re-lights and re-quantizes.
 */
export function SocratesPortrait({ mood, theme, astrolabe = true, tunable = true, className }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<PortraitRenderer | null>(null)
  const [carved, setCarved] = useState(false)
  const [tuning, setTuning] = useState<Tunable>(loadTuning)
  const [open, setOpen] = useState(false)
  /** Real Blender normal / AO / depth passes from Aquarium, when the page found them. */
  const [baked, setBaked] = useState<Relief | null>(null)
  const [source, setSource] = useState<ReliefSource>(loadSource)
  const panelId = useId()
  const moodIndex = MOODS.indexOf(mood) as MoodIndex

  useEffect(() => {
    let cancelled = false
    const start = () => {
      if (cancelled || !canvasRef.current) return
      const relief = buildRelief()
      if (cancelled || !canvasRef.current) return
      renderer.current = createPortrait(canvasRef.current, relief, { ...loadTuning(), mood: moodIndex })
      setCarved(true)
    }
    // Let the shell paint before carving the stone.
    const handle = window.setTimeout(start, 30)
    return () => {
      cancelled = true
      window.clearTimeout(handle)
      renderer.current?.destroy()
      renderer.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Probe for baked passes after the procedural bust is up; first paint never waits on the network.
  useEffect(() => {
    if (!carved) return
    let cancelled = false
    const run = () =>
      void loadBakedRelief().then((found) => {
        if (!cancelled && found) setBaked(found.relief)
      })
    const idle = window.requestIdleCallback?.(run, { timeout: 1500 })
    const timer = idle === undefined ? window.setTimeout(run, 200) : undefined
    return () => {
      cancelled = true
      if (idle !== undefined) window.cancelIdleCallback?.(idle)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [carved])

  useEffect(() => {
    if (!renderer.current) return
    renderer.current.setRelief(baked && source === 'sculpt' ? baked : buildRelief())
    try {
      localStorage.setItem(SOURCE_STORE, source)
    } catch {
      /* ignore */
    }
  }, [baked, source, carved])

  useEffect(() => {
    renderer.current?.update({ mood: moodIndex })
  }, [moodIndex, carved])

  useEffect(() => {
    // Wait a frame so the new [data-theme] custom properties have resolved.
    const id = requestAnimationFrame(() => renderer.current?.refreshColors())
    return () => cancelAnimationFrame(id)
  }, [theme, carved])

  useEffect(() => {
    renderer.current?.update(tuning)
    try {
      localStorage.setItem(STORE, JSON.stringify(tuning))
    } catch {
      /* ignore */
    }
  }, [tuning, carved])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const set = <K extends keyof Tunable>(key: K, value: Tunable[K]) => setTuning((t) => ({ ...t, [key]: value }))
  const randomize = () => {
    const int = (n: number) => Math.floor(Math.random() * n)
    setTuning({
      mode: int(4) as DitherMode,
      angle: int(151) - 75,
      contrast: 80 + int(76),
      pixel: (1 + int(3)) as 1 | 2 | 3,
      drift: int(81),
    })
  }
  const reset = () => {
    const { mood: _mood, ...base } = DEFAULT_SETTINGS
    setTuning(base)
  }

  return (
    <div className={`theatre ${className ?? ''}`} data-mood={mood}>
      {astrolabe && (
        <svg className="astrolabe" aria-hidden="true" viewBox="0 0 500 450" preserveAspectRatio="xMidYMid slice">
          <circle cx="250" cy="210" r="157" />
          <circle cx="250" cy="210" r="169" strokeDasharray="1 5" strokeWidth="5" />
          <circle cx="250" cy="210" r="189" strokeDasharray="2 5" />
          <circle cx="250" cy="210" r="122" className="astrolabe-inner" />
          <path d="M250 0V450M0 210H500" opacity=".6" strokeDasharray="3 6" />
          <path d="M53 210h16m-8-8v16M431 210h16m-8-8v16M250 14v15m-8-8h16" />
          <circle cx="61" cy="210" r="5" />
          <circle cx="439" cy="210" r="5" />
        </svg>
      )}
      <div className="plate" aria-hidden="true" />
      <canvas
        ref={canvasRef}
        width={420}
        height={450}
        className={carved ? 'bust carved' : 'bust'}
        role="img"
        aria-label={`Dithered marble bust of Socrates${baked && source === 'sculpt' ? ' (3D sculpt)' : ''}, ${MOOD_LABEL[mood].toLowerCase()}`}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          renderer.current?.point((e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5)
        }}
        onPointerLeave={() => renderer.current?.point(0, 0)}
      />
      {!carved && <span className="carving mono">Carving relief…</span>}
      {tunable && (
        <>
          <button
            type="button"
            className="icon-btn tune-btn"
            aria-label="Portrait lighting"
            title="Portrait lighting"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
          </button>
          {open && (
            <div className="dialkit enter" id={panelId} role="group" aria-label="Portrait lighting controls">
              <div className="dialkit-head">
                <span className="kicker">Portrait</span>
                <button type="button" className="icon-btn ghost" aria-label="Close tuning" onClick={() => setOpen(false)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              {baked && (
                <div className="dial">
                  <span>
                    Source
                    <Box size={12} aria-hidden="true" />
                  </span>
                  <div className="segmented" role="radiogroup" aria-label="Relief source">
                    {(
                      [
                        ['sculpt', '3D Sculpt'],
                        ['procedural', 'Procedural'],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        type="button"
                        key={value}
                        role="radio"
                        aria-checked={source === value}
                        className={source === value ? 'on' : ''}
                        onClick={() => setSource(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <label className="dial">
                <span>Algorithm</span>
                <select value={tuning.mode} onChange={(e) => set('mode', Number(e.target.value) as DitherMode)}>
                  {DITHER_MODES.map((m, i) => (
                    <option key={m} value={i}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <Dial label="Light angle" unit="°" min={-180} max={180} value={tuning.angle} onChange={(v) => set('angle', v)} />
              <Dial label="Contrast" unit="%" min={60} max={170} value={tuning.contrast} onChange={(v) => set('contrast', v)} />
              <Dial label="Drift" unit="%" min={0} max={100} value={tuning.drift} onChange={(v) => set('drift', v)} />
              <div className="dial">
                <span>Pixel scale</span>
                <div className="segmented" role="radiogroup" aria-label="Pixel scale">
                  {([1, 2, 3] as const).map((p) => (
                    <button
                      type="button"
                      key={p}
                      role="radio"
                      aria-checked={tuning.pixel === p}
                      className={tuning.pixel === p ? 'on' : ''}
                      onClick={() => set('pixel', p)}
                    >
                      {p}px
                    </button>
                  ))}
                </div>
              </div>
              <div className="dialkit-foot">
                <button type="button" className="btn ghost sm" onClick={randomize}>
                  <Dices size={14} aria-hidden="true" /> Randomize
                </button>
                <button type="button" className="btn ghost sm" onClick={reset}>
                  <RotateCcw size={14} aria-hidden="true" /> Reset
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Dial(props: { label: string; unit: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
  const pct = ((props.value - props.min) / (props.max - props.min)) * 100
  return (
    <label className="dial">
      <span>
        {props.label}
        <output className="mono">
          {props.value}
          {props.unit}
        </output>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        value={props.value}
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  )
}
