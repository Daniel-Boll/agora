import { Suspense, lazy, useCallback, useEffect, useState, type ComponentType } from 'react'
import { AlignLeft, Check, Lock, RotateCcw, Shapes } from 'lucide-react'
import type {
  DeclarativeStageSpec,
  NativeStageKind,
  StageAnswer,
  StageArtifact,
  VideoCheckpointStageSpec,
} from '@agora/contracts'
import type { PublicVideoSpec, UnlockedVideoSpec } from '@agora/stage-runtime'
import { api } from '../api/client.ts'
import type { VideoUnlockResult } from '../api/types.ts'
import { useStageEmitter } from './emitter.ts'
import type { DeclarativeAction } from './DeclarativeStage.tsx'
import type { NativeSpec, StageProps } from './types.ts'
import { HashChainStage } from './HashChainStage.tsx'
import { MerkleProofStage } from './MerkleProofStage.tsx'
import { UtxoLedgerStage } from './UtxoLedgerStage.tsx'
import { ForkChoiceStage } from './ForkChoiceStage.tsx'
import { BlockBuilderStage } from './BlockBuilderStage.tsx'
import { PredictionStage } from './PredictionStage.tsx'
import { SkillMapStage } from './SkillMapStage.tsx'

// Tier 2/3 hosts carry the preflight verifier (zod) and stay out of the main chunk until an artifact needs them.
const DeclarativeStage = lazy(() => import('./DeclarativeStage.tsx').then((m) => ({ default: m.DeclarativeStage })))
const VideoCheckpointStage = lazy(() => import('./VideoCheckpointStage.tsx').then((m) => ({ default: m.VideoCheckpointStage })))
const tierFallback = (title: string) => (
  <figure className="stage-frame record" aria-label={title} aria-busy="true">
    <div className="stage-body hint mono">Preparing the stage…</div>
  </figure>
)

const RENDERERS: { [K in NativeStageKind]: ComponentType<StageProps<K>> } = {
  'hash-chain': HashChainStage,
  'merkle-proof': MerkleProofStage,
  'utxo-ledger': UtxoLedgerStage,
  'fork-choice': ForkChoiceStage,
  'block-builder': BlockBuilderStage,
  prediction: PredictionStage,
  'skill-map': SkillMapStage,
}

const TERMS: Record<NativeStageKind, string> = {
  'hash-chain': 'SHA-256',
  'merkle-proof': 'Merkle',
  'utxo-ledger': 'UTXO · Ed25519',
  'fork-choice': 'Σ 2^bits',
  'block-builder': 'Header v1',
  prediction: 'Prediction',
  'skill-map': 'Skill map',
}

/** Predictions are locked before playback; everything else is submitted. */
function submitLabel(s: NativeSpec): string {
  if (s.kind === 'hash-chain' || s.kind === 'prediction') return 'Lock prediction'
  if (s.kind === 'fork-choice' && s.mode === 'race') return 'Lock prediction'
  if (s.kind === 'block-builder' && s.mode === 'build') return 'Submit block'
  return 'Submit'
}

function modeOf(s: NativeSpec): string | null {
  return 'mode' in s ? s.mode : null
}

interface Props {
  sessionId: string
  mount: string
  artifact: StageArtifact
  /** The probe this artifact answers, when it is the open one. Null renders a read-only record. */
  probeId: string | null
  readOnly: boolean
  submitting: boolean
  onSubmit: (answer: StageAnswer) => void
}

/**
 * Routes an artifact to its tier by its spec: Tier 2 declarative scenes mount in the sandboxed frame, Tier 3
 * checkpoint clips use the native video block, and every other kind goes to its typed native renderer.
 */
export function StageHost(props: Props) {
  const { spec } = props.artifact
  if (spec.kind === 'declarative') return <DeclarativeHost {...props} spec={spec} />
  if (spec.kind === 'video-checkpoint') return <VideoHost {...props} spec={spec} />
  return <NativeStageHost {...props} spec={spec} />
}

/** Scene actions go to the daemon's action log like any other Stage's. Only the scene's own ops are forwarded. */
function DeclarativeHost({ sessionId, mount, artifact, spec, probeId, readOnly }: Props & { spec: DeclarativeStageSpec }) {
  const live = !readOnly && probeId !== null
  const { emit } = useStageEmitter({ sessionId, probeId, mount, kind: 'declarative', enabled: live })
  const onAction = useCallback(
    (action: DeclarativeAction) => {
      if (spec.allowedOps.includes(action.op)) emit({ op: action.op, data: action.data })
    },
    [emit, spec.allowedOps],
  )
  return (
    <Suspense fallback={tierFallback(artifact.title)}>
      <DeclarativeStage
        spec={spec.scene}
        frameHash={spec.manifestHash.slice('sha256:'.length)}
        title={artifact.title}
        alt={artifact.alt}
        disabled={!live}
        onAction={onAction}
      />
    </Suspense>
  )
}

