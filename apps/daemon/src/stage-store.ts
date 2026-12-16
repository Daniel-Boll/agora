import type { DatabaseSync } from 'node:sqlite'
import { withWrite } from '@agora/brain-core'
import { DECLARATIVE_SCENE_LIMITS, DeclarativeStageSpec, type VideoCheckpointStageSpec } from '@agora/contracts'
import {
  ManifestCache,
  StagePreflightError,
  VideoCheckpointSpec,
  compileStageBootstrap,
  toLockedVideoSpec,
  verifyDeclarativeSpec,
  type CompiledStage,
  type DeclarativeSceneSpec,
} from '@agora/stage-runtime'
import { HttpError } from './errors.ts'
import type { VideoUnlockBody, VideoUnlockResult } from './schemas.ts'

/**
 * Daemon-side Stage storage for the two tiers that do not live in the probe alone: verified Tier 2 scenes keyed by
 * manifest hash, served as header-pinned frame documents, and Tier 3 checkpoint clips whose post-checkpoint cut is
 * held here until the learner's prediction is locked. Both tables live in the Brain database beside the probes
 * they refer to; neither is ever part of a public spec.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS stage_frame(
  hash TEXT PRIMARY KEY CHECK(length(hash)=64), canonical TEXT NOT NULL CHECK(json_valid(canonical)),
  created_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS video_checkpoint(
  probe_id TEXT PRIMARY KEY REFERENCES probe(id), spec_json TEXT NOT NULL CHECK(json_valid(spec_json)),
  created_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS video_unlock(
  probe_id TEXT PRIMARY KEY REFERENCES video_checkpoint(probe_id),
  prediction TEXT, request_id TEXT, locked_ms INTEGER NOT NULL,
  CHECK((prediction IS NULL)<>(request_id IS NULL))
) STRICT;
`

export function ensureStageTables(db: DatabaseSync): void {
  db.exec(DDL)
}

const HEX = /^[0-9a-f]{64}$/
const MOUNT = /^[A-Za-z0-9_-]{1,64}$/
const CHALLENGE = /^[0-9a-f]{32}$/

/** The ops a scene's controls can emit, in first-seen order. These are the only ones the daemon records. */
export function emittedOps(node: unknown, found: Set<string> = new Set()): string[] {
  if (Array.isArray(node)) for (const child of node) emittedOps(child, found)
  else if (node && typeof node === 'object') {
    // An action list emits `{ emit: { op } }`; a range control names its op directly as `emit: 'op'`.
    const emit = (node as { emit?: unknown }).emit
    if (typeof emit === 'string') found.add(emit)
    else if (emit && typeof emit === 'object' && typeof (emit as { op?: unknown }).op === 'string') found.add((emit as { op: string }).op)
    for (const value of Object.values(node)) emittedOps(value, found)
  }
  return [...found]
}

export interface FrameRequest {
  mount?: string | undefined
  challenge?: string | undefined
  /** The exact app origin, from the loopback `Host` the daemon already checked. */
  appOrigin: string
}

/** Verified Tier 2 scenes by manifest hash: an LRU in front of the `stage_frame` table. */
export class StageFrames {
  readonly #db: DatabaseSync
  readonly #now: () => number
  readonly #cache = new ManifestCache<DeclarativeSceneSpec>(128)

  constructor(o: { db: DatabaseSync; now: () => number }) {
    this.#db = o.db
    this.#now = o.now
  }

  /**
   * Runs preflight and stores the canonical scene. Returns the public Stage spec for an artifact. Registering the
   * same scene again is a no-op with the same hash.
   */
  register(scene: unknown): DeclarativeStageSpec {
    const checked = verifyDeclarativeSpec(scene)
    if (!checked.ok) throw new StagePreflightError(checked.errors)
    const hash = checked.manifestHash.slice('sha256:'.length)
    this.#db
      .prepare('INSERT INTO stage_frame(hash, canonical, created_ms) VALUES (?, ?, ?) ON CONFLICT(hash) DO NOTHING')
      .run(hash, checked.canonical, this.#now())
    this.#cache.set(hash, checked.spec)
    const allowedOps = emittedOps(checked.spec.root)
    if (allowedOps.length > DECLARATIVE_SCENE_LIMITS.maxAllowedOps)
      throw new HttpError(400, 'invalid_request', `A scene may emit at most ${DECLARATIVE_SCENE_LIMITS.maxAllowedOps} kinds of action.`)
    return DeclarativeStageSpec.parse({
      kind: 'declarative',
      scene: checked.spec,
      manifestHash: checked.manifestHash,
      allowedOps,
    })
  }

  /** The verified scene for a hash, or null. A stored row is verified again before it is trusted. */
  get(hash: string): DeclarativeSceneSpec | null {
    if (!HEX.test(hash)) return null
    const cached = this.#cache.get(hash)
    if (cached) return cached
    const row = this.#db.prepare('SELECT canonical FROM stage_frame WHERE hash = ?').get(hash) as { canonical: string } | undefined
    if (!row) return null
    const checked = verifyDeclarativeSpec(JSON.parse(row.canonical))
    if (!checked.ok || checked.manifestHash !== `sha256:${hash}`) return null
    this.#cache.set(hash, checked.spec)
    return checked.spec
  }

  /**
   * Compiles the frame document for one mount. Each response gets a fresh style nonce; the mount and challenge
   * come from the host when it wants to verify the frame's `hello`, and are generated otherwise.
   */
  frame(hash: string, request: FrameRequest): CompiledStage {
    const scene = this.get(hash)
    if (!scene) throw new HttpError(404, 'not_found', 'There is no such Stage frame.')
    if (request.mount !== undefined && !MOUNT.test(request.mount))
      throw new HttpError(400, 'invalid_request', 'mount: use 1–64 letters, digits, "_" or "-".')
    if (request.challenge !== undefined && !CHALLENGE.test(request.challenge))
      throw new HttpError(400, 'invalid_request', 'challenge: use 32 lowercase hex digits.')
    return compileStageBootstrap(scene, {
      ...(request.mount === undefined ? {} : { mount: request.mount }),
      ...(request.challenge === undefined ? {} : { challenge: request.challenge }),
      parentOrigin: request.appOrigin,
      appOrigin: request.appOrigin,
    })
  }
}

/** Tier 3 checkpoint clips. The full spec stays here; clients only ever get the locked view or an unlock receipt. */
export class VideoCheckpoints {
  readonly #db: DatabaseSync
  readonly #now: () => number

