import { z } from 'zod'
import { EpochMs, Id, Level, Sha256Hex } from './primitives.ts'

/**
 * Agorá Stage. Specs are public: they never contain a seed, an answer or a grade.
 * Actions are semantic observations. There is deliberately no `pass` operation.
 */

const Height = z.int().nonnegative().max(10_000)
const HexKey = z.string().regex(/^[0-9a-f]+$/).max(256)
/** Display name to public key. */
const Parties = z.record(z.string(), HexKey)

// --- Blockchain primitives -------------------------------------------------

export const HashChainBlock = z.strictObject({
  height: Height,
  data: z.string().max(400),
  prevHash: Sha256Hex,
  hash: Sha256Hex,
})
export type HashChainBlock = z.infer<typeof HashChainBlock>

export const TxOutput = z.strictObject({
  amount: z.int().positive(),
  /** Hex Ed25519 public key that may spend this output. */
  owner: HexKey,
})
export type TxOutput = z.infer<typeof TxOutput>

export const Utxo = TxOutput.extend({ txid: Sha256Hex, vout: z.int().nonnegative() })
export type Utxo = z.infer<typeof Utxo>

export const Transaction = z.strictObject({
  txid: Sha256Hex,
  inputs: z
    .array(
      z.strictObject({
        txid: Sha256Hex,
        vout: z.int().nonnegative(),
        publicKey: HexKey,
        signature: HexKey,
      }),
    )
    .min(1),
  outputs: z.array(TxOutput).min(1),
})
export type Transaction = z.infer<typeof Transaction>

export const BlockHeader = z.strictObject({
  height: Height,
  prevHash: Sha256Hex,
  merkleRoot: Sha256Hex,
  timestamp: z.int().nonnegative(),
  /** Required leading zero bits. Expected work is 2^bits. */
  bits: z.int().min(0).max(32),
  nonce: z.int().nonnegative(),
})
export type BlockHeader = z.infer<typeof BlockHeader>

export const TreeBlock = z.strictObject({
  id: Sha256Hex,
  label: z.string().min(1).max(12),
  header: BlockHeader,
})
export type TreeBlock = z.infer<typeof TreeBlock>

export const MerkleStep = z.strictObject({ hash: Sha256Hex, side: z.enum(['left', 'right']) })
export type MerkleStep = z.infer<typeof MerkleStep>

export const TxVerdict = z.enum([
  'accept',
  'bad-signature',
  'wrong-owner',
  'missing-or-spent-input',
  'overspend',
])
export type TxVerdict = z.infer<typeof TxVerdict>

export const BlockVerdict = z.enum([
  'valid',
  'bad-prev-link',
  'bad-merkle-root',
  'invalid-transaction',
  'insufficient-work',
])
export type BlockVerdict = z.infer<typeof BlockVerdict>

// --- Public specs ----------------------------------------------------------

export const HashChainSpec = z.strictObject({
  kind: z.literal('hash-chain'),
  blocks: z.array(HashChainBlock).min(2).max(12),
  /** The edit under discussion. The learner predicts its effect before playback. */
  attack: z.strictObject({
    height: Height,
    newData: z.string().max(400),
    /** The attacker also recomputes stored hashes from `height` through this height. Null means they do not. */
    rehashThrough: Height.nullable(),
  }),
})
export type HashChainSpec = z.infer<typeof HashChainSpec>

export const MerkleProofSpec = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('merkle-proof'),
    mode: z.literal('assemble'),
    leafCount: z.int().min(2).max(64),
    leafIndex: z.int().nonnegative(),
    leafData: z.string().max(400),
    root: Sha256Hex,
    /** True siblings mixed with decoys, sorted so position reveals nothing. */
    pool: z.array(Sha256Hex).min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal('merkle-proof'),
    mode: z.literal('localize'),
    /** Levels from leaves up to the root, for a trusted tree and a replica with one tampered leaf. */
    trusted: z.array(z.array(Sha256Hex).min(1)).min(2),
    replica: z.array(z.array(Sha256Hex).min(1)).min(2),
  }),
])
export type MerkleProofSpec = z.infer<typeof MerkleProofSpec>