/** Merges the daemon's release into the locked public spec. Nothing post-checkpoint exists client-side before it. */
function unlockedSpec(spec: VideoCheckpointStageSpec, release: VideoUnlockResult): UnlockedVideoSpec {
  const { unlocked: _locked, ...rest } = spec
  return {
    ...rest,
    postCheckpointSrc: release.postCheckpointSrc,
    ...(release.postTranscript === undefined ? {} : { postTranscript: release.postTranscript }),
    unlocked: true,
  }
}

/** The prediction lock is the daemon's: it records the prediction, then releases the rest of the clip. */
function VideoHost({ sessionId, mount, spec, probeId, readOnly }: Props & { spec: VideoCheckpointStageSpec }) {
  const live = !readOnly && probeId !== null
  const { emit } = useStageEmitter({ sessionId, probeId, mount, kind: 'video-checkpoint', enabled: live })
  const lock = useCallback(
    async (predictionText: string): Promise<PublicVideoSpec> => {
      if (probeId === null) throw new Error('This question is closed.')
      return unlockedSpec(spec, await api.unlockVideo(sessionId, { probeId, predictionText }))
    },
    [sessionId, probeId, spec],
  )
  return (
    <Suspense fallback={tierFallback(spec.title)}>
      <VideoCheckpointStage
        spec={spec}
        readOnly={!live}
        {...(live ? { onLockPrediction: lock } : {})}
        onCheckpoint={(atSec) => emit({ op: 'reach-checkpoint', data: { atSec } })}
        onRateChange={(rate) => emit({ op: 'set-rate', data: { rate } })}
      />
    </Suspense>
  )
}

/**
 * The frame around one Agorá Stage artifact: title, term and reset in the header, the instrument in the centre,
 * the live event summary and the host-owned submit below. Artifacts never submit or grade themselves.
 */
function NativeStageHost({ sessionId, mount, artifact, spec, probeId, readOnly, submitting, onSubmit }: Props & { spec: NativeSpec }) {
  const kind = spec.kind
  const live = !readOnly && probeId !== null
  const { emit, flush, count, capped, error } = useStageEmitter({ sessionId, probeId, mount, kind, enabled: live })
  const [answer, setAnswer] = useState<StageAnswer | null>(null)
  const [summary, setSummary] = useState('')
  const [textView, setTextView] = useState(false)
  const [generation, setGeneration] = useState(0)
  const [locked, setLocked] = useState(false)

  // A failed submission re-opens the instrument; a successful one closes the probe and makes this a record.
  useEffect(() => {
    if (!submitting) setLocked(false)
  }, [submitting])

  const reset = useCallback(() => {
    if (!live) return
    ;(emit as (a: { op: 'reset'; data: Record<string, never> }) => void)({ op: 'reset', data: {} })
    setAnswer(null)
    setGeneration((g) => g + 1)
  }, [emit, live])

  const Renderer = RENDERERS[kind] as ComponentType<StageProps<NativeStageKind>>
  const answerable = kind !== 'skill-map'
  const canReset = kind !== 'skill-map'
  const mode = modeOf(spec)

  return (
    <figure className={`stage-frame ${textView ? 'text-view' : ''} ${live ? 'live' : 'record'}`} aria-label={artifact.title}>
      <header className="stage-head">
        <div className="stage-title">
          <Shapes size={15} aria-hidden="true" className="stage-glyph" />
          <h3>{artifact.title}</h3>
          <span className="term mono">{TERMS[kind]}</span>
          {mode && <span className="term mono subtle">{mode}</span>}
        </div>
        <div className="stage-tools">
          <button
            type="button"
            className={`btn ghost sm ${textView ? 'on' : ''}`}
            aria-pressed={textView}
            onClick={() => setTextView((t) => !t)}
          >
            <AlignLeft size={14} aria-hidden="true" /> Text view
          </button>
          {canReset && (
            <button type="button" className="btn ghost sm" onClick={reset} disabled={!live || locked}>
              <RotateCcw size={14} aria-hidden="true" /> Reset
            </button>
          )}
        </div>
      </header>

      {textView && (
        <div className="stage-alt" role="document">
          {artifact.alt}
        </div>
      )}

      <div className="stage-body">
        <Renderer
          key={generation}
          spec={spec as never}
          disabled={!live || locked}
          emit={emit as never}
          onAnswer={setAnswer}
          onSummary={setSummary}
        />
      </div>

      <footer className="stage-foot">
        <span className="stage-summary">
          <i className="sq" aria-hidden="true" />
          <span aria-live="polite">{summary || (live ? 'Explore freely; nothing is graded until you submit.' : 'Recorded artifact')}</span>
          {live && count > 0 && <span className="mono subtle">· {count} action{count === 1 ? '' : 's'}</span>}
          {capped && <span className="warn"> · action limit reached for this attempt</span>}
          {error && <span className="warn"> · {error}</span>}
        </span>
        {answerable && live && (
          <button
            type="button"
            className="btn primary"
            disabled={!answer || submitting || locked}
            onClick={() => {
              if (!answer) return
              flush()
              setLocked(true)
              onSubmit(answer)
            }}
          >
            {locked ? <Check size={15} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />}
            {locked ? 'Locked' : submitLabel(spec)}
          </button>
        )}
      </footer>
    </figure>
  )
}
