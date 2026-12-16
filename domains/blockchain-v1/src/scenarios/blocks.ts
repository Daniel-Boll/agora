import type { BlockBuilderAnswer, BlockHeader, BlockVerdict, Transaction } from '@agora/contracts'
import { chooseTip, headerHash, meetsTarget, mine, transactionsRoot, validateBlock } from '../chain.ts'
import { leadingZeroBits, seededRandom } from '../crypto.ts'
import { Ledger, processTransactions } from '../ledger.ts'
import { extend } from './forks.ts'
import { lines, met, short, type ScenarioFamily } from './scenario.ts'
import { verified, wallets, withForeignSignature } from './wallet.ts'

type Build = Extract<BlockBuilderAnswer, { mode: 'build' }>
type Audit = Extract<BlockBuilderAnswer, { mode: 'audit' }>

export const blockAssembly: ScenarioFamily<Build> = {
  accepts: (a): a is Build => a.kind === 'block-builder' && a.mode === 'build',
  build(seed) {
    const r = seededRandom(seed)
    const w = wallets(r)
    const root = extend(r, null, 'G', 4)
    const [p, q] = r.shuffle(['A', 'B'])
    const light1 = extend(r, root, `${p}1`, 4)
    const light2 = extend(r, light1, `${p}2`, 4)
    const heavy = extend(r, root, `${q}1`, 6)
    const tips = r.shuffle([light2, heavy])
    const best = [light2, heavy].find((t) => t.id === chooseTip([root, light1, light2, heavy], light2.id))!

    const [a, b, c] = [w.coin('Alice', r.int(20, 50)), w.coin('Bob', r.int(20, 50)), w.coin('Carol', r.int(20, 50))]
    const first = w.pay(a, 'Alice', 'Bob', r.int(5, 10))
    const second = w.pay(a, 'Alice', 'Dan', r.int(11, 18))
    const independent = w.pay(b, 'Bob', 'Carol', r.int(5, 15))
    const broken = r.pick([
      w.pay(c, 'Carol', 'Alice', c.amount + r.int(1, 9)),
      withForeignSignature(w.pay(c, 'Carol', 'Alice', 5), independent),
    ])
    const utxos = [a, b, c]
    const mempool = r.shuffle([first, second, independent, broken])
    const bits = r.int(6, 9)
    const timestamp = Math.max(best.header.timestamp, light2.header.timestamp) + r.int(60, 600)
    const byId = new Map(mempool.map((t) => [t.txid, t]))

    const body = [first, independent]
    const header = mine({
      height: best.header.height + 1,
      prevHash: best.id,
      merkleRoot: transactionsRoot(body),
      timestamp,
      bits,
    })
    return {
      title: 'Build the next block',
      alt: lines(
        'Known blocks:',
        [root, light1, light2, heavy].map(
          (x) => `Block ${x.label}: id ${short(x.id)}, height ${x.header.height}, parent ${short(x.header.prevHash)}, ${x.header.bits} zero bits`,
        ),
        'Unspent outputs:',
        utxos.map(w.describeCoin),
        'Waiting transactions:',
        mempool.map(w.describe),
        `Build a valid block on the tip with the most work. Include every transaction that can be valid together. Use timestamp ${timestamp} and ${bits} zero bits. There is no coinbase transaction or fee.`,
      ),
      spec: {
        kind: 'block-builder',
        mode: 'build',
        tips,
        ancestors: [root, light1],
        utxos,
        mempool,
        bits,
        timestamp,
        parties: w.parties,
        verifiedSignatures: verified(mempool),
      },
      reference: { kind: 'block-builder', mode: 'build', header, txids: body.map((t) => t.txid) },
      grade(answer) {
        const { header: h, txids } = answer
        const txs = txids.map((id) => byId.get(id)).filter((t): t is Transaction => t !== undefined)
        const known = txs.length === txids.length && txs.length > 0
        const ledger = new Ledger(utxos)
        const valid = known && txs.every((t) => ledger.apply(t) === 'accept')
        const complete = valid && mempool.every((t) => txids.includes(t.txid) || ledger.check(t) !== 'accept')
        const committed = known && h.merkleRoot === transactionsRoot(txs)
        return {
          findings: {
            'extends-best-tip': met(h.prevHash === best.id && h.height === best.header.height + 1),
            'valid-transactions': met(complete),
            'commits-body': met(committed),
            'meets-target': met(h.bits === bits && h.timestamp === timestamp && meetsTarget(h)),
          },
          errorCode: known && processTransactions(utxos, txs).some((v) => v.verdict === 'missing-or-spent-input')
            ? 'BC_DOUBLE_SPEND_FITS_IN_BLOCK'
            : null,
        }
      },
    }
  },
}

