import { describe, expect, it } from 'vitest'
import { StageAnswer, type StageSpec } from '@agora/contracts'
import { CONCEPTS, generateScenario, gradeScenario, solveScenario, STAGE_FAMILY_IDS, type StageFamilyId } from '../src/index.ts'

const SEEDS = Array.from({ length: 25 }, (_, i) => `seed-${i}`)
const contractFamily = (id: StageFamilyId) => CONCEPTS.flatMap((c) => c.contract.families).find((f) => f.id === id)!

/** The first seed whose answer fits, so each trap is tested on a scenario that contains it. */
function scenario<S extends StageSpec['kind']>(family: StageFamilyId, _kind: S, wanted: (answer: any, spec: any) => boolean = () => true) {
  for (const seed of SEEDS) {
    const spec = generateScenario(family, seed).artifact.spec as Extract<StageSpec, { kind: S }>
    const answer = solveScenario(family, seed) as any
    if (wanted(answer, spec)) return { seed, spec: spec as any, answer }
  }
  throw new Error(`no seed for ${family}`)
}

const findings = (r: ReturnType<typeof gradeScenario>) =>
  Object.fromEntries(r.observations.map((o) => [o.criterionId, o.finding]))

describe.each(STAGE_FAMILY_IDS)('%s', (family) => {
  it('accepts its own solution for many seeds and covers the published rubric', () => {
    const spec = contractFamily(family)
    for (const seed of SEEDS) {
      const receipt = gradeScenario(family, seed, solveScenario(family, seed))
      expect(findings(receipt)).toEqual(Object.fromEntries(spec.criteria.map((c) => [c.id, 'met'])))
      expect(receipt.errorCode).toBeNull()
      expect(receipt.validator).toEqual(spec.validator)
    }
  })

  it('is repeatable from the seed, varies between seeds and hides seed and answer', () => {
    const seed = 'a-very-secret-seed'
    const scenario = generateScenario(family, seed)
    expect(generateScenario(family, seed)).toEqual(scenario)
    expect(scenario.artifact.kind).toBe(contractFamily(family).stageKind)
    expect(new Set(SEEDS.map((s) => generateScenario(family, s).instance)).size).toBe(SEEDS.length)
    expect(JSON.stringify(scenario)).not.toContain(seed)
    expect(scenario.artifact.alt.length).toBeLessThan(3500)
    expect(StageAnswer.safeParse(scenario.artifact.spec).success).toBe(false)
  })

  it('rejects an answer of another shape', () => {
    for (const answer of [{ kind: 'skill-map' }, { kind: 'prediction', choiceIds: [], pass: true }, null, 'pass'])
      expect(() => gradeScenario(family, 'seed-1', answer)).toThrow(/does not fit/)
  })

  it('binds the receipt to the scenario and the exact answer', () => {
    const answer = solveScenario(family, 'seed-1')
    const receipt = gradeScenario(family, 'seed-1', answer)
    expect(gradeScenario(family, 'seed-1', answer)).toEqual(receipt)
    expect(gradeScenario(family, 'seed-2', answer).digest).not.toBe(receipt.digest)
  })
})

