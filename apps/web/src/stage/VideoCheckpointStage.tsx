import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlignLeft, Check, Clapperboard, Lock, LockOpen, Loader2 } from 'lucide-react'
import { assertNoLeak, type PublicVideoSpec } from '@agora/stage-runtime'

interface Props {
  /** The daemon's public view. Before unlock it structurally lacks the post-checkpoint source. */
  spec: PublicVideoSpec
  readOnly?: boolean
  /**
   * Host-owned prediction lock. The daemon records the prediction, then returns the unlocked spec (with the
   * post-checkpoint segment). Return nothing to stay locked, e.g. during a diagnostic where reveal is withheld.
   */
  onLockPrediction?: (prediction: string) => Promise<PublicVideoSpec | void>
  /** Semantic observations for the action log. Never graded. */
  onCheckpoint?: (atSec: number) => void
  onRateChange?: (rate: number) => void
}

type Phase = 'watching' | 'checkpoint' | 'locking' | 'locked' | 'revealed'

const RATES = [0.75, 1, 1.25, 1.5] as const

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Tier 3 Stage: a trusted native `<video>` outside any sandbox. The pre-checkpoint cut plays with captions,
 * transcript and speed control; at the checkpoint the host pauses, asks its own question and locks the
 * prediction. Only then does the daemon send the next segment, so scrubbing cannot reveal the answer.
 */
