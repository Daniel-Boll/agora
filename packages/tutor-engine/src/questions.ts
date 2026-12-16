import {
  buildCheck,
  conceptKey,
  contractOf,
  currentProjection,
  DAY_MS,
  DEFAULT_POLICIES,
  expandCapabilities,
  issueProbe,
  nextNeed,
  project,
  sha256Hex,
  type BrainProjection,
  type GraphSnapshot,
  type ProbeRequest,
} from '@agora/brain-core'
import type { AssessmentContract, ConceptProjection, EvidenceEvent, Goal, TaskFamily } from '@agora/contracts'
import { generateScenario, isStageFamily } from '@agora/domain-blockchain'

/** Everything a planning decision may read. All of it comes from the database at one moment. */
export interface World {
  graph: GraphSnapshot
  projection: BrainProjection
  ledger: readonly EvidenceEvent[]
  goal: Goal
  sessionId: string
  now: number
  newId: (prefix: string) => string
  newSeed: () => string
}

const BANDS = ['easy', 'intermediate', 'difficult'] as const
export const bandIndex = (band: TaskFamily['band']): number => BANDS.indexOf(band)

/** Preference between otherwise equal tasks: retrieve first, then use it. */
const KIND_ORDER: readonly TaskFamily['kind'][] = [
  'retrieval', 'application', 'transfer', 'trace', 'distinguish', 'teach_back', 'defense',
]

export const stateOf = (w: World, conceptId: string): ConceptProjection | undefined =>
  currentProjection(w.projection, w.graph, conceptId)

export const contractFor = (w: World, conceptId: string): AssessmentContract => {
  const contract = contractOf(w.graph, conceptId)
  if (!contract) throw new Error(`no contract for ${conceptId}`)
  return contract
}

/** One concrete question that could be asked, and what a clean answer to it would be worth right now. */
export interface Candidate {
  request: ProbeRequest
  family: TaskFamily
  /** It would count as evidence. */
  qualified: boolean
  /** It would count as retrieved from memory. */
  cold: boolean
  /** Levels a full answer would add. */
  gain: number
  /** Repair objectives and misconceptions it would settle. */
  clears: number
  /** It supplies the evidence this concept needs next. */
  fits: boolean
  uses: number
}

export const isUseful = (c: Candidate): boolean => c.clears > 0 || c.gain > 0 || c.fits

interface Options {
  avoid?: readonly string[]
  only?: readonly string[]
  /** Prefer easier or harder tasks, once usefulness is equal. */
  shift?: 'easier' | 'harder' | null
}

/**
 * Ranks the questions available for one concept. Each is tried against the real reducer with an ideal answer, so
 * the tutor never promises credit under rules of its own.
 */
export function rankQuestions(w: World, conceptId: string, o: Options = {}): Candidate[] {
  const contract = contractFor(w, conceptId)
  const need = nextNeed(stateOf(w, conceptId))
  const families = contract.families.filter(
    (f) => !o.avoid?.includes(f.id) && (o.only === undefined || o.only.includes(f.id)),
  )
  const candidates = families.flatMap((family) =>
    requestsFor(w, conceptId, contract, family).map((request): Candidate => {
      const trial = simulate(w, request)
      const provides = expandCapabilities(family.criteria.map((c) => c.capability))
      return {
        request,
        family,
        ...trial,
        fits:
          need !== null &&
          trial.qualified &&
          provides.has(need.capability) &&
          (!need.cold || trial.cold) &&
          !need.avoidFamilies.includes(family.id),
        uses: w.ledger.filter(
          (e) => e.payload.kind === 'check' && e.conceptId === conceptId && e.payload.family === family.id,
        ).length,
      }
    }),
  )
  const direction = o.shift === 'easier' ? 1 : o.shift === 'harder' ? -1 : 0
  return candidates.sort(
    (a, b) =>
      Math.sign(b.clears) - Math.sign(a.clears) ||
      Number(isUseful(b)) - Number(isUseful(a)) ||
      direction * (bandIndex(a.family.band) - bandIndex(b.family.band)) ||
      b.gain - a.gain ||
      Number(b.fits) - Number(a.fits) ||
      Number(b.qualified) - Number(a.qualified) ||
      a.uses - b.uses ||
      KIND_ORDER.indexOf(a.family.kind) - KIND_ORDER.indexOf(b.family.kind),
  )
}