const DEFECTS: readonly BlockVerdict[] = [
  'valid',
  'bad-prev-link',
  'bad-merkle-root',
  'invalid-transaction',
  'insufficient-work',
]

export const blockAudit: ScenarioFamily<Audit> = {
  accepts: (a): a is Audit => a.kind === 'block-builder' && a.mode === 'audit',
  build(seed) {
    const r = seededRandom(seed)
    const w = wallets(r)
    const grandparent = extend(r, null, 'G', 4)
    const parent = extend(r, grandparent, 'P', 4)
    const requiredBits = r.int(6, 9)
    const utxos = [w.coin('Alice', r.int(20, 50)), w.coin('Bob', r.int(20, 50))]
    const [x, y] = utxos as [(typeof utxos)[0], (typeof utxos)[0]]

    // A valid block and an invalid one with perfect proof of work always appear, so guessing by work fails.
    const kinds = r.shuffle([
      'valid',
      'invalid-transaction',
      ...Array.from({ length: 3 }, () => r.pick(DEFECTS)),
    ] as BlockVerdict[])
    const candidates = kinds.map((kind, i) => {
      const pay = w.pay(x, 'Alice', 'Carol', r.int(5, 9))
      const good = [pay, w.pay(y, 'Bob', 'Dan', r.int(5, 15))]
      const transactions = kind === 'invalid-transaction' ? [pay, w.pay(x, 'Alice', 'Bob', r.int(10, 19))] : good
      const draft: Omit<BlockHeader, 'nonce'> = {
        height: parent.header.height + 1,
        prevHash: kind === 'bad-prev-link' ? grandparent.id : parent.id,
        merkleRoot: kind === 'bad-merkle-root' ? transactionsRoot([...good].reverse()) : transactionsRoot(transactions),
        timestamp: parent.header.timestamp + r.int(60, 600),
        bits: requiredBits,
      }
      let header = mine(draft)
      if (kind === 'insufficient-work') {
        // The header names an easier target and meets that one.
        const easy = { ...draft, bits: requiredBits - 3 }
        do header = mine({ ...easy, timestamp: ++easy.timestamp })
        while (leadingZeroBits(headerHash(header)) >= requiredBits)
      }
      return { label: String.fromCharCode(65 + i), header, hash: headerHash(header), transactions }
    })
    const expected = new Map(candidates.map((c) => [c.label, validateBlock(c, { parent, utxos, requiredBits })]))
    const of = (...verdicts: BlockVerdict[]) => candidates.filter((c) => verdicts.includes(expected.get(c.label)!))
    return {
      title: 'Audit five candidate blocks',
      alt: lines(
        `The parent is ${short(parent.id)} at height ${parent.header.height}. The network requires ${requiredBits} leading zero bits.`,
        'Unspent outputs:',
        utxos.map(w.describeCoin),
        candidates.flatMap((c) => [
          `Candidate ${c.label}: parent ${short(c.header.prevHash)}, header names ${c.header.bits} zero bits, its hash has ${leadingZeroBits(c.hash)}, header root ${short(c.header.merkleRoot)}, root of its transactions ${short(transactionsRoot(c.transactions))}`,
          ...c.transactions.map((t) => {
            const out = t.outputs.map((o) => o.amount).join(' and ')
            return `  spends ${short(t.inputs[0]!.txid)}:0, creates ${out}, signature verifies`
          }),
        ]),
      ),
      spec: {
        kind: 'block-builder',
        mode: 'audit',
        parent,
        utxos,
        requiredBits,
        candidates,
        parties: w.parties,
        verifiedSignatures: verified(candidates.flatMap((c) => c.transactions)),
      },
      reference: {
        kind: 'block-builder',
        mode: 'audit',
        verdicts: candidates.map((c) => ({ label: c.label, verdict: expected.get(c.label)! })),
      },
      grade(a) {
        const given = new Map(a.verdicts.map((v) => [v.label, v.verdict]))
        const complete = a.verdicts.length === candidates.length
        const right = (cs: typeof candidates) => met(complete && cs.every((c) => given.get(c.label) === expected.get(c.label)))
        const accepted = (cs: typeof candidates) => cs.some((c) => given.get(c.label) === 'valid')
        return {
          findings: {
            'checks-header': right(of('bad-prev-link', 'bad-merkle-root', 'insufficient-work')),
            'checks-transactions': right(of('valid', 'invalid-transaction')),
          },
          errorCode: accepted(of('invalid-transaction'))
            ? 'BC_POW_PROVES_TX_VALIDITY'
            : accepted(of('insufficient-work'))
              ? 'BC_MINER_PICKS_TARGET'
              : null,
        }
      },
    }
  },
}