export function VideoCheckpointStage({ spec: initial, readOnly = false, onLockPrediction, onCheckpoint, onRateChange }: Props) {
  const [spec, setSpec] = useState<PublicVideoSpec>(() => {
    assertNoLeak(initial)
    return initial
  })
  const [phase, setPhase] = useState<Phase>(initial.unlocked ? 'locked' : 'watching')
  const [prediction, setPrediction] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [inView, setInView] = useState(false)
  const [rate, setRate] = useState<number>(1)
  const [textView, setTextView] = useState(false)
  const [segment, setSegment] = useState<'pre' | 'post'>('pre')
  const videoRef = useRef<HTMLVideoElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  const noticeId = useId()

  useEffect(() => {
    assertNoLeak(initial)
    setSpec(initial)
    if (initial.unlocked) setPhase((p) => (p === 'watching' || p === 'checkpoint' ? 'locked' : p))
  }, [initial])

  // Lazy: attach sources only when the block nears the viewport.
  useEffect(() => {
    const el = rootRef.current
    if (!el || inView) return
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setInView(true), { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [inView])

  // Inline WebVTT becomes a same-document blob URL; a media reference is used directly.
  const captionsSrc = useMemo(() => {
    const c = spec.captionsVtt
    if (!c) return null
    if (c.startsWith('WEBVTT')) return URL.createObjectURL(new Blob([c], { type: 'text/vtt' }))
    return c
  }, [spec.captionsVtt])
  useEffect(() => () => void (captionsSrc?.startsWith('blob:') && URL.revokeObjectURL(captionsSrc)), [captionsSrc])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate
  }, [rate, segment, inView])

  const src = segment === 'post' && spec.unlocked ? spec.postCheckpointSrc : spec.preCheckpointSrc

  const reachCheckpoint = () => {
    const v = videoRef.current
    if (v && !v.paused) v.pause()
    if (segment === 'pre' && phase === 'watching') {
      setPhase(spec.unlocked ? 'locked' : 'checkpoint')
      onCheckpoint?.(Math.min(spec.checkpointSec, v?.currentTime ?? spec.checkpointSec))
    }
  }

  const lock = async () => {
    const text = prediction.trim()
    if (!text || !onLockPrediction || readOnly) return
    setPhase('locking')
    setError(null)
    try {
      const next = await onLockPrediction(text)
      if (next) {
        assertNoLeak(next)
        setSpec(next)
      }
      setPhase('locked')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Prediction was not recorded')
      setPhase('checkpoint')
    }
  }

  const playRest = () => {
    if (!spec.unlocked) return
    setSegment('post')
    setPhase('revealed')
    requestAnimationFrame(() => void videoRef.current?.play().catch(() => undefined))
  }

  const locked = phase === 'locked' || phase === 'revealed'

  return (
    <figure ref={rootRef} className={`stage-frame video-stage ${textView ? 'text-view' : ''} ${readOnly ? 'record' : 'live'}`} aria-label={spec.title}>
      <header className="stage-head">
        <div className="stage-title">
          <Clapperboard size={15} aria-hidden="true" className="stage-glyph" />
          <h3>{spec.title}</h3>
          <span className="term mono">Checkpoint {clock(spec.checkpointSec)}</span>
        </div>
        <div className="stage-tools">
          <button type="button" className={`btn ghost sm ${textView ? 'on' : ''}`} aria-pressed={textView} onClick={() => setTextView((t) => !t)}>
            <AlignLeft size={14} aria-hidden="true" /> Text view
          </button>
          <label className="video-rate">
            <span className="sr-only">Playback speed</span>
            <select
              value={rate}
              onChange={(e) => {
                const next = Number(e.target.value)
                setRate(next)
                onRateChange?.(next)
              }}
              aria-label="Playback speed"
            >
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r}×
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      {textView && (
        <div className="stage-alt" role="document">
          {spec.alt}
        </div>
      )}

      <div className="stage-body video-body">
        <video
          ref={videoRef}
          key={src}
          className="video-el"
          controls
          playsInline
          preload={inView ? 'metadata' : 'none'}
          poster={spec.posterUrl}
          src={inView ? src : undefined}
          aria-describedby={noticeId}
          onTimeUpdate={(e) => {
            if (segment === 'pre' && e.currentTarget.currentTime >= spec.checkpointSec - 0.05) reachCheckpoint()
          }}
          onSeeking={(e) => {
            // The pre cut ends at the checkpoint anyway; this only keeps the scrubber honest.
            if (segment === 'pre' && e.currentTarget.currentTime > spec.checkpointSec) e.currentTarget.currentTime = spec.checkpointSec
          }}
          onEnded={() => segment === 'pre' && reachCheckpoint()}
        >
          {captionsSrc && <track kind="captions" src={captionsSrc} srcLang={spec.captionsLang ?? 'en'} label="Captions" default />}
        </video>
        <p className="video-notice hint" id={noticeId}>
          {locked ? <LockOpen size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
          {locked
            ? spec.unlocked
              ? 'Prediction locked. The rest of the clip is available.'
              : 'Prediction locked. The rest of the clip opens when your tutor allows it.'
            : `Playback pauses at ${clock(spec.checkpointSec)} for your prediction. The rest is withheld until you lock it.`}
        </p>
      </div>

      {(phase === 'checkpoint' || phase === 'locking') && !readOnly && (
        <div className="video-checkpoint" role="group" aria-label="Checkpoint question">
          <span className="kicker accent">Before you continue</span>
          <p className="video-question">{spec.question}</p>
          <textarea
            className="video-answer"
            rows={3}
            maxLength={2000}
            value={prediction}
            placeholder="Your prediction, in your own words"
            onChange={(e) => setPrediction(e.target.value)}
            disabled={phase === 'locking'}
          />
          {error && <p className="hint warn">{error}</p>}
        </div>
      )}

      <details className="video-transcript">
        <summary>Transcript</summary>
        <p>{spec.transcript}</p>
        {spec.unlocked && phase === 'revealed' && spec.postTranscript && <p>{spec.postTranscript}</p>}
      </details>

      <footer className="stage-foot">
        <span className="stage-summary">
          <i className="sq" aria-hidden="true" />
          <span aria-live="polite">
            {phase === 'watching' && 'Watching and scrubbing are not graded.'}
            {phase === 'checkpoint' && 'Paused at the checkpoint.'}
            {phase === 'locking' && 'Recording your prediction…'}
            {phase === 'locked' && 'Prediction locked.'}
            {phase === 'revealed' && 'Playing the rest of the clip.'}
          </span>
        </span>
        {(phase === 'checkpoint' || phase === 'locking') && !readOnly && (
          <button type="button" className="btn primary" disabled={!prediction.trim() || phase === 'locking' || !onLockPrediction} onClick={() => void lock()}>
            {phase === 'locking' ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />} Lock prediction
          </button>
        )}
        {phase === 'locked' && spec.unlocked && (
          <button type="button" className="btn primary" onClick={playRest}>
            <Check size={15} aria-hidden="true" /> Play the rest
          </button>
        )}
      </footer>
    </figure>
  )
}