/** The wordings or scenarios one family offers today. */
function requestsFor(w: World, conceptId: string, contract: AssessmentContract, family: TaskFamily): ProbeRequest[] {
  const base = {
    probeId: w.newId('probe'),
    sessionId: w.sessionId,
    conceptId,
    family: family.id,
    episode: w.newId('episode'),
    phase: 'teaching' as const,
    now: w.now,
  }
  if (isStageFamily(family.id)) return [stageRequest(w, base, family.id)]
  if (family.retrieval) return [{ ...base, instance: `${family.id}:${base.episode}` }]
  // The wording of these never changes, so a second try on the same day would be answered from the screen.
  const today = Math.floor(w.now / DAY_MS)
  if (family.kind !== 'defense') return [{ ...base, instance: `${family.id}:${today}` }]

  const claims = stateOf(w, conceptId)?.claims.filter((c) => c.status !== 'resolved').map((c) => c.code) ?? []
  const objections: ProbeRequest[] = [...contract.misconceptions]
    .sort((a, b) => Number(claims.includes(b.code)) - Number(claims.includes(a.code)))
    .map((m) => ({
      ...base,
      instance: `defense:${m.code}:${today}`,
      claimTests: [m.code],
      prompt: `Someone claims: "${m.statement}" How do you respond?`,
    }))
  const isGenericWording = objections.some((x) => x.prompt === family.prompt)
  return isGenericWording ? objections : [...objections, { ...base, instance: `defense:standard:${today}` }]
}

type StageBase = Pick<ProbeRequest, 'probeId' | 'sessionId' | 'conceptId' | 'family' | 'episode' | 'phase' | 'now'>

/** Builds a new scenario, trying again in the unlikely case that this learner has already met it. */
export function stageRequest(w: World, base: StageBase, family: Parameters<typeof generateScenario>[0]): ProbeRequest {
  const seen = new Set(w.ledger.flatMap((e) => (e.payload.kind === 'check' ? [e.payload.instance] : [])))
  for (let attempt = 0; ; attempt++) {
    const seed = w.newSeed()
    const { instance, prompt, artifact } = generateScenario(family, seed)
    if (seen.has(instance) && attempt < 8) continue
    return { ...base, instance, seed, prompt, stage: artifact }
  }
}

/** Runs the reducer over the ledger plus one ideal answer. */
function simulate(w: World, request: ProbeRequest): Pick<Candidate, 'qualified' | 'cold' | 'gain' | 'clears'> {
  const probe = issueProbe(w.graph, w.projection, request)
  const seq = (w.ledger.at(-1)?.seq ?? 0) + 1
  const eventId = `trial:${probe.probeId}`
  const trusted = probe.validator.kind === 'deterministic'
  const payload = buildCheck({
    probe,
    contract: w.graph.contracts[conceptKey(probe.conceptId, probe.ver)]!,
    response: { kind: 'text', text: '.' },
    inputDigest: eventId,
    receipt: trusted
      ? {
          receiptId: eventId,
          validator: probe.validator,
          digest: sha256Hex(eventId),
          observations: probe.criteria.map((c) => ({ criterionId: c.id, finding: 'met' })),
          errorCode: null,
        }
      : null,
    proposal: trusted
      ? null
      : {
          probeId: probe.probeId,
          observations: probe.criteria.map((c) => ({
            criterionId: c.id,
            finding: 'met',
            evidence: { startByte: 0, endByte: 1 },
          })),
          errorCode: null,
          candidates: [],
        },
  })
  const event: EvidenceEvent = {
    seq,
    eventId,
    conceptId: probe.conceptId,
    ver: probe.ver,
    atMs: w.now,
    submissionId: eventId,
    probeId: probe.probeId,
    voids: null,
    policy: DEFAULT_POLICIES.current,
    payload,
  }
  const after = project([...w.ledger, event], w.graph, DEFAULT_POLICIES, w.now)
  const decision = after.decisions[eventId]!
  const open = (p: ConceptProjection | undefined) =>
    p ? p.repairs.reduce((n, r) => n + r.remaining.length, 0) + p.claims.filter((c) => c.blocking).length : 0
  const [was, is] = [stateOf(w, probe.conceptId), currentProjection(after, w.graph, probe.conceptId)]
  return {
    qualified: decision.qualified,
    cold: decision.cold,
    gain: (is?.level ?? 0) - (was?.level ?? 0),
    clears: open(was) - open(is),
  }
}
