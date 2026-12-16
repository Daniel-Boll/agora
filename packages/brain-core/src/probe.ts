import { createHmac } from 'node:crypto'
import {
  CheckPayload,
  ProbeSpec,
  type AssessmentContract,
  type Assistance,
  type AssessmentProposal,
  type EvidenceRef,
  type GradeReceipt,
  type LearnerSignals,
  type ProbePhase,
  type PublicProbe,
  type StageArtifact,
  type SubmissionResponse,
} from '@agora/contracts'
import { BrainError } from './errors.ts'
import { conceptKey, hardGraph, type GraphSnapshot } from './graph.ts'
import { canonicalJson } from './json.ts'
import { DEFAULT_POLICIES } from './policy.ts'
import { currentProjection, type BrainProjection } from './projector.ts'

export interface ProbeRequest {
  probeId: string
  sessionId: string
  conceptId: string
  family: string
  episode: string
  instance: string
  seed?: string | null
  phase: ProbePhase
  placement?: { batchId: string; closes: boolean } | null
  courseOnly?: boolean
  stretch?: boolean
  claimTests?: string[]
  reveals?: string[]
  /** Overrides the family's default wording for this instance. */
  prompt?: string
  stage?: StageArtifact | null
  now: number
}

/**
 * Freezes a question from a reviewed task family. The rubric, capabilities and review scope come from the
 * contract and the current projection, so a caller cannot ask for credit the family does not support.
 */
export function issueProbe(graph: GraphSnapshot, projection: BrainProjection, r: ProbeRequest): ProbeSpec {
  const concept = graph.concepts[r.conceptId]
  if (concept?.status !== 'active') throw new BrainError('not_found', `no active concept ${r.conceptId}`)
  const contract = graph.contracts[conceptKey(concept.id, concept.ver)]!
  const family = contract.families.find((f) => f.id === r.family)
  if (!family) throw new BrainError('not_found', `${r.conceptId} has no task family ${r.family}`)

  const state = currentProjection(projection, graph, concept.id)
  const level = state?.level ?? 0
  const isRecall = contract.recall.families.includes(family.id)
  // Every promotion included a cold recall, so any earned level covers the recall objective.
  const earned = level > 0 && (isRecall || family.targetLevel <= level)
  const review =
    earned &&
    !r.courseOnly &&
    r.phase !== 'practice' &&
    (r.phase === 'review' || r.phase === 'final' || (isRecall && (state?.recallState?.due ?? false)))

  const { parents, children } = hardGraph(graph.edges)
  return ProbeSpec.parse({
    v: 1,
    probeId: r.probeId,
    sessionId: r.sessionId,
    conceptId: concept.id,
    ver: concept.ver,
    graphRev: graph.revision,
    policy: DEFAULT_POLICIES.current,
    family: family.id,
    episode: r.episode,
    instance: r.instance,
    seed: r.seed ?? null,
    phase: r.phase,
    placement: r.placement ?? null,
    courseOnly: r.courseOnly ?? false,
    band: family.band,
    stretch: r.stretch ?? false,
    review,
    targetLevel: review ? Math.min(family.targetLevel, level) : family.targetLevel,
    responseKind: family.responseKind,
    retrieval: family.retrieval,
    recallObjective: isRecall ? contract.recall.objectiveId : null,
    criteria: family.criteria,
    discriminates: family.discriminates,
    claimTests: r.claimTests ?? [],
    reveals: r.reveals ?? [],
    hardNeighbors: [...new Set([...parents(concept.id), ...children(concept.id)])].sort(),
    validator: family.validator,
    prompt: r.prompt ?? family.prompt,
    stage: r.stage ?? null,
    issuedAt: r.now,
  } satisfies ProbeSpec)
}

export function toPublicProbe(probe: ProbeSpec): PublicProbe {
  return {
    probeId: probe.probeId,
    conceptId: probe.conceptId,
    responseKind: probe.responseKind,
    prompt: probe.prompt,
    stage: probe.stage,
  }
}

/** Keyed so a stored digest cannot be matched against guessed answers without the installation secret. */
export function digestResponse(response: SubmissionResponse, key: string): string {
  return createHmac('sha256', key).update(canonicalJson(response)).digest('hex')
}

export interface CheckInput {
  probe: ProbeSpec
  contract: AssessmentContract
  response: SubmissionResponse
  inputDigest: string
  signals?: LearnerSignals
  aid?: { level: Exclude<Assistance, 'none'>; atMs: number; ref: string }[]
  /** From a trusted server-side validator. Its findings win over the proposal's. */
  receipt?: GradeReceipt | null
  /** From the language grader. */
  proposal?: AssessmentProposal | null
}

const invalid = (message: string, detail?: unknown) => new BrainError('invalid_assessment', message, detail)

const isUtf8Boundary = (bytes: Uint8Array, at: number) =>
  at === bytes.length || (bytes[at]! & 0b1100_0000) !== 0b1000_0000

