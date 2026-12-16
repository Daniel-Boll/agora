import { beforeEach, describe, expect, it } from 'vitest'
import {
  acceptSubmission,
  buildCheck,
  commitTurn,
  createSession,
  currentProjection,
  issueProbe,
  loadGoal,
  loadGraph,
  loadOpenProbe,
  loadSession,
  loadSkillMap,
  openBrain,
  planFrontier,
  projectBrain,
  recordStageAction,
  resolveTerm,
  sha256Hex,
  stagePrefix,
  toPublicProbe,
  topologicalOrder,
} from '@agora/brain-core'
import { AssessmentContract, STAGE_LIMITS, type SubmissionResponse } from '@agora/contracts'
import {
  BLOCKCHAIN_GOAL_ID,
  BLOCKCHAIN_PACK,
  CONCEPT_IDS,
  CONCEPTS,
  generateScenario,
  gradeScenario,
  isStageFamily,
  seedBlockchainDomain,
  solveScenario,
  STAGE_FAMILY_IDS,
} from '../src/index.ts'

const NOW = Date.UTC(2026, 0, 5, 9)
const BY = { now: NOW, actor: 'test' }

describe('the curated pack', () => {
  it('has the five agreed concepts and six hard prerequisites in a valid order', () => {
    expect(CONCEPTS.map((c) => c.id)).toEqual(['bc-hash-commitments', 'bc-merkle-proofs', 'bc-tx-auth-utxo', 'bc-pow-fork-choice', 'bc-build-minimal-chain'])
    expect(BLOCKCHAIN_PACK.edges.filter((e) => e.kind === 'hard')).toHaveLength(6)
    const order = topologicalOrder(BLOCKCHAIN_PACK.edges)
    expect(order.ok).toBe(true)
    if (order.ok) expect([order.order[0], order.order.at(-1)]).toEqual([CONCEPT_IDS.hash, CONCEPT_IDS.build])
  })

  it.each(CONCEPTS.map((c) => [c.id, c] as const))('%s can be learned to level 5', (_, c) => {
    const contract = AssessmentContract.parse(c.contract)
    const kinds = contract.families.map((f) => f.kind)
    for (const kind of ['retrieval', 'distinguish', 'defense', 'teach_back']) expect(kinds).toContain(kind)
    const stages = contract.families.filter((f) => f.stageKind !== null)
    expect(stages).toHaveLength(2)
    expect(stages.every((f) => isStageFamily(f.id) && f.validator.kind === 'deterministic')).toBe(true)
    expect(contract.misconceptions.some((m) => m.critical)).toBe(true)
  })

  it('covers every grader', () => {
    expect(CONCEPTS.flatMap((c) => c.contract.families.filter((f) => f.stageKind).map((f) => f.id)).sort()).toEqual([...STAGE_FAMILY_IDS].sort())
  })
})

describe('seeding', () => {
  it('is safe to repeat', () => {
    const db = openBrain(':memory:')
    expect(seedBlockchainDomain(db, BY)).toEqual({ status: 'published', graphRevision: 1 })
    const graph = loadGraph(db)
    expect(seedBlockchainDomain(db, { ...BY, now: NOW + 1 })).toEqual({ status: 'unchanged', graphRevision: 1 })
    expect(loadGraph(db)).toEqual(graph)
    expect(resolveTerm(db, 'hash chain', 'blockchain')).toEqual({ kind: 'resolved', conceptId: CONCEPT_IDS.hash })
    expect(loadGoal(db, BLOCKCHAIN_GOAL_ID)!.targets).toHaveLength(5)
    expect(loadSkillMap(db, { asOf: NOW, goalId: BLOCKCHAIN_GOAL_ID })).toMatchObject({ scaleProgress: 0, unsampledCount: 5 })
    expect(planFrontier(graph, projectBrain(db, { asOf: NOW }), loadGoal(db, BLOCKCHAIN_GOAL_ID)).teach.map((t) => t.conceptId)).toEqual([CONCEPT_IDS.hash])
  })
})