export const UtxoLedgerSpec = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('utxo-ledger'),
    mode: z.literal('verdicts'),
    utxos: z.array(Utxo).min(1).max(20),
    /** Processed strictly in this order. */
    transactions: z.array(Transaction).min(1).max(12),
    parties: Parties,
    /** Ids of transactions whose signatures verify. An instrument reading, since nobody checks one by eye. */
    verifiedSignatures: z.array(Sha256Hex),
  }),
  z.strictObject({
    kind: z.literal('utxo-ledger'),
    mode: z.literal('ordering'),
    utxos: z.array(Utxo).min(1).max(20),
    transactions: z.array(Transaction).min(2).max(12),
    /** Candidate block orderings, as transaction ids. */
    orderings: z.array(z.array(Sha256Hex).min(2)).min(2).max(6),
    parties: Parties,
    /** Ids of transactions whose signatures verify. An instrument reading, since nobody checks one by eye. */
    verifiedSignatures: z.array(Sha256Hex),
  }),
])
export type UtxoLedgerSpec = z.infer<typeof UtxoLedgerSpec>

export const ForkChoiceSpec = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('fork-choice'),
    mode: z.literal('reorg'),
    blocks: z.array(TreeBlock).min(3).max(32),
    /** The node's current tip before it hears about the other branches. */
    currentTip: Sha256Hex,
  }),
  z.strictObject({
    kind: z.literal('fork-choice'),
    mode: z.literal('race'),
    forkPoint: Sha256Hex,
    /** Blocks in the order they were mined. Private blocks are withheld until the attacker publishes. */
    events: z
      .array(z.strictObject({ miner: z.enum(['honest', 'attacker']), block: TreeBlock }))
      .min(2)
      .max(32),
  }),
])
export type ForkChoiceSpec = z.infer<typeof ForkChoiceSpec>

export const BlockBuilderSpec = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('block-builder'),
    mode: z.literal('build'),
    tips: z.array(TreeBlock).min(1).max(8),
    ancestors: z.array(TreeBlock).max(16),
    utxos: z.array(Utxo).min(1).max(20),
    mempool: z.array(Transaction).min(1).max(12),
    bits: z.int().min(1).max(20),
    timestamp: z.int().nonnegative(),
    parties: Parties,
    /** Ids of transactions whose signatures verify. An instrument reading, since nobody checks one by eye. */
    verifiedSignatures: z.array(Sha256Hex),
  }),
  z.strictObject({
    kind: z.literal('block-builder'),
    mode: z.literal('audit'),
    parent: TreeBlock,
    utxos: z.array(Utxo).min(1).max(20),
    requiredBits: z.int().min(1).max(20),
    candidates: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(12),
          header: BlockHeader,
          hash: Sha256Hex,
          transactions: z.array(Transaction).min(1),
        }),
      )
      .min(2)
      .max(8),
    parties: Parties,
    /** Ids of transactions whose signatures verify. An instrument reading, since nobody checks one by eye. */
    verifiedSignatures: z.array(Sha256Hex),
  }),
])
export type BlockBuilderSpec = z.infer<typeof BlockBuilderSpec>

export const PredictionSpec = z.strictObject({
  kind: z.literal('prediction'),
  stimulus: z.array(z.strictObject({ label: z.string().max(80), value: z.string().max(400) })).max(24),
  choices: z.array(z.strictObject({ id: Id, label: z.string().min(1).max(200) })).min(2).max(8),
  multiple: z.boolean(),
})
export type PredictionSpec = z.infer<typeof PredictionSpec>

export const SkillMapSpec = z.strictObject({
  kind: z.literal('skill-map'),
  rows: z
    .array(
      z.strictObject({
        conceptId: Id,
        title: z.string().min(1),
        level: Level,
        assessed: z.boolean(),
        focus: z.boolean(),
      }),
    )
    .min(1)
    .max(32),
  edges: z.array(z.strictObject({ src: Id, dst: Id })).max(128),
})
export type SkillMapSpec = z.infer<typeof SkillMapSpec>

// --- Tier 2: declarative scenes ------------------------------------------

/** Mirrors `@agora/stage-runtime` DECLARATIVE_LIMITS for what the contract itself can check. */
export const DECLARATIVE_SCENE_LIMITS = { maxStateKeys: 64, maxEmitDataKeys: 16, maxAllowedOps: 32, maxCoordinate: 100_000 } as const

const SceneKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/, 'scene keys are identifiers of at most 32 characters')

