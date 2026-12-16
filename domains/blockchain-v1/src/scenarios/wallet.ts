import type { Transaction, Utxo } from '@agora/contracts'
import { keyPair, type KeyPair, type Random } from '../crypto.ts'
import { signaturesVerify, signTransaction } from '../ledger.ts'
import { short } from './scenario.ts'

const NAMES = ['Alice', 'Bob', 'Carol', 'Dan'] as const
export type Party = (typeof NAMES)[number]

/** Four simulated wallets and the bookkeeping shared by every ledger scenario. */
export function wallets(r: Random) {
  const keys = Object.fromEntries(NAMES.map((n) => [n, keyPair(r.hex())])) as Record<Party, KeyPair>
  const parties = Object.fromEntries(NAMES.map((n) => [n, keys[n].publicKey]))
  const owner = (publicKey: string) => NAMES.find((n) => parties[n] === publicKey) ?? short(publicKey)

  const coin = (name: Party, amount: number): Utxo => ({
    txid: r.hex(),
    vout: 0,
    amount,
    owner: keys[name].publicKey,
  })

  /** Pays `amount` and returns the rest to the spender, when there is any. */
  const pay = (coin: Utxo, signer: Party, to: Party, amount: number): Transaction =>
    signTransaction(
      [{ utxo: coin, key: keys[signer] }],
      [
        { amount, owner: keys[to].publicKey },
        ...(coin.amount > amount ? [{ amount: coin.amount - amount, owner: coin.owner }] : []),
      ],
    )

  const output = (tx: Transaction, vout: number): Utxo => ({ ...tx.outputs[vout]!, txid: tx.txid, vout })

  const describeCoin = (u: Utxo) => `Output ${short(u.txid)}:${u.vout}: ${u.amount}, owned by ${owner(u.owner)}`
  const describe = (tx: Transaction) =>
    `Transaction ${short(tx.txid)}: spends ${tx.inputs
      .map((i) => `${short(i.txid)}:${i.vout} with ${owner(i.publicKey)}'s key`)
      .join(', ')}; creates ${tx.outputs.map((o) => `${o.amount} for ${owner(o.owner)}`).join(', ')}; signature ${
      signaturesVerify(tx) ? 'verifies' : 'does not verify'
    }`

  return { parties, coin, pay, output, describeCoin, describe }
}

/** A signature copied from another transaction, so it looks right and covers the wrong content. */
export const withForeignSignature = (tx: Transaction, from: Transaction): Transaction => ({
  ...tx,
  inputs: tx.inputs.map((i) => ({ ...i, signature: from.inputs[0]!.signature })),
})

export const verified = (txs: readonly Transaction[]): string[] => txs.filter(signaturesVerify).map((t) => t.txid)