describe('one real question from scenario to level', () => {
  let db: ReturnType<typeof openBrain>
  let now: number
  let n: number
  beforeEach(() => {
    db = openBrain(':memory:')
    now = NOW
    n = 0
    seedBlockchainDomain(db, BY)
    createSession(db, { id: 's', goalId: BLOCKCHAIN_GOAL_ID })
  })

  const ask = (conceptId: string, family: string) => {
    const seed = `private-seed-${++n}`
    const scenario = isStageFamily(family) ? generateScenario(family, seed) : null
    const probe = issueProbe(loadGraph(db), projectBrain(db, { asOf: now }), {
      probeId: `p${n}`, sessionId: 's', conceptId, family, episode: `e${n}`, instance: scenario?.instance ?? `i${n}`,
      seed: scenario ? seed : null, phase: 'teaching', stage: scenario?.artifact ?? null, now,
    })
    commitTurn(db, {
      requestId: `ask${n}`, sessionId: 's', baseSessionRev: loadSession(db, 's').rev, submissionId: null, evidence: [], sessionState: {}, now,
      respond: () => ({
        blocks: [{ type: 'ask', templateId: 't', slots: {}, text: probe.prompt, responseKind: probe.responseKind, probeId: probe.probeId }],
        nextProbe: probe,
        mood: 'probing',
      }),
    })
    return probe
  }
  const answer = (response: SubmissionResponse) => {
    const probe = loadOpenProbe(db, 's')!
    const id = `a${n}`
    const signals = { selfCorrected: false, reportedDifficulty: false, effortless: false, usedOutsideHelp: false }
    const { inputDigest } = acceptSubmission(db, { requestId: id, sessionId: 's', probeId: probe.probeId, baseSessionRev: loadSession(db, 's').rev, response, signals }, { now, digestKey: 'key' })
    const payload = buildCheck({
      probe, contract: loadGraph(db).contracts[`${probe.conceptId}@1`]!, response, inputDigest, signals,
      receipt: response.kind === 'stage' && isStageFamily(probe.family) ? gradeScenario(probe.family, probe.seed!, response.answer) : null,
      proposal: response.kind === 'text'
        ? { probeId: probe.probeId, observations: probe.criteria.map((c) => ({ criterionId: c.id, finding: 'met', evidence: { startByte: 0, endByte: 2 } })), errorCode: null, candidates: [] }
        : null,
    })
    commitTurn(db, {
      requestId: `turn${n}`, sessionId: 's', baseSessionRev: loadSession(db, 's').rev, submissionId: id, sessionState: {}, now,
      evidence: [{ eventId: `ev${n}`, conceptId: probe.conceptId, ver: 1, atMs: now, submissionId: id, probeId: probe.probeId, payload }],
      respond: () => ({ blocks: [], nextProbe: null, mood: 'contemplative' }),
    })
    return currentProjection(projectBrain(db, { asOf: now }), loadGraph(db), probe.conceptId)!
  }

  it('a cold recall and a solved stage reach 4, and the client never sees the seed', () => {
    ask(CONCEPT_IDS.hash, 'recall')
    expect(answer({ kind: 'text', text: 'ok' }).level).toBeLessThan(4)
    const probe = ask(CONCEPT_IDS.hash, 'commitment-audit')
    expect(JSON.stringify(toPublicProbe(probe))).not.toContain('private-seed')
    const state = answer({ kind: 'stage', answer: solveScenario('commitment-audit', probe.seed!), prefix: null })
    expect(state).toMatchObject({ level: 4, peak: 4, recallState: { intervalDays: 3 } })
  })

  it('a classic wrong answer names its belief and reopens teaching', () => {
    const probe = ask(CONCEPT_IDS.hash, 'hash-chain-tamper-trace')
    const { spec } = probe.stage!
    if (spec.kind !== 'hash-chain') throw new Error('wrong stage')
    const only = [spec.attack.height]
    const state = answer({ kind: 'stage', answer: { kind: 'hash-chain', invalidHeights: only, rewriteHeights: only }, prefix: null })
    expect(state).toMatchObject({ level: 0, claims: [{ code: 'HC_LOCAL_EDIT_STAYS_LOCAL', status: 'active', blocking: true }] })
  })

  it('stores actions in order without grading them, and locks them with the answer', () => {
    const probe = ask(CONCEPT_IDS.hash, 'hash-chain-tamper-trace')
    const act = (k: number, height = 1, op = 'rehash', kind = 'hash-chain') =>
      recordStageAction(db, { probeId: probe.probeId, mount: 'm', n: k, now: (now += 200), action: { kind, action: { op, data: { height } } } })
    expect(act(1)).toEqual({ acknowledged: 1, repeated: false })
    expect(act(1)).toEqual({ acknowledged: 1, repeated: true })
    expect(() => act(1, 2)).toThrow(/already recorded/)
    expect(() => act(3)).toThrow(/expected action 2/)
    expect(() => act(2, 1, 'pass')).toThrow(/unknown stage action/)
    expect(() => act(2, 1, 'rehash', 'fork-choice')).toThrow(/unknown stage action/)
    act(2, 2)
    expect(projectBrain(db, { asOf: now }).concepts[`${CONCEPT_IDS.hash}@1`]?.level ?? 0).toBe(0)

    const solved = solveScenario('hash-chain-tamper-trace', probe.seed!)
    const { digest, actions } = stagePrefix(db, probe.probeId, 'm', 2)
    expect(actions).toHaveLength(2)
    const respond = (prefix: { mount: string; through: number; digest: string }) => answer({ kind: 'stage', answer: solved, prefix })
    expect(() => respond({ mount: 'm', through: 2, digest: sha256Hex('forged') })).toThrow()
    expect(respond({ mount: 'm', through: 2, digest }).assessed).toBe(true)
    expect(() => act(3)).toThrow(/locked/)
  })

  it('limits a burst of actions', () => {
    const probe = ask(CONCEPT_IDS.hash, 'hash-chain-tamper-trace')
    const act = (k: number) =>
      recordStageAction(db, { probeId: probe.probeId, mount: 'm', n: k, now, action: { kind: 'hash-chain', action: { op: 'reset', data: {} } } })
    for (let k = 1; k <= STAGE_LIMITS.actionsPerSecond; k++) act(k)
    expect(() => act(STAGE_LIMITS.actionsPerSecond + 1)).toThrow(/per second/)
  })
})