/** A semantic operation a scene may emit. Lowercase, bounded, and never an assertion of a pass. */
export const DeclarativeOp = z
  .string()
  .regex(/^[a-z][a-z0-9_.-]{0,47}$/, 'op must be a lowercase identifier')
  .refine((op) => op !== 'pass', { message: 'a Stage action cannot assert a pass' })

export const DeclarativeValue = z.union([
  z.number().finite().min(-DECLARATIVE_SCENE_LIMITS.maxCoordinate).max(DECLARATIVE_SCENE_LIMITS.maxCoordinate),
  z.string().max(200),
  z.boolean(),
])
export type DeclarativeValue = z.infer<typeof DeclarativeValue>

/**
 * The envelope of a Tier 2 scene. The node tree is plain JSON here; `@agora/stage-runtime`'s preflight
 * (`verifyDeclarativeSpec`) checks it node by node before the daemon mints the artifact, and the host runs that
 * preflight again before anything mounts.
 */
export const DeclarativeScene = z.strictObject({
  kind: z.literal('declarative'),
  version: z.literal(1),
  title: z.string().min(1).max(200),
  alt: z.string().min(1).max(4000),
  state: z
    .record(SceneKey, DeclarativeValue)
    .refine((s) => Object.keys(s).length <= DECLARATIVE_SCENE_LIMITS.maxStateKeys, { message: 'too many state keys' }),
  root: z.json(),
})
export type DeclarativeScene = z.infer<typeof DeclarativeScene>

export const DeclarativeStageSpec = z
  .strictObject({
    kind: z.literal('declarative'),
    scene: DeclarativeScene,
    /** `sha256:` manifest digest from preflight. Its hex part keys `GET /api/stage/frame/{hash}`. */
    manifestHash: z.string().regex(/^sha256:[0-9a-f]{64}$/, 'expected a sha256: manifest digest'),
    /** The only ops the daemon records for this mount: exactly what the scene's controls can emit. */
    allowedOps: z.array(DeclarativeOp).max(DECLARATIVE_SCENE_LIMITS.maxAllowedOps),
  })
  .refine((s) => new Set(s.allowedOps).size === s.allowedOps.length, { message: 'allowed ops must be unique', path: ['allowedOps'] })
export type DeclarativeStageSpec = z.infer<typeof DeclarativeStageSpec>

// --- Tier 3: video checkpoints -------------------------------------------

/**
 * A daemon-approved local media reference: an absolute same-origin path with safe characters, no traversal, no
 * scheme and no protocol-relative prefix. Model proposals never supply these; the daemon resolves media IDs.
 */
export const MediaRef = z
  .string()
  .min(2)
  .max(512)
  .regex(/^\/(?!\/)[A-Za-z0-9._~\-/]+(?:\?[A-Za-z0-9._~\-=&]*)?$/, 'media references are same-origin absolute paths')
  .refine((p) => !p.split(/[/?]/).some((seg) => seg === '..' || seg === '.'), { message: 'path traversal is not allowed' })

/** Either a media reference to a `.vtt` file or the WebVTT text itself. */
export const CaptionsVtt = z.union([
  MediaRef,
  z
    .string()
    .max(64 * 1024)
    .regex(/^WEBVTT[ \t\r\n]/, 'inline captions must be WebVTT'),
])

export const VideoSeconds = z.number().finite().min(0).max(6 * 60 * 60)

/**
 * The public, locked view of a checkpoint clip. The post-checkpoint cut and its transcript are structurally
 * absent (a strict object refuses them), so no public spec can carry the solution. They are released only by
 * `POST /api/sessions/{sessionId}/video/unlock` once the prediction is locked.
 */
export const VideoCheckpointStageSpec = z
  .strictObject({
    kind: z.literal('video-checkpoint'),
    title: z.string().min(1).max(200),
    alt: z.string().min(1).max(4000),
    posterUrl: MediaRef.optional(),
    captionsVtt: CaptionsVtt.optional(),
    captionsLang: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/).optional(),
    transcript: z.string().min(1).max(32_000),
    preCheckpointSrc: MediaRef,
    checkpointSec: VideoSeconds,
    durationSec: VideoSeconds.positive(),
    question: z.string().min(1).max(1000),
    unlocked: z.literal(false),
  })
  .refine((s) => s.checkpointSec > 0 && s.checkpointSec < s.durationSec, {
    message: 'checkpoint must fall strictly inside the clip',
    path: ['checkpointSec'],
  })
