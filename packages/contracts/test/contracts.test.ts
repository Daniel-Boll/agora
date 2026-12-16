import { describe, expect, it } from 'vitest'
import {
  AssessmentContract,
  DeclarativeStageSpec,
  ExternalSignalInput,
  FrameToHostEnvelope,
  HostToFrameEnvelope,
  ProbeSpec,
  StageAction,
  StageArtifact,
  StageKind,
  StageSpec,
  StartInquiryRequest,
  SubmissionInput,
  TurnBlocks,
  VideoCheckpointStageSpec,
} from '../src/index.ts'

const H = 'a'.repeat(64)
const criterion = { id: 'c', text: 'c', role: 'mandatory', facet: 'recall', capability: 'identify', recallCore: true } as const
const family = (id: string, o: object = {}) => ({
  id, title: id, kind: 'retrieval', band: 'easy', targetLevel: 4, responseKind: 'constructed', retrieval: true,
  validator: { kind: 'model_rubric', id: 'g', version: '1' }, stageKind: null, prompt: 'p', criteria: [criterion],
  anchors: { positive: ['y'], negative: ['n'] }, ...o,
})
const contract = (o: object = {}) => ({
  v: 1, title: 'T', definition: 'd', objective: { verb: 'v', object: 'o', boundary: 'b' }, band: 'easy', executable: false,
  recall: { objectiveId: 'r', prompt: 'p', families: ['recall'] },
  families: [family('recall'), family('apply', { kind: 'application', retrieval: false })],
  misconceptions: [{ code: 'M', statement: 's', critical: true, temptingAnswer: 't', discriminatingFollowUp: 'f' }],
  remediation: 'r', ...o,
})
const messages = (schema: { safeParse(v: unknown): { error?: { issues: { message: string }[] } } }, value: unknown) =>
  schema.safeParse(value).error?.issues.map((i) => i.message).join('; ') ?? 'valid'

describe('assessment contract', () => {
  it('fills defaults', () => {
    expect(AssessmentContract.parse(contract())).toMatchObject({ exclusions: [], qualifiers: {}, families: [{ discriminates: [] }, {}] })
  })

  it.each([
    [{ families: [family('recall'), family('recall', { kind: 'trace' })] }, /ids must be unique/],
    [{ families: [family('recall'), family('b')] }, /materially different/],
    [{ recall: { objectiveId: 'r', prompt: 'p', families: ['nope'] } }, /unknown family/],
    [{ recall: { objectiveId: 'r', prompt: 'p', families: ['apply'] } }, /constructed retrieval/],
    [{ families: [family('recall'), family('a', { kind: 'trace', criteria: [{ ...criterion, role: 'extension' }] })] }, /mandatory criterion/],
    [{ families: [family('recall'), family('a', { kind: 'trace', criteria: [criterion, criterion] })] }, /criterion ids/],
    [{ families: [family('recall'), family('a', { kind: 'trace', discriminates: ['X'] })] }, /unknown misconception/],
    [{ level: 5 }, /[Uu]nrecognized/],
  ])('rejects %j', (change, message) => {
    expect(messages(AssessmentContract, contract(change))).toMatch(message)
  })
})

describe('turns', () => {
  const ask = { type: 'ask', templateId: 't', slots: {}, text: 'q?', responseKind: 'constructed', probeId: 'p' }
  const progress = { type: 'progress', text: 'ok', outcome: null }
  it('end with at most one question', () => {
    expect(messages(TurnBlocks, [progress, ask])).toBe('valid')
    expect(messages(TurnBlocks, [ask, progress])).toMatch(/must end the turn/)
    expect(messages(TurnBlocks, [ask, ask])).toMatch(/at most one question/)
    expect(messages(TurnBlocks, [{ ...progress, html: '<b>' }])).not.toBe('valid')
  })
})

