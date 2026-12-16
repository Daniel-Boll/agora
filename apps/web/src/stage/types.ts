import type { NativeStageKind, StageAnswer, StageSpec } from '@agora/contracts'
import type { Emit, StageKindName } from './emitter.ts'

export type SpecOf<K extends StageKindName> = Extract<StageSpec, { kind: K }>
/** A spec drawn by one of the host's own typed renderers. */
export type NativeSpec = SpecOf<NativeStageKind>

export interface StageProps<K extends NativeStageKind> {
  spec: SpecOf<K>
  /** Past turn, read-only artifact, or a probe that is no longer open. */
  disabled: boolean
  emit: Emit<K>
  /** The typed answer for the host-owned submit button, or null while incomplete. */
  onAnswer: (answer: StageAnswer | null) => void
  /** One-line live summary for the frame's footer. */
  onSummary: (text: string) => void
}
