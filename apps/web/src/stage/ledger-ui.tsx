import type { ReactNode } from 'react'
import { ArrowRight, ShieldCheck, ShieldX } from 'lucide-react'
import type { Transaction, Utxo } from '@agora/contracts'
import { short } from '../lib/chain.ts'

export type Parties = Record<string, string>

export function partyNamer(parties: Parties) {
  const byKey = new Map(Object.entries(parties).map(([name, key]) => [key, name]))
  return (key: string) => byKey.get(key) ?? `key ${short(key, 6)}`
}

/** An instrument reading: nobody checks Ed25519 by eye, so the host shows the verifier's result. */
export function SignatureBadge({ ok }: { ok: boolean }) {
  return (
    <span className={`sig-badge ${ok ? 'ok' : 'bad'}`} title="Ed25519 verification, read from the instrument">
      {ok ? <ShieldCheck size={12} aria-hidden="true" /> : <ShieldX size={12} aria-hidden="true" />}
      <span className="mono">Ed25519 {ok ? 'verifies' : 'fails'}</span>
    </span>
  )
}

export function UtxoTable({ utxos, name }: { utxos: Utxo[]; name: (k: string) => string }) {
  return (
    <table className="utxo-table">
      <caption className="kicker">Unspent outputs</caption>
      <thead>
        <tr>
          <th scope="col">Outpoint</th>
          <th scope="col">Owner</th>
          <th scope="col" className="num">
            Amount
          </th>
        </tr>
      </thead>
      <tbody>
        {utxos.map((u) => (
          <tr key={`${u.txid}:${u.vout}`}>
            <td className="mono">
              {short(u.txid, 8)}:{u.vout}
            </td>
            <td>{name(u.owner)}</td>
            <td className="mono num">{u.amount}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function TxCard({
  tx,
  index,
  name,
  verified,
  children,
}: {
  tx: Transaction
  index?: number
  name: (k: string) => string
  verified: boolean
  children?: ReactNode
}) {
  const total = tx.outputs.reduce((s, o) => s + o.amount, 0)
  return (
    <article className="tx-card">
      <header>
        <span className="mono tx-id">
          {index !== undefined && <span className="subtle">{index + 1}. </span>}tx {short(tx.txid, 8)}
        </span>
        <SignatureBadge ok={verified} />
      </header>
      <div className="tx-flow">
        <ul className="tx-ins">
          {tx.inputs.map((i, k) => (
            <li key={k}>
              <span className="mono">
                {short(i.txid, 6)}:{i.vout}
              </span>
              <span className="signer">signed by {name(i.publicKey)}</span>
            </li>
          ))}
        </ul>
        <ArrowRight size={15} aria-hidden="true" className="tx-arrow" />
        <ul className="tx-outs">
          {tx.outputs.map((o, k) => (
            <li key={k}>
              <span className="mono">{o.amount}</span> → {name(o.owner)}
            </li>
          ))}
          <li className="subtle mono">Σ {total}</li>
        </ul>
      </div>
      {children}
    </article>
  )
}