describe('what a client may send', () => {
  it('defaults an inquiry to an explicit course at level 4', () => {
    expect(StartInquiryRequest.parse({ requestId: 'r', message: 'compilers' })).toMatchObject({ mode: 'course', targetLevel: 4 })
  })

  it('cannot include a grade, outcome or level in a submission', () => {
    const base = { requestId: 'r', sessionId: 's', probeId: 'p', baseSessionRev: 0, response: { kind: 'text', text: 'x' } }
    expect(messages(SubmissionInput, base)).toBe('valid')
    for (const extra of [{ outcome: 'pass' }, { level: 5 }, { correct: true }]) expect(messages(SubmissionInput, { ...base, ...extra })).not.toBe('valid')
  })

  it('needs exactly one target and a fitting reason in a signal', () => {
    const base = { requestId: crypto.randomUUID(), conceptId: 'A', kind: 'struggle', reason: 'learner_requested_clarification' }
    expect(messages(ExternalSignalInput, base)).toBe('valid')
    expect(messages(ExternalSignalInput, { ...base, topicLabel: 'x' })).toMatch(/exactly one/)
    expect(messages(ExternalSignalInput, { ...base, conceptId: undefined })).toMatch(/exactly one/)
    expect(messages(ExternalSignalInput, { ...base, kind: 'exposure' })).toMatch(/does not support/)
  })
})

describe('stage', () => {
  const body = (b: unknown) => ({ v: 1, mount: 'm', probe: 'p', artifact: H, seq: 1, body: b })

  it('has no action that claims success', () => {
    for (const kind of ['hash-chain', 'merkle-proof', 'utxo-ledger', 'fork-choice', 'block-builder', 'prediction', 'skill-map'])
      for (const op of ['pass', 'grade', 'complete', 'submit'])
        expect(StageAction.safeParse({ kind, action: { op, data: {} } }).success).toBe(false)
  })

  it('ties an action to the grammar of its own kind', () => {
    const rehash = { op: 'rehash', data: { height: 1 } }
    expect(messages(StageAction, { kind: 'hash-chain', action: rehash })).toBe('valid')
    expect(messages(StageAction, { kind: 'fork-choice', action: rehash })).not.toBe('valid')
    expect(messages(StageAction, { kind: 'hash-chain', action: { op: 'rehash', data: { height: 1, pass: true } } })).not.toBe('valid')
  })

  it('keeps the two directions of the protocol apart', () => {
    const emit = body({ type: 'action', emit: { op: 'rehash', data: { height: 1 } } })
    expect(messages(FrameToHostEnvelope, emit)).toBe('valid')
    expect(messages(HostToFrameEnvelope, emit)).not.toBe('valid')
    expect(messages(HostToFrameEnvelope, body({ type: 'freeze' }))).toBe('valid')
    expect(messages(FrameToHostEnvelope, body({ type: 'freeze' }))).not.toBe('valid')
    for (const change of [{ seq: 0 }, { v: 2 }, { token: 'x' }]) expect(messages(FrameToHostEnvelope, { ...emit, ...change })).not.toBe('valid')
  })

  it('refuses a seed or answer inside a public spec', () => {
    const spec = { kind: 'prediction', stimulus: [], choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], multiple: false }
    expect(messages(StageSpec, spec)).toBe('valid')
    expect(messages(StageSpec, { ...spec, seed: 's' })).not.toBe('valid')
    expect(messages(StageSpec, { ...spec, answer: ['a'] })).not.toBe('valid')
  })
})

describe('probe', () => {
  const probe = {
    v: 1, probeId: 'p', sessionId: 's', conceptId: 'c', ver: 1, graphRev: 1, policy: 'x', family: 'f', episode: 'e', instance: 'i',
    seed: null, phase: 'teaching', placement: null, courseOnly: false, band: 'easy', stretch: false, review: false, targetLevel: 4,
    responseKind: 'constructed', retrieval: true, recallObjective: 'r', criteria: [criterion], discriminates: [], claimTests: [],
    reveals: [], hardNeighbors: [], validator: { kind: 'model_rubric', id: 'g', version: '1' }, prompt: 'p', stage: null, issuedAt: 1,
  }
  it('is internally consistent', () => {
    expect(messages(ProbeSpec, probe)).toBe('valid')
    expect(messages(ProbeSpec, { ...probe, phase: 'placement' })).toMatch(/need a batch/)
    expect(messages(ProbeSpec, { ...probe, responseKind: 'stage' })).toMatch(/need an artifact/)
    expect(messages(ProbeSpec, { ...probe, retrieval: false })).toMatch(/only a retrieval/)
  })
})