describe('each trap names the belief behind it', () => {
  it('hash chain', () => {
    const f = 'hash-chain-tamper-trace'
    const { seed, spec, answer } = scenario(f, 'hash-chain', (_, s) => s.attack.rehashThrough !== null)
    expect(answer.invalidHeights).toEqual([spec.attack.rehashThrough + 1])
    expect(gradeScenario(f, seed, { ...answer, invalidHeights: [] }).errorCode).toBe('HC_REHASH_RESTORES_TRUST')
    expect(gradeScenario(f, seed, { ...answer, rewriteHeights: [spec.attack.height] }).errorCode).toBe('HC_LOCAL_EDIT_STAYS_LOCAL')
    expect(gradeScenario(f, seed, { ...answer, invalidHeights: answer.rewriteHeights }).errorCode).toBe('HC_EVERY_LATER_BLOCK_FAILS')
  })

  it('commitment', () => {
    const f = 'commitment-audit'
    const { seed, spec, answer } = scenario(f, 'prediction')
    const value = (label: string): string => spec.stimulus.find((s: any) => s.label === label).value
    const commitment = value('Published commitment')
    const twin = ['A', 'B', 'C'].find(
      (l) => value(`SHA-256 of reveal ${l}`) !== commitment && value(`SHA-256 of reveal ${l}`).startsWith(commitment.slice(0, 3)),
    )
    expect(twin).toBeDefined()
    expect(gradeScenario(f, seed, { ...answer, choiceIds: [...answer.choiceIds, `open-${twin}`] }).errorCode).toBe('HC_PREFIX_IS_ENOUGH')
    expect(gradeScenario(f, seed, { ...answer, choiceIds: [answer.choiceIds[0], 'means-true'] }).errorCode).toBe('HC_HASH_PROVES_TRUTH')
  })

  it('Merkle path', () => {
    const f = 'merkle-path-assembly'
    const { seed, answer } = scenario(f, 'merkle-proof')
    const flipped = answer.path.map((s: any, i: number) => (i === 0 ? { ...s, side: s.side === 'left' ? 'right' : 'left' } : s))
    const receipt = gradeScenario(f, seed, { ...answer, path: flipped })
    expect(receipt.errorCode).toBe('MP_ORDER_IRRELEVANT')
    expect(findings(receipt)).toEqual({ 'sibling-selection': 'met', 'concatenation-side': 'missing' })
    expect(findings(gradeScenario(f, seed, { ...answer, path: answer.path.slice(1) }))['sibling-selection']).toBe('missing')
  })

  it('Merkle localization', () => {
    const f = 'merkle-tamper-localization'
    const { seed, spec, answer } = scenario(f, 'merkle-proof')
    const leaves = spec.trusted[0].map((_: string, index: number) => ({ level: 0, index }))
    const scan = gradeScenario(f, seed, { ...answer, compared: leaves })
    expect(scan.errorCode).toBe('MP_NEEDS_EVERY_LEAF')
    expect(findings(scan)).toEqual({ 'locates-leaf': 'met', 'prunes-equal-subtrees': 'missing' })
    // A lucky guess with no comparisons finds the leaf and shows no method.
    expect(findings(gradeScenario(f, seed, { ...answer, compared: [] }))['prunes-equal-subtrees']).toBe('missing')
    // Looking at the equal sibling instead settles the same question.
    const siblings = [...answer.compared.slice(0, -1), { level: 0, index: answer.leafIndex ^ 1 }]
    expect(findings(gradeScenario(f, seed, { ...answer, compared: siblings }))['prunes-equal-subtrees']).toBe('met')
  })

  it('UTXO verdicts', () => {
    const f = 'utxo-verdicts'
    const { seed, spec, answer } = scenario(f, 'utxo-ledger')
    const count = (v: string) => answer.verdicts.filter((x: any) => x.verdict === v).length
    expect([count('accept'), count('missing-or-spent-input'), count('wrong-owner'), count('bad-signature'), count('overspend')]).toEqual([3, 1, 1, 1, 1])
    const accepting = (verdict: string) => ({
      ...answer,
      verdicts: answer.verdicts.map((v: any) => (v.verdict === verdict ? { ...v, verdict: 'accept' } : v)),
    })
    const naive = gradeScenario(f, seed, accepting('missing-or-spent-input'))
    expect(naive.errorCode).toBe('TX_SIGNATURE_PREVENTS_DOUBLE_SPEND')
    expect(findings(naive)).toEqual({ authorization: 'met', 'unspent-inputs': 'missing', conservation: 'met' })
    expect(gradeScenario(f, seed, accepting('wrong-owner')).errorCode).toBe('TX_ANY_VALID_SIGNATURE_SPENDS')
    expect(spec.verifiedSignatures).toHaveLength(spec.transactions.length - 1)
  })

  it('double-spend ordering', () => {
    const f = 'double-spend-ordering'
    const { seed, answer } = scenario(f, 'utxo-ledger')
    expect(new Set(answer.winners).size).toBe(2)
    expect(gradeScenario(f, seed, { ...answer, decidedBy: 'signature' }).errorCode).toBe('TX_SIGNATURE_PREVENTS_DOUBLE_SPEND')
  })

  it('fork choice', () => {
    const f = 'fork-choice-reorg'
    const longestTip = (spec: any) =>
      spec.blocks.reduce((a: any, b: any) => (b.header.height > a.header.height ? b : a)).id
    const moved = scenario(f, 'fork-choice', (a) => a.disconnected.length > 0)
    const longest = { ...moved.answer, tip: longestTip(moved.spec) }
    expect(longest.tip).not.toBe(moved.answer.tip)
    expect(gradeScenario(f, moved.seed, longest).errorCode).toBe('PW_LONGEST_BY_COUNT')

    const stayed = scenario(f, 'fork-choice', (a) => a.disconnected.length === 0)
    expect(stayed.answer.tip).toBe(stayed.spec.currentTip)
    const parents = new Set(stayed.spec.blocks.map((b: any) => b.header.prevHash))
    const tied = stayed.spec.blocks.find(
      (b: any) => !parents.has(b.id) && b.id !== stayed.spec.currentTip && b.id !== longestTip(stayed.spec),
    ).id
    expect(gradeScenario(f, stayed.seed, { ...stayed.answer, tip: tied }).errorCode).toBe('PW_TIE_REORGS')
  })

  it('private fork race', () => {
    const f = 'private-fork-race'
    const { seed, spec, answer } = scenario(f, 'fork-choice', (a) => a.publishAfter !== null)
    const lead = (n: number) => spec.events.slice(0, n + 1).reduce((s: number, e: any) => s + (e.miner === 'attacker' ? 1 : -1), 0)
    expect(lead(answer.publishAfter)).toBe(1)
    const tie = spec.events.findIndex((_: any, i: number) => lead(i) === 0)
    expect(gradeScenario(f, seed, { ...answer, publishAfter: tie }).errorCode).toBe('PW_TIE_REORGS')
    expect(scenario(f, 'fork-choice', (a) => a.publishAfter === null).answer.reversed).toEqual([])
  })

  it('block assembly', () => {
    const f = 'minimal-block-assembly'
    const { seed, spec, answer } = scenario(f, 'block-builder')
    const stale = findings(gradeScenario(f, seed, { ...answer, txids: [...answer.txids].reverse() }))
    expect(stale).toMatchObject({ 'valid-transactions': 'met', 'commits-body': 'missing' })
    const spends = (id: string) => spec.mempool.find((t: any) => t.txid === id).inputs[0].txid
    const rival = spec.mempool.find((t: any) => !answer.txids.includes(t.txid) && answer.txids.some((id: string) => spends(id) === spends(t.txid)))
    const both = gradeScenario(f, seed, { ...answer, txids: [...answer.txids, rival.txid] })
    expect(both.errorCode).toBe('BC_DOUBLE_SPEND_FITS_IN_BLOCK')
    expect(findings(gradeScenario(f, seed, { ...answer, txids: answer.txids.slice(0, 1) }))['valid-transactions']).toBe('missing')
    expect(findings(gradeScenario(f, seed, { ...answer, header: { ...answer.header, bits: 0 } }))['meets-target']).toBe('missing')
  })

  it('block audit', () => {
    const f = 'block-audit'
    const has = (v: string) => (a: any) => a.verdicts.some((x: any) => x.verdict === v)
    const accepting = (answer: any, verdict: string) => ({
      ...answer,
      verdicts: answer.verdicts.map((v: any) => (v.verdict === verdict ? { ...v, verdict: 'valid' } : v)),
    })
    const a = scenario(f, 'block-builder', has('invalid-transaction'))
    expect(gradeScenario(f, a.seed, accepting(a.answer, 'invalid-transaction')).errorCode).toBe('BC_POW_PROVES_TX_VALIDITY')
    const b = scenario(f, 'block-builder', has('insufficient-work'))
    expect(gradeScenario(f, b.seed, accepting(b.answer, 'insufficient-work')).errorCode).toBe('BC_MINER_PICKS_TARGET')
  })
})
