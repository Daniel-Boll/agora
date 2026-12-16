import type { Transaction, TxOutput, TxVerdict, Utxo } from '@agora/contracts'
import { sha256, verifySignature, type KeyPair } from './crypto.ts'

/** Covers which outputs are spent, by which key, and every output created. Changing any of them changes the id. */
export const transactionId = (tx: {
  inputs: readonly { txid: string; vout: number; publicKey: string }[]
  outputs: readonly TxOutput[]
}): string =>
  sha256(
    JSON.stringify([
      tx.inputs.map((i) => [i.txid, i.vout, i.publicKey]),
      tx.outputs.map((o) => [o.amount, o.owner]),
    ]),
  )

export function signTransaction(
  spends: readonly { utxo: Pick<Utxo, 'txid' | 'vout'>; key: KeyPair }[],
  outputs: readonly TxOutput[],
): Transaction {
  const inputs = spends.map(({ utxo, key }) => ({ txid: utxo.txid, vout: utxo.vout, publicKey: key.publicKey }))
  const txid = transactionId({ inputs, outputs })
  return {
    txid,
    inputs: inputs.map((input, i) => ({ ...input, signature: spends[i]!.key.sign(txid) })),
    outputs: [...outputs],
  }
}

/** Every signature verifies under the key named in its input. Says nothing about who owns the output. */
export const signaturesVerify = (tx: Transaction): boolean =>
  transactionId(tx) === tx.txid && tx.inputs.every((i) => verifySignature(i.publicKey, tx.txid, i.signature))

const outpoint = (o: { txid: string; vout: number }) => `${o.txid}:${o.vout}`

/** The unspent outputs at one point in an agreed order of transactions. */
export class Ledger {
  readonly #unspent: Map<string, Utxo>

  constructor(utxos: Iterable<Utxo>) {
    this.#unspent = new Map([...utxos].map((u) => [outpoint(u), u]))
  }

  get utxos(): Utxo[] {
    return [...this.#unspent.values()]
  }

  check(tx: Transaction): TxVerdict {
    const points = tx.inputs.map(outpoint)
    const spent = points.map((p) => this.#unspent.get(p))
    if (new Set(points).size !== points.length || spent.includes(undefined)) return 'missing-or-spent-input'
    const inputs = spent as Utxo[]
    if (inputs.some((u, i) => u.owner !== tx.inputs[i]!.publicKey)) return 'wrong-owner'
    if (!signaturesVerify(tx)) return 'bad-signature'
    const sum = (xs: readonly TxOutput[]) => xs.reduce((n, x) => n + x.amount, 0)
    return sum(tx.outputs) > sum(inputs) ? 'overspend' : 'accept'
  }

  /** Applies the transaction when it is valid. A rejected one changes nothing. */
  apply(tx: Transaction): TxVerdict {
    const verdict = this.check(tx)
    if (verdict !== 'accept') return verdict
    for (const i of tx.inputs) this.#unspent.delete(outpoint(i))
    for (const [vout, o] of tx.outputs.entries()) this.#unspent.set(outpoint({ txid: tx.txid, vout }), { ...o, txid: tx.txid, vout })
    return verdict
  }
}

export function processTransactions(
  utxos: readonly Utxo[],
  transactions: readonly Transaction[],
): { txid: string; verdict: TxVerdict }[] {
  const ledger = new Ledger(utxos)
  return transactions.map((tx) => ({ txid: tx.txid, verdict: ledger.apply(tx) }))
}