/**
 * Turns a submission and its grading into the payload of one ledger check. Throws on any unsupported claim:
 * invented criteria or receipts, a span outside the answer, or credit without evidence. With neither a
 * receipt nor a proposal the check is recorded as ungraded.
 */
export function buildCheck(input: CheckInput): CheckPayload {
  const { probe, contract, response } = input
  const receipt = input.receipt ?? null
  const proposal = input.proposal ?? null
  const findings = new Map<string, { finding: 'met' | 'missing' | 'contradicted' | 'unclear'; evidence: EvidenceRef | null }>()
  const known = new Set(probe.criteria.map((c) => c.id))
  const put = (id: string, value: { finding: 'met' | 'missing' | 'contradicted' | 'unclear'; evidence: EvidenceRef | null }) => {
    if (!known.has(id)) throw invalid(`unknown criterion ${id}`)
    if (findings.has(id)) throw invalid(`criterion ${id} graded twice`)
    findings.set(id, value)
  }

  const dontKnow = response.kind === 'dont_know'
  let error: CheckPayload['error'] = null
  if (dontKnow) for (const id of known) put(id, { finding: 'missing', evidence: null })
  else {
    if (receipt) {
      if (probe.validator.kind !== 'deterministic' || receipt.validator.id !== probe.validator.id)
        throw invalid('receipt is not from this probe’s validator')
      for (const o of receipt.observations)
        put(o.criterionId, { finding: o.finding, evidence: { receiptId: receipt.receiptId } })
      if (receipt.errorCode !== null)
        error = {
          code: receipt.errorCode,
          evidence: { receiptId: receipt.receiptId },
          discriminating: probe.discriminates.includes(receipt.errorCode),
        }
    }
    if (proposal) {
      if (proposal.probeId !== probe.probeId) throw invalid('proposal is for another probe')
      const bytes = new TextEncoder().encode(response.kind === 'text' ? response.text : '')
      const byReceipt = new Set(findings.keys())
      const seen = new Set<string>()
      for (const o of proposal.observations) {
        if (seen.has(o.criterionId)) throw invalid(`criterion ${o.criterionId} graded twice`)
        seen.add(o.criterionId)
        checkEvidence(o.evidence, bytes, receipt)
        if ((o.finding === 'met' || o.finding === 'contradicted') && o.evidence === null)
          throw invalid(`criterion ${o.criterionId} is ${o.finding} without evidence`)
        // A verified result settles the fact. The grader cannot overrule it.
        if (!byReceipt.has(o.criterionId)) put(o.criterionId, { finding: o.finding, evidence: o.evidence })
      }
      if (proposal.errorCode !== null && !error) {
        const contradicted = proposal.observations.find((o) => o.finding === 'contradicted')
        if (!contradicted) throw invalid('error code without a contradicted criterion')
        error = { code: proposal.errorCode, evidence: contradicted.evidence, discriminating: false }
      }
    }
    if ((receipt || proposal) && findings.size !== known.size)
      throw invalid('every criterion needs exactly one finding', {
        missing: [...known].filter((id) => !findings.has(id)),
      })
    if (error && !contract.misconceptions.some((m) => m.code === error!.code))
      throw invalid(`unknown error code ${error.code}`)
  }

  return CheckPayload.parse({
    kind: 'check',
    v: 1,
    sessionId: probe.sessionId,
    graphRev: probe.graphRev,
    family: probe.family,
    episode: probe.episode,
    instance: probe.instance,
    inputDigest: input.inputDigest,
    phase: probe.phase,
    placement: probe.placement,
    courseOnly: probe.courseOnly,
    band: probe.band,
    stretch: probe.stretch,
    review: probe.review,
    targetLevel: probe.targetLevel,
    responseKind: probe.responseKind,
    retrieval: probe.retrieval,
    recallObjective: probe.recallObjective,
    aid: input.aid ?? [],
    criteria: probe.criteria.map((c) => ({ ...c, ...(findings.get(c.id) ?? { finding: 'unclear', evidence: null }) })),
    error,
    claimTests: probe.claimTests,
    reveals: probe.reveals,
    hardNeighbors: probe.hardNeighbors,
    signals: input.signals ?? {
      selfCorrected: false,
      reportedDifficulty: false,
      effortless: false,
      usedOutsideHelp: false,
    },
    validator: probe.validator,
    receiptDigest: receipt?.digest ?? null,
    graded: dontKnow || receipt !== null || proposal !== null,
    audit: null,
  } satisfies CheckPayload)
}

function checkEvidence(evidence: EvidenceRef | null, bytes: Uint8Array, receipt: GradeReceipt | null): void {
  if (evidence === null) return
  if ('receiptId' in evidence) {
    if (evidence.receiptId !== receipt?.receiptId) throw invalid(`unknown receipt ${evidence.receiptId}`)
    return
  }
  const { startByte, endByte } = evidence
  if (startByte >= endByte || endByte > bytes.length) throw invalid('evidence span is outside the answer', evidence)
  if (!isUtf8Boundary(bytes, startByte) || !isUtf8Boundary(bytes, endByte))
    throw invalid('evidence span splits a character', evidence)
}