export type VideoCheckpointStageSpec = z.infer<typeof VideoCheckpointStageSpec>

export const StageSpec = z.union([
  HashChainSpec,
  MerkleProofSpec,
  UtxoLedgerSpec,
  ForkChoiceSpec,
  BlockBuilderSpec,
  PredictionSpec,
  SkillMapSpec,
  DeclarativeStageSpec,
  VideoCheckpointStageSpec,
])
export type StageSpec = z.infer<typeof StageSpec>

export const StageKind = z.enum([
  'hash-chain',
  'merkle-proof',
  'utxo-ledger',
  'fork-choice',
  'block-builder',
  'prediction',
  'skill-map',
  'declarative',
  'video-checkpoint',
])
export type StageKind = z.infer<typeof StageKind>

/** Kinds drawn by the host's own typed renderers, as opposed to the sandboxed scene and the native clip. */
export const NATIVE_STAGE_KINDS = [
  'hash-chain',
  'merkle-proof',
  'utxo-ledger',
  'fork-choice',
  'block-builder',
  'prediction',
  'skill-map',
] as const satisfies readonly StageKind[]
export type NativeStageKind = (typeof NATIVE_STAGE_KINDS)[number]


// --- Actions ---------------------------------------------------------------

const action = <O extends string, D extends z.ZodRawShape>(op: O, data: D) =>
  z.strictObject({ op: z.literal(op), data: z.strictObject(data) })

const reset = action('reset', {})

export const HashChainAction = z.discriminatedUnion('op', [
  action('edit-data', { height: Height, data: z.string().max(400) }),
  /** Recompute one block's stored hash from its current contents. */
  action('rehash', { height: Height }),
  /** Copy the predecessor's stored hash into this block's prevHash. */
  action('relink', { height: Height }),
  reset,
])
export type HashChainAction = z.infer<typeof HashChainAction>

export const MerkleProofAction = z.discriminatedUnion('op', [
  action('place-sibling', { position: z.int().min(0).max(63), step: MerkleStep }),
  action('remove-sibling', { position: z.int().min(0).max(63) }),
  action('compare-node', { level: z.int().min(0).max(16), index: z.int().min(0).max(63) }),
  reset,
])
export type MerkleProofAction = z.infer<typeof MerkleProofAction>

export const UtxoLedgerAction = z.discriminatedUnion('op', [
  action('set-verdict', { txid: Sha256Hex, verdict: TxVerdict }),
  action('set-winner', { ordering: z.int().min(0).max(5), txid: Sha256Hex }),
  reset,
])
export type UtxoLedgerAction = z.infer<typeof UtxoLedgerAction>

export const ForkChoiceAction = z.discriminatedUnion('op', [
  action('select-tip', { blockId: Sha256Hex }),
  action('mark-disconnected', { blockId: Sha256Hex, on: z.boolean() }),
  action('publish-at', { event: z.int().min(0).max(31) }),
  reset,
])
export type ForkChoiceAction = z.infer<typeof ForkChoiceAction>

export const BlockBuilderAction = z.discriminatedUnion('op', [
  action('select-parent', { blockId: Sha256Hex }),
  action('set-transactions', { txids: z.array(Sha256Hex).max(12) }),
  action('set-merkle-root', { root: Sha256Hex }),
  action('set-nonce', { nonce: z.int().nonnegative() }),
  action('set-verdict', { label: z.string().min(1).max(12), verdict: BlockVerdict }),
  reset,
])
export type BlockBuilderAction = z.infer<typeof BlockBuilderAction>

export const PredictionAction = z.discriminatedUnion('op', [
  action('choose', { choiceId: Id, on: z.boolean() }),
  reset,
])
export type PredictionAction = z.infer<typeof PredictionAction>

export const SkillMapAction = z.discriminatedUnion('op', [action('focus-concept', { conceptId: Id })])
export type SkillMapAction = z.infer<typeof SkillMapAction>

/** What a scene's `emit` sends: an op from the spec's `allowedOps` and flat, finite values. */
export const DeclarativeStageAction = z.strictObject({
  op: DeclarativeOp,
  data: z
    .record(SceneKey, DeclarativeValue)
    .refine((d) => Object.keys(d).length <= DECLARATIVE_SCENE_LIMITS.maxEmitDataKeys, { message: 'too many emit fields' }),
})
export type DeclarativeStageAction = z.infer<typeof DeclarativeStageAction>

