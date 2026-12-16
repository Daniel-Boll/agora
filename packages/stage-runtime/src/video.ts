/**
 * Tier 3 Stage: a trusted native `<video>` block outside the sandbox, cut at a checkpoint. The daemon serves the
 * segment before the checkpoint; the segment after it is withheld server-side until the learner's prediction is
 * locked (§5.4). Hiding a seek bar cannot protect a solution, so the public spec never carries the post-checkpoint
 * source before unlock: it is not in the client's memory, DOM or media buffer.
 */
import { CaptionsVtt, MediaRef, VideoSeconds, type VideoCheckpointStageSpec } from '@agora/contracts'
import { z } from 'zod'

// The media vocabulary is part of the public contract, so the daemon, this runtime and the host share one grammar.
export { CaptionsVtt, MediaRef }
const Seconds = VideoSeconds

export const VideoCheckpointSpec = z
  .strictObject({
    kind: z.literal('video-checkpoint'),
    title: z.string().min(1).max(200),
    alt: z.string().min(1).max(4000),
    posterUrl: MediaRef.optional(),
    captionsVtt: CaptionsVtt.optional(),
    captionsLang: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/).optional(),
    /** Full transcript up to the checkpoint is public; the remainder ships with the unlocked segment. */
    transcript: z.string().min(1).max(32_000),
    preCheckpointSrc: MediaRef,
    /** Server-withheld until `predictionLocked`. Never send this field to a client before unlock. */
    postCheckpointSrc: MediaRef,
    postTranscript: z.string().max(32_000).optional(),
    checkpointSec: Seconds,
    durationSec: Seconds.positive(),
    question: z.string().min(1).max(1000),
  })
  .refine((s) => s.checkpointSec > 0 && s.checkpointSec < s.durationSec, {
    message: 'checkpoint must fall strictly inside the clip',
    path: ['checkpointSec'],
  })
  .refine((s) => s.preCheckpointSrc !== s.postCheckpointSrc, {
    message: 'the post-checkpoint segment must be a separate cut',
    path: ['postCheckpointSrc'],
  })
export type VideoCheckpointSpec = z.infer<typeof VideoCheckpointSpec>

/**
 * What a client may hold before unlock: exactly the contract's public `VideoCheckpointStageSpec`, in which
 * `postCheckpointSrc` and `postTranscript` are structurally absent.
 */
export type LockedVideoSpec = VideoCheckpointStageSpec
export type UnlockedVideoSpec = VideoCheckpointSpec & { unlocked: true }
export type PublicVideoSpec = LockedVideoSpec | UnlockedVideoSpec
/** Alias used by the daemon and the host for the public, possibly unlocked, view. */
export type PublicVideoCheckpointSpec = PublicVideoSpec

/**
 * Builds the client view. Until `unlocked === true` (strictly the boolean, not a truthy value) the
 * post-checkpoint source and transcript are omitted by construction, not set to undefined, so they cannot
 * survive a spread or serialization.
 */
export function toPublicVideoSpec(spec: VideoCheckpointSpec, unlocked: boolean): PublicVideoSpec {
  if (unlocked === true) return { ...VideoCheckpointSpec.parse(spec), unlocked: true }
  return toLockedVideoSpec(spec)
}

/** The locked view alone, for a daemon minting a public artifact. */
export function toLockedVideoSpec(spec: VideoCheckpointSpec): LockedVideoSpec {
  const parsed = VideoCheckpointSpec.parse(spec)
  return {
    kind: parsed.kind,
    title: parsed.title,
    alt: parsed.alt,
    ...(parsed.posterUrl !== undefined ? { posterUrl: parsed.posterUrl } : {}),
    ...(parsed.captionsVtt !== undefined ? { captionsVtt: parsed.captionsVtt } : {}),
    ...(parsed.captionsLang !== undefined ? { captionsLang: parsed.captionsLang } : {}),
    transcript: parsed.transcript,
    preCheckpointSrc: parsed.preCheckpointSrc,
    checkpointSec: parsed.checkpointSec,
    durationSec: parsed.durationSec,
    question: parsed.question,
    unlocked: false,
  }
}

/** Client-side guard for a payload received from the daemon: a locked spec that carries a solution is rejected. */
export function assertNoLeak(spec: unknown): asserts spec is PublicVideoSpec {
  if (!spec || typeof spec !== 'object') throw new TypeError('not a video spec')
  const s = spec as Record<string, unknown>
  if (s.unlocked !== true && ('postCheckpointSrc' in s || 'postTranscript' in s))
    throw new Error('post-checkpoint media arrived before the prediction was locked')
}