  constructor(o: { db: DatabaseSync; now: () => number }) {
    this.#db = o.db
    this.#now = o.now
  }

  /** Stores the full clip for a probe and returns the public spec for its artifact. */
  register(probeId: string, spec: VideoCheckpointSpec): VideoCheckpointStageSpec {
    const parsed = VideoCheckpointSpec.parse(spec)
    if (!this.#db.prepare('SELECT 1 FROM probe WHERE id = ?').get(probeId))
      throw new HttpError(404, 'not_found', `There is no question ${probeId}.`)
    this.#db
      .prepare(
        'INSERT INTO video_checkpoint(probe_id, spec_json, created_ms) VALUES (?, ?, ?) ON CONFLICT(probe_id) DO UPDATE SET spec_json = excluded.spec_json WHERE NOT EXISTS (SELECT 1 FROM video_unlock WHERE probe_id = excluded.probe_id)',
      )
      .run(probeId, JSON.stringify(parsed), this.#now())
    return toLockedVideoSpec(parsed)
  }

  /**
   * Releases the post-checkpoint cut once a prediction is locked: either the prediction text itself, which is
   * recorded first and can never be changed, or the request id of an answer already submitted on this probe.
   * The first lock stands; later calls return the same release.
   */
  unlock(sessionId: string, body: VideoUnlockBody): VideoUnlockResult {
    return withWrite<VideoUnlockResult>(this.#db, () => {
      const probe = this.#db.prepare('SELECT session_id AS sessionId FROM probe WHERE id = ?').get(body.probeId) as
        | { sessionId: string }
        | undefined
      if (!probe || probe.sessionId !== sessionId) throw new HttpError(404, 'not_found', 'There is no such question in this session.')
      const clip = this.#db.prepare('SELECT spec_json FROM video_checkpoint WHERE probe_id = ?').get(body.probeId) as
        | { spec_json: string }
        | undefined
      if (!clip) throw new HttpError(404, 'not_found', 'This question has no checkpoint clip.')

      let lock = this.#db.prepare('SELECT locked_ms AS lockedAt FROM video_unlock WHERE probe_id = ?').get(body.probeId) as
        | { lockedAt: number }
        | undefined
      if (!lock) {
        const lockedAt = this.#now()
        if ('requestId' in body) {
          const submitted = this.#db
            .prepare("SELECT 1 FROM submission WHERE id = ? AND probe_id = ? AND status <> 'cancelled'")
            .get(body.requestId, body.probeId)
          if (!submitted) throw new HttpError(409, 'prediction_not_locked', 'Lock a prediction on this question before the rest of the clip opens.')
          this.#db
            .prepare('INSERT INTO video_unlock(probe_id, prediction, request_id, locked_ms) VALUES (?, NULL, ?, ?)')
            .run(body.probeId, body.requestId, lockedAt)
        } else {
          this.#db
            .prepare('INSERT INTO video_unlock(probe_id, prediction, request_id, locked_ms) VALUES (?, ?, NULL, ?)')
            .run(body.probeId, body.predictionText, lockedAt)
        }
        lock = { lockedAt }
      }
      const spec = VideoCheckpointSpec.parse(JSON.parse(clip.spec_json))
      return {
        unlocked: true,
        probeId: body.probeId,
        lockedAt: lock.lockedAt,
        postCheckpointSrc: spec.postCheckpointSrc,
        ...(spec.postTranscript === undefined ? {} : { postTranscript: spec.postTranscript }),
      }
    })
  }
}