/** Watching is never graded; these only record where the learner paused and how they watched. */
export const VideoCheckpointAction = z.discriminatedUnion('op', [
  action('reach-checkpoint', { atSec: VideoSeconds }),
  action('set-rate', { rate: z.number().min(0.25).max(4) }),
])
export type VideoCheckpointAction = z.infer<typeof VideoCheckpointAction>

/** One semantic action, tagged with the kind whose grammar it must satisfy. */
export const StageAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hash-chain'), action: HashChainAction }),
  z.strictObject({ kind: z.literal('merkle-proof'), action: MerkleProofAction }),
  z.strictObject({ kind: z.literal('utxo-ledger'), action: UtxoLedgerAction }),
  z.strictObject({ kind: z.literal('fork-choice'), action: ForkChoiceAction }),
  z.strictObject({ kind: z.literal('block-builder'), action: BlockBuilderAction }),
  z.strictObject({ kind: z.literal('prediction'), action: PredictionAction }),
  z.strictObject({ kind: z.literal('skill-map'), action: SkillMapAction }),
  z.strictObject({ kind: z.literal('declarative'), action: DeclarativeStageAction }),
  z.strictObject({ kind: z.literal('video-checkpoint'), action: VideoCheckpointAction }),
])
export type StageAction = z.infer<typeof StageAction>

/** An accepted action as the daemon stores it. */
export const StageActionRecord = z.strictObject({
  mount: Id,
  n: z.int().positive(),
  atMs: EpochMs,
  action: StageAction,
})
export type StageActionRecord = z.infer<typeof StageActionRecord>

// --- Answers ---------------------------------------------------------------
// What the host-owned prompt submits. The server grades it against its own recomputation.

export const HashChainAnswer = z.strictObject({
  kind: z.literal('hash-chain'),
  /** Heights where a local check fails: a stale stored hash or a broken prevHash link. */
  invalidHeights: z.array(Height).max(12),
  /** Heights the attacker must rehash to leave the whole chain internally consistent. */
  rewriteHeights: z.array(Height).max(12),
})
export type HashChainAnswer = z.infer<typeof HashChainAnswer>

export const MerkleProofAnswer = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('merkle-proof'),
    mode: z.literal('assemble'),
    /** Sibling hashes from the leaf up to the root. */
    path: z.array(MerkleStep).max(64),
  }),
  z.strictObject({
    kind: z.literal('merkle-proof'),
    mode: z.literal('localize'),
    leafIndex: z.int().nonnegative(),
    /** Nodes compared, in order. */
    compared: z
      .array(z.strictObject({ level: z.int().nonnegative(), index: z.int().nonnegative() }))
      .max(128),
  }),
])
export type MerkleProofAnswer = z.infer<typeof MerkleProofAnswer>

export const UtxoLedgerAnswer = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('utxo-ledger'),
    mode: z.literal('verdicts'),
    verdicts: z.array(z.strictObject({ txid: Sha256Hex, verdict: TxVerdict })).max(12),
  }),
  z.strictObject({
    kind: z.literal('utxo-ledger'),
    mode: z.literal('ordering'),
    /** The conflicting transaction that takes effect under each ordering. */
    winners: z.array(Sha256Hex).max(6),
    /** What settles the conflict between two correctly signed spends. */
    decidedBy: z.enum(['signature', 'agreed-order', 'amount']),
  }),
])
export type UtxoLedgerAnswer = z.infer<typeof UtxoLedgerAnswer>

export const ForkChoiceAnswer = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('fork-choice'),
    mode: z.literal('reorg'),
    tip: Sha256Hex,
    disconnected: z.array(Sha256Hex).max(32),
    connected: z.array(Sha256Hex).max(32),
  }),
  z.strictObject({
    kind: z.literal('fork-choice'),
    mode: z.literal('race'),
    /** Index of the first event after which publishing the private branch causes a reorg, or null. */
    publishAfter: z.int().nonnegative().nullable(),
    reversed: z.array(Sha256Hex).max(32),
  }),
])
export type ForkChoiceAnswer = z.infer<typeof ForkChoiceAnswer>