describe('tier 2 declarative and tier 3 checkpoint specs', () => {
  const scene = {
    kind: 'declarative', version: 1, title: 'Partition', alt: 'Five voters split in two.', state: { split: 2 },
    root: { type: 'stack', children: [{ type: 'button', text: 'Record', actions: [{ emit: { op: 'partition', data: { left: { $state: 'split' } } } }] }] },
  }
  const declarative = { kind: 'declarative', scene, manifestHash: `sha256:${H}`, allowedOps: ['partition'] }
  const video = {
    kind: 'video-checkpoint', title: 'Leader election', alt: 'The clip pauses before the vote.', transcript: 'Five servers share term 7.',
    preCheckpointSrc: '/api/media/raft/pre.mp4', checkpointSec: 18, durationSec: 42, question: 'Which side elects a leader?', unlocked: false,
  }

  it('admits both kinds in StageKind, StageSpec and a matching artifact', () => {
    expect(StageKind.options).toEqual(expect.arrayContaining(['declarative', 'video-checkpoint']))
    expect(messages(DeclarativeStageSpec, declarative)).toBe('valid')
    expect(messages(VideoCheckpointStageSpec, video)).toBe('valid')
    for (const spec of [declarative, video]) {
      expect(messages(StageSpec, spec)).toBe('valid')
      const artifact = { hash: H, kind: spec.kind, rendererVersion: '1', scenarioId: 's', title: 't', alt: 'a', spec }
      expect(messages(StageArtifact, artifact)).toBe('valid')
      expect(messages(StageArtifact, { ...artifact, kind: 'prediction' })).toMatch(/must match its spec/)
    }
  })

  it('pins a declarative scene to its manifest and a closed set of ops', () => {
    expect(messages(DeclarativeStageSpec, { ...declarative, manifestHash: H })).toMatch(/manifest digest/)
    expect(messages(DeclarativeStageSpec, { ...declarative, allowedOps: ['partition', 'partition'] })).toMatch(/unique/)
    expect(messages(DeclarativeStageSpec, { ...declarative, allowedOps: ['pass'] })).toMatch(/cannot assert a pass/)
    expect(messages(DeclarativeStageSpec, { ...declarative, allowedOps: ['Reset!'] })).not.toBe('valid')
    expect(messages(DeclarativeStageSpec, { ...declarative, scene: { ...scene, version: 2 } })).not.toBe('valid')
    expect(messages(DeclarativeStageSpec, { ...declarative, scene: { ...scene, script: 'alert(1)' } })).not.toBe('valid')
    expect(messages(DeclarativeStageSpec, { ...declarative, answer: 'x' })).not.toBe('valid')
  })

  it('never carries the post-checkpoint cut in a public video spec', () => {
    expect(messages(StageSpec, { ...video, postCheckpointSrc: '/api/media/raft/post.mp4' })).not.toBe('valid')
    expect(messages(StageSpec, { ...video, postTranscript: 'The majority side.' })).not.toBe('valid')
    expect(messages(StageSpec, { ...video, unlocked: true })).not.toBe('valid')
    expect(messages(VideoCheckpointStageSpec, { ...video, checkpointSec: 42 })).toMatch(/strictly inside/)
    for (const src of ['https://cdn.example/x.mp4', '//cdn.example/x.mp4', '/api/media/../secret', 'javascript:alert(1)'])
      expect(messages(VideoCheckpointStageSpec, { ...video, preCheckpointSrc: src })).not.toBe('valid')
    expect(messages(VideoCheckpointStageSpec, { ...video, captionsVtt: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n' })).toBe('valid')
    expect(messages(VideoCheckpointStageSpec, { ...video, captionsVtt: '<script>' })).not.toBe('valid')
  })

  it('takes semantic actions for both kinds and never a pass', () => {
    expect(messages(StageAction, { kind: 'declarative', action: { op: 'partition', data: { left: 2, total: 5 } } })).toBe('valid')
    expect(messages(StageAction, { kind: 'declarative', action: { op: 'pass', data: {} } })).not.toBe('valid')
    expect(messages(StageAction, { kind: 'declarative', action: { op: 'partition', data: { nested: { a: 1 } } } })).not.toBe('valid')
    expect(messages(StageAction, { kind: 'declarative', action: { op: 'partition', data: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])) } })).toMatch(/too many/)
    expect(messages(StageAction, { kind: 'video-checkpoint', action: { op: 'reach-checkpoint', data: { atSec: 18 } } })).toBe('valid')
    expect(messages(StageAction, { kind: 'video-checkpoint', action: { op: 'set-rate', data: { rate: 1.5 } } })).toBe('valid')
    expect(messages(StageAction, { kind: 'video-checkpoint', action: { op: 'unlock', data: {} } })).not.toBe('valid')
  })
})
