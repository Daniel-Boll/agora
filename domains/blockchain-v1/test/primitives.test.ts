import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  blockWork,
  buildHashChain,
  changedBits,
  chooseTip,
  cumulativeWork,
  headerHash,
  invalidHeights,
  keyPair,
  leadingZeroBits,
  leafHash,
  Ledger,
  meetsTarget,
  merkleLevels,
  merkleProof,
  merkleRoot,
  mine,
  nodeHash,
  processTransactions,
  reorg,
  replayHashChain,
  sha256,
  signaturesVerify,
  signTransaction,
  tamper,
  toTreeBlock,
  transactionsRoot,
  validateBlock,
  verifyMerkleProof,
  verifySignature,
  ZERO_HASH,
} from '../src/index.ts'

describe('SHA-256', () => {
  it('matches the published test vector', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('changes about half of the output bits after a one-character edit', () => {
    const changes = Array.from({ length: 200 }, (_, i) => changedBits(sha256(`message ${i}`), sha256(`message ${i}.`)))
    const mean = changes.reduce((a, b) => a + b) / changes.length
    expect(mean).toBeGreaterThan(124)
    expect(mean).toBeLessThan(132)
    expect(Math.min(...changes)).toBeGreaterThan(85)
    expect(changedBits(sha256('x'), sha256('x'))).toBe(0)
  })

  it('counts leading zero bits', () => {
    expect(leadingZeroBits('ff')).toBe(0)
    expect(leadingZeroBits('01ff')).toBe(7)
    expect(leadingZeroBits('0000')).toBe(16)
  })
})

describe('hash chain', () => {
  const chain = buildHashChain(['a', 'b', 'c', 'd'])

  it('starts consistent and notices an edit only at the edited block', () => {
    expect(invalidHeights(chain)).toEqual([])
    expect(invalidHeights(tamper(chain, { height: 1, newData: 'B', rehashThrough: null }))).toEqual([1])
  })

  it('moves the break forward as the attacker rehashes, until the tip itself changes', () => {
    expect(invalidHeights(tamper(chain, { height: 1, newData: 'B', rehashThrough: 1 }))).toEqual([2])
    const rewritten = tamper(chain, { height: 1, newData: 'B', rehashThrough: 3 })
    expect(invalidHeights(rewritten)).toEqual([])
    expect(rewritten.at(-1)!.hash).not.toBe(chain.at(-1)!.hash)
  })

  it('replays learner actions to the same result as the attack', () => {
    const through = [1, 2, 3].flatMap((height) => [
      { op: 'relink' as const, data: { height } },
      { op: 'rehash' as const, data: { height } },
    ])
    const edit = { op: 'edit-data' as const, data: { height: 1, data: 'B' } }
    expect(replayHashChain(chain, [edit, ...through])).toEqual(tamper(chain, { height: 1, newData: 'B', rehashThrough: 3 }))
    expect(replayHashChain(chain, [edit, { op: 'reset', data: {} }])).toEqual(chain)
    expect(replayHashChain(chain, [{ op: 'rehash', data: { height: 99 } }])).toEqual(chain)
  })
})

describe('Merkle proofs', () => {
  it('agree with a tree computed by hand', () => {
    const h = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest()
    const [a, b, c] = ['a', 'b', 'c'].map((x) => h(Buffer.from([0]), Buffer.from(x))) as [Buffer, Buffer, Buffer]
    const root = h(Buffer.from([1]), h(Buffer.from([1]), a, b), c)
    expect(merkleRoot(['a', 'b', 'c'])).toBe(root.toString('hex'))
  })

  it('verify for every leaf of every size and grow with the logarithm of the size', () => {
    for (let n = 1; n <= 17; n++) {
      const leaves = Array.from({ length: n }, (_, i) => `leaf ${i}`)
      const root = merkleRoot(leaves)
      for (const [i, leaf] of leaves.entries()) {
        const path = merkleProof(leaves, i)
        expect(verifyMerkleProof(leaf, path, root)).toBe(true)
        expect(path.length).toBeLessThanOrEqual(Math.ceil(Math.log2(n)))
      }
    }
  })

  it('reject another leaf, a swapped side, a changed sibling and a short path', () => {
    const leaves = ['a', 'b', 'c', 'd', 'e']
    const root = merkleRoot(leaves)
    const path = merkleProof(leaves, 2)
    expect(verifyMerkleProof('x', path, root)).toBe(false)
    expect(verifyMerkleProof('c', path.map((s) => ({ ...s, side: 'left' as const })), root)).toBe(false)
    expect(verifyMerkleProof('c', [{ ...path[0]!, hash: sha256('x') }, ...path.slice(1)], root)).toBe(false)
    expect(verifyMerkleProof('c', path.slice(1), root)).toBe(false)
  })

  it('do not let an inner node pass as a leaf, nor a repeated last leaf keep the root', () => {
    const [left, right] = merkleLevels(['a', 'b', 'c', 'd'])[1]! as [string, string]
    expect(leafHash(left + right)).not.toBe(nodeHash(left, right))
    expect(merkleRoot(['a', 'b', 'c'])).not.toBe(merkleRoot(['a', 'b', 'c', 'c']))
    expect(() => merkleRoot([])).toThrow()
    expect(() => merkleProof(['a'], 1)).toThrow()
  })
})

const alice = keyPair(sha256('alice'))
const bob = keyPair(sha256('bob'))
const coin = { txid: sha256('coin'), vout: 0, amount: 50, owner: alice.publicKey }
const pay = (amount: number, change = 50 - amount) =>
  signTransaction([{ utxo: coin, key: alice }], [
    { amount, owner: bob.publicKey },
    { amount: change, owner: alice.publicKey },
  ])

describe('unspent outputs', () => {
  it('matches the RFC 8032 Ed25519 vector', () => {
    const k = keyPair('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60')
    expect(k.publicKey).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
    expect(verifySignature(k.publicKey, '', k.sign(''))).toBe(true)
    expect(verifySignature(k.publicKey, 'x', k.sign(''))).toBe(false)
    expect(verifySignature('zz', '', k.sign(''))).toBe(false)
  })

  it('rejects the second of two correctly signed spends, whichever comes first', () => {
    const [a, b] = [pay(10), pay(20)]
    expect(signaturesVerify(a) && signaturesVerify(b)).toBe(true)
    for (const order of [[a, b], [b, a]])
      expect(processTransactions([coin], order).map((v) => v.verdict)).toEqual(['accept', 'missing-or-spent-input'])
  })

  it('replaces the spent output with the new ones and keeps the total', () => {
    const ledger = new Ledger([coin])
    const tx = pay(10)
    expect(ledger.apply(tx)).toBe('accept')
    expect(ledger.utxos.map((u) => u.amount).sort()).toEqual([10, 40])
    expect(ledger.utxos.every((u) => u.txid === tx.txid)).toBe(true)
  })

  it('names the reason for every invalid spend and leaves the ledger unchanged', () => {
    const theft = signTransaction([{ utxo: coin, key: bob }], [{ amount: 50, owner: bob.publicKey }])
    const altered = { ...pay(10), outputs: [{ amount: 50, owner: bob.publicKey }] }
    const twice = signTransaction([{ utxo: coin, key: alice }, { utxo: coin, key: alice }], [{ amount: 100, owner: bob.publicKey }])
    const ledger = new Ledger([coin])
    expect(ledger.apply(theft)).toBe('wrong-owner')
    expect(ledger.apply(altered)).toBe('bad-signature')
    expect(ledger.apply(pay(10, 41))).toBe('overspend')
    expect(ledger.apply(twice)).toBe('missing-or-spent-input')
    expect(ledger.utxos).toEqual([coin])
  })
})

const header = (parent: { id: string; header: { height: number } } | null, bits: number, tag: string) =>
  mine({
    height: parent ? parent.header.height + 1 : 0,
    prevHash: parent?.id ?? ZERO_HASH,
    merkleRoot: sha256(tag),
    timestamp: 0,
    bits,
  })
const block = (parent: Parameters<typeof header>[0], bits: number, tag: string) => toTreeBlock(tag, header(parent, bits, tag))

describe('fork choice', () => {
  const g = block(null, 2, 'g')
  const long = [block(g, 2, 'l1')]
  for (let i = 2; i <= 3; i++) long.push(block(long.at(-1)!, 2, `l${i}`))
  const heavy = block(g, 4, 'h1')
  const all = [g, ...long, heavy]

  it('follows accumulated work over block count', () => {
    expect(cumulativeWork(all, long[2]!.id)).toBe(16n)
    expect(cumulativeWork(all, heavy.id)).toBe(20n)
    expect(chooseTip(all, long[2]!.id)).toBe(heavy.id)
    expect(reorg(all, long[2]!.id, heavy.id)).toEqual({
      disconnected: long.map((b) => b.id).reverse(),
      connected: [heavy.id],
    })
  })

  it('keeps the first tip seen on an exact tie', () => {
    const fourth = block(long[2]!, 2, 'l4')
    const tied = [...all, fourth]
    expect(cumulativeWork(tied, fourth.id)).toBe(cumulativeWork(tied, heavy.id))
    expect(chooseTip(tied, fourth.id)).toBe(fourth.id)
    expect(chooseTip(tied, heavy.id)).toBe(heavy.id)
    expect(reorg(tied, heavy.id, heavy.id)).toEqual({ disconnected: [], connected: [] })
  })

  it('doubles work with every target bit', () => {
    expect(blockWork({ bits: 11 })).toBe(2n * blockWork({ bits: 10 }))
  })
})

describe('minimal chain validation', () => {
  const parent = block(null, 2, 'p')
  const body = [pay(10)]
  const context = { parent, utxos: [coin], requiredBits: 8 }
  const draft = { height: 1, prevHash: parent.id, merkleRoot: transactionsRoot(body), timestamp: 1, bits: 8 }
  const validate = (change: Partial<typeof draft> = {}, transactions = body) =>
    validateBlock({ header: mine({ ...draft, ...change }), transactions }, context)

  it('accepts a correct block', () => {
    const h = mine(draft)
    expect(headerHash(h).startsWith('00')).toBe(true)
    expect(validateBlock({ header: h, transactions: body }, context)).toBe('valid')
  })

  it('names the broken rule', () => {
    expect(validate({ prevHash: sha256('x') })).toBe('bad-prev-link')
    expect(validate({ height: 2 })).toBe('bad-prev-link')
    expect(validate({ merkleRoot: sha256('x') })).toBe('bad-merkle-root')
    expect(validate({ bits: 1 })).toBe('insufficient-work')
    expect(validate({}, [])).toBe('bad-merkle-root')
    const h = mine(draft)
    let nonce = h.nonce
    while (meetsTarget({ ...h, nonce })) nonce++
    expect(validateBlock({ header: { ...h, nonce }, transactions: body }, context)).toBe('insufficient-work')
  })

  it('rejects a double spend however much work the block has', () => {
    const conflicting = [pay(10), pay(20)]
    const h = mine({ ...draft, merkleRoot: transactionsRoot(conflicting), bits: 14 })
    expect(validateBlock({ header: h, transactions: conflicting }, { ...context, requiredBits: 14 })).toBe('invalid-transaction')
  })
})