export const BlockBuilderAnswer = z.discriminatedUnion('mode', [
  z.strictObject({
    kind: z.literal('block-builder'),
    mode: z.literal('build'),
    header: BlockHeader,
    txids: z.array(Sha256Hex).max(12),
  }),
  z.strictObject({
    kind: z.literal('block-builder'),
    mode: z.literal('audit'),
    verdicts: z
      .array(z.strictObject({ label: z.string().min(1).max(12), verdict: BlockVerdict }))
      .max(8),
  }),
])
export type BlockBuilderAnswer = z.infer<typeof BlockBuilderAnswer>

export const PredictionAnswer = z.strictObject({
  kind: z.literal('prediction'),
  choiceIds: z.array(Id).max(8),
})
export type PredictionAnswer = z.infer<typeof PredictionAnswer>

export const StageAnswer = z.union([
  HashChainAnswer,
  MerkleProofAnswer,
  UtxoLedgerAnswer,
  ForkChoiceAnswer,
  BlockBuilderAnswer,
  PredictionAnswer,
])
export type StageAnswer = z.infer<typeof StageAnswer>

// --- Transport -------------------------------------------------------------

export const STAGE_LIMITS = {
  actionBytes: 4096,
  actionsPerSecond: 10,
  actionsPerAttempt: 200,
  specBytes: 64 * 1024,
} as const

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i)

export const StageTheme = z.strictObject({
  rev: z.int().nonnegative(),
  bg: hexColor,
  fg: hexColor,
  accent: hexColor,
  border: hexColor,
  sansId: z.enum(['inter', 'system-sans']),
  monoId: z.enum(['jetbrains-mono', 'system-mono']),
  reducedMotion: z.boolean(),
})
export type StageTheme = z.infer<typeof StageTheme>

/** `window.agora.emit(op, data)`. The host resolves the grammar from the mounted artifact's kind. */
export const StageEmit = z.strictObject({
  op: z.string().min(1).max(64),
  data: z.record(z.string(), z.json()),
})
export type StageEmit = z.infer<typeof StageEmit>

export const HostToFrame = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('init'), spec: StageSpec, theme: StageTheme }),
  z.strictObject({ type: z.literal('theme'), theme: StageTheme }),
  z.strictObject({ type: z.literal('restore'), actions: z.array(StageAction).max(STAGE_LIMITS.actionsPerAttempt) }),
  z.strictObject({ type: z.literal('ack'), seq: z.int().positive() }),
  z.strictObject({ type: z.literal('freeze') }),
  z.strictObject({ type: z.literal('dispose') }),
])
export type HostToFrame = z.infer<typeof HostToFrame>

export const FrameToHost = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('resize'), height: z.number().min(0).max(100_000) }),
  z.strictObject({ type: z.literal('action'), emit: StageEmit }),
  z.strictObject({ type: z.literal('error'), code: z.string().min(1).max(64) }),
])
export type FrameToHost = z.infer<typeof FrameToHost>

/** Sequence numbers are per direction and start at 1. The bridge fills every field except `body`. */
const envelope = <B extends z.ZodType>(body: B) =>
  z.strictObject({
    v: z.literal(1),
    mount: Id,
    probe: Id,
    artifact: Id,
    seq: z.int().positive(),
    body,
  })

export const HostToFrameEnvelope = envelope(HostToFrame)
export type HostToFrameEnvelope = z.infer<typeof HostToFrameEnvelope>

export const FrameToHostEnvelope = envelope(FrameToHost)
export type FrameToHostEnvelope = z.infer<typeof FrameToHostEnvelope>

export const StageEnvelope = envelope(z.union([HostToFrame, FrameToHost]))
export type StageEnvelope<T = HostToFrame | FrameToHost> = {
  v: 1
  mount: string
  probe: string
  artifact: string
  seq: number
  body: T
}

/** Immutable manifest of something mounted inside a turn. The daemon supplies every field. */
export const StageArtifact = z
  .strictObject({
    hash: Sha256Hex,
    kind: StageKind,
    rendererVersion: z.string().min(1),
    scenarioId: Id,
    title: z.string().min(1).max(120),
    /** Complete text alternative. The task must be answerable from it. */
    alt: z.string().min(1).max(4000),
    spec: StageSpec,
  })
  .refine((a) => a.kind === a.spec.kind, { message: 'the artifact kind must match its spec', path: ['kind'] })
export type StageArtifact = z.infer<typeof StageArtifact>
