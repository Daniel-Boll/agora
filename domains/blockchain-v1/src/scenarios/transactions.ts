import type { TxVerdict, UtxoLedgerAnswer } from '@agora/contracts'
import { seededRandom } from '../crypto.ts'
import { processTransactions } from '../ledger.ts'
import { lines, met, sameList, short, type ScenarioFamily } from './scenario.ts'
import { verified, wallets, withForeignSignature } from './wallet.ts'

type Verdicts = Extract<UtxoLedgerAnswer, { mode: 'verdicts' }>
type Ordering = Extract<UtxoLedgerAnswer, { mode: 'ordering' }>

export const utxoVerdicts: ScenarioFamily<Verdicts> = {
  accepts: (a): a is Verdicts => a.kind === 'utxo-ledger' && a.mode === 'verdicts',
  build(seed) {
    const r = seededRandom(seed)
    const w = wallets(r)
    const [spent, stolen, forged, short1] = [
      w.coin('Alice', r.int(20, 60)),
      w.coin('Bob', r.int(20, 60)),
      w.coin('Carol', r.int(20, 60)),
      w.coin('Dan', r.int(20, 60)),
    ]
    const paid = r.int(5, 15)
    const pay = w.pay(spent, 'Alice', 'Bob', paid)
    const again = w.pay(spent, 'Alice', 'Carol', paid)
    const chained = w.pay(w.output(pay, 0), 'Bob', 'Dan', r.int(1, 4))
    const theft = w.pay(stolen, 'Dan', 'Alice', r.int(5, 15))
    const forgery = withForeignSignature(w.pay(forged, 'Carol', 'Bob', r.int(5, 15)), pay)
    const overspend = w.pay(short1, 'Dan', 'Alice', short1.amount + r.int(1, 9))
    // The rejected overspend left its input unspent, so this one is fine.
    const retry = w.pay(short1, 'Dan', 'Alice', r.int(5, 15))

    // Only the order inside each dependent group matters, so the groups interleave freely.
    const groups = [[pay, again, chained], [theft], [forgery], [overspend, retry]]
    const slots = r.shuffle(groups.flatMap((g, i) => g.map(() => i)))
    const transactions = slots.map((g) => groups[g]!.shift()!)
    const utxos = r.shuffle([spent, stolen, forged, short1])
    const expected = new Map(processTransactions(utxos, transactions).map((v) => [v.txid, v.verdict]))

    const covers: Record<string, string[]> = {
      authorization: [theft.txid, forgery.txid],
      'unspent-inputs': [pay.txid, again.txid, chained.txid, retry.txid],
      conservation: [overspend.txid],
    }
    return {
      title: 'Judge each transaction in order',
      alt: lines(
        'Unspent outputs before the first transaction:',
        utxos.map(w.describeCoin),
        'Transactions, processed in this order. A rejected transaction changes nothing.',
        transactions.map((tx, i) => `${i + 1}. ${w.describe(tx)}`),
      ),
      spec: {
        kind: 'utxo-ledger',
        mode: 'verdicts',
        utxos,
        transactions,
        parties: w.parties,
        verifiedSignatures: verified(transactions),
      },
      reference: {
        kind: 'utxo-ledger',
        mode: 'verdicts',
        verdicts: transactions.map((t) => ({ txid: t.txid, verdict: expected.get(t.txid)! })),
      },
      grade(a) {
        const given = new Map<string, TxVerdict>(a.verdicts.map((v) => [v.txid, v.verdict]))
        const complete = a.verdicts.length === transactions.length
        return {
          findings: Object.fromEntries(
            Object.entries(covers).map(([id, txids]) => [
              id,
              met(complete && txids.every((t) => given.get(t) === expected.get(t))),
            ]),
          ),
          errorCode:
            given.get(again.txid) === 'accept'
              ? 'TX_SIGNATURE_PREVENTS_DOUBLE_SPEND'
              : given.get(theft.txid) === 'accept'
                ? 'TX_ANY_VALID_SIGNATURE_SPENDS'
                : null,
        }
      },
    }
  },
}

export const doubleSpendOrdering: ScenarioFamily<Ordering> = {
  accepts: (a): a is Ordering => a.kind === 'utxo-ledger' && a.mode === 'ordering',
  build(seed) {
    const r = seededRandom(seed)
    const w = wallets(r)
    const coin = w.coin('Alice', r.int(30, 60))
    const other = w.coin('Dan', r.int(30, 60))
    const amounts = r.shuffle([r.int(5, 12), r.int(15, 25)])
    const conflict = [w.pay(coin, 'Alice', 'Bob', amounts[0]!), w.pay(coin, 'Alice', 'Carol', amounts[1]!)]
    const bystander = w.pay(other, 'Dan', 'Bob', r.int(5, 25))
    const transactions = r.shuffle([...conflict, bystander])
    const [x, y] = conflict.map((t) => t.txid) as [string, string]
    const z = bystander.txid
    const orderings = r.shuffle([
      r.pick([[x, z, y], [z, x, y], [x, y, z]]),
      r.pick([[y, z, x], [z, y, x], [y, x, z]]),
      r.pick([[z, x, y], [z, y, x]]),
    ])
    const byId = new Map(transactions.map((t) => [t.txid, t]))
    const winners = orderings.map(
      (order) =>
        processTransactions([coin, other], order.map((id) => byId.get(id)!)).find(
          (v) => v.txid !== z && v.verdict === 'accept',
        )!.txid,
    )
    return {
      title: 'Two spends of one output',
      alt: lines(
        [coin, other].map(w.describeCoin),
        transactions.map(w.describe),
        'Three possible agreed orders:',
        orderings.map((o, i) => `${i + 1}. ${o.map(short).join(', then ')}`),
        'For each order, say which of the two conflicting transactions takes effect. Then say what settles it: the signature, the agreed order or the amount.',
      ),
      spec: {
        kind: 'utxo-ledger',
        mode: 'ordering',
        utxos: [coin, other],
        transactions,
        orderings,
        parties: w.parties,
        verifiedSignatures: verified(transactions),
      },
      reference: { kind: 'utxo-ledger', mode: 'ordering', winners, decidedBy: 'agreed-order' },
      grade: (a) => ({
        findings: {
          'winner-per-order': met(sameList(a.winners, winners)),
          'order-decides': met(a.decidedBy === 'agreed-order'),
        },
        errorCode: a.decidedBy === 'signature' ? 'TX_SIGNATURE_PREVENTS_DOUBLE_SPEND' : null,
      }),
    }
  },
}
