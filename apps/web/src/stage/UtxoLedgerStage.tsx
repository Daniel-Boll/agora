import { useEffect, useMemo, useState } from 'react'
import type { TxVerdict } from '@agora/contracts'
import { short } from '../lib/chain.ts'
import { TxCard, UtxoTable, partyNamer } from './ledger-ui.tsx'
import type { SpecOf, StageProps } from './types.ts'

const VERDICTS: Array<{ id: TxVerdict; label: string }> = [
  { id: 'accept', label: 'Accept' },
  { id: 'bad-signature', label: 'Bad signature' },
  { id: 'wrong-owner', label: 'Wrong owner' },
  { id: 'missing-or-spent-input', label: 'Missing / spent input' },
  { id: 'overspend', label: 'Overspend' },
]

type VerdictSpec = Extract<SpecOf<'utxo-ledger'>, { mode: 'verdicts' }>
type OrderingSpec = Extract<SpecOf<'utxo-ledger'>, { mode: 'ordering' }>
type Rest = Omit<StageProps<'utxo-ledger'>, 'spec'>

export function UtxoLedgerStage(props: StageProps<'utxo-ledger'>) {
  return props.spec.mode === 'verdicts' ? <Verdicts {...props} spec={props.spec} /> : <Ordering {...props} spec={props.spec} />
}

function Verdicts({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: VerdictSpec }) {
  const name = useMemo(() => partyNamer(spec.parties), [spec.parties])
  const verified = useMemo(() => new Set(spec.verifiedSignatures), [spec.verifiedSignatures])
  const [verdicts, setVerdicts] = useState<Record<string, TxVerdict>>({})

  useEffect(() => {
    const done = spec.transactions.filter((t) => verdicts[t.txid]).length
    onSummary(`${done} of ${spec.transactions.length} transactions classified · processed strictly in order`)
    onAnswer(
      done === spec.transactions.length
        ? {
            kind: 'utxo-ledger',
            mode: 'verdicts',
            verdicts: spec.transactions.map((t) => ({ txid: t.txid, verdict: verdicts[t.txid]! })),
          }
        : null,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verdicts])

  const set = (txid: string, verdict: TxVerdict) => {
    setVerdicts((v) => ({ ...v, [txid]: verdict }))
    emit({ op: 'set-verdict', data: { txid, verdict } })
  }

  return (
    <div className="ledger">
      <div className="stage-visual ledger-grid">
        <UtxoTable utxos={spec.utxos} name={name} />
        <div className="tx-list">
          {spec.transactions.map((tx, i) => (
            <TxCard key={tx.txid} tx={tx} index={i} name={name} verified={verified.has(tx.txid)}>
              <div className="verdicts" role="radiogroup" aria-label={`Verdict for transaction ${i + 1}`}>
                {VERDICTS.map((v) => (
                  <button
                    type="button"
                    key={v.id}
                    role="radio"
                    aria-checked={verdicts[tx.txid] === v.id}
                    className={`chip ${verdicts[tx.txid] === v.id ? (v.id === 'accept' ? 'on sage' : 'on') : ''}`}
                    disabled={disabled}
                    onClick={() => set(tx.txid, v.id)}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </TxCard>
          ))}
        </div>
      </div>
    </div>
  )
}

const DECIDERS = [
  { id: 'signature', label: 'Which signature is valid' },
  { id: 'agreed-order', label: 'The order everyone agrees on' },
  { id: 'amount', label: 'The larger amount' },
] as const

function Ordering({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: OrderingSpec }) {
  const name = useMemo(() => partyNamer(spec.parties), [spec.parties])
  const verified = useMemo(() => new Set(spec.verifiedSignatures), [spec.verifiedSignatures])
  const byId = useMemo(() => new Map(spec.transactions.map((t) => [t.txid, t])), [spec.transactions])
  const [winners, setWinners] = useState<Array<string | null>>(() => spec.orderings.map(() => null))
  const [decidedBy, setDecidedBy] = useState<(typeof DECIDERS)[number]['id'] | null>(null)

  useEffect(() => {
    const done = winners.filter(Boolean).length
    onSummary(`${done} of ${spec.orderings.length} orderings resolved${decidedBy ? ' · rule chosen' : ''}`)
    onAnswer(
      done === spec.orderings.length && decidedBy
        ? { kind: 'utxo-ledger', mode: 'ordering', winners: winners as string[], decidedBy }
        : null,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winners, decidedBy])

  const pick = (ordering: number, txid: string) => {
    setWinners((w) => w.map((x, i) => (i === ordering ? txid : x)))
    emit({ op: 'set-winner', data: { ordering, txid } })
  }

  return (
    <div className="ledger">
      <div className="stage-visual ledger-grid">
        <UtxoTable utxos={spec.utxos} name={name} />
        <div className="tx-list">
          {spec.transactions.map((tx) => (
            <TxCard key={tx.txid} tx={tx} name={name} verified={verified.has(tx.txid)} />
          ))}
        </div>
      </div>
      <div className="orderings">
        {spec.orderings.map((order, oi) => (
          <fieldset key={oi} className="ordering" disabled={disabled}>
            <legend className="kicker">Ordering {String.fromCharCode(65 + oi)}</legend>
            <ol>
              {order.map((txid, k) => (
                <li key={`${txid}-${k}`}>
                  <label className={`order-row ${winners[oi] === txid ? 'on' : ''}`}>
                    <input type="radio" name={`ordering-${oi}`} checked={winners[oi] === txid} onChange={() => pick(oi, txid)} />
                    <span className="mono">{short(txid, 8)}</span>
                    <span className="subtle">
                      {byId.get(txid)?.outputs.map((o) => `${o.amount} → ${name(o.owner)}`).join(', ')}
                    </span>
                  </label>
                </li>
              ))}
            </ol>
            <p className="hint">Mark the conflicting spend that takes effect.</p>
          </fieldset>
        ))}
      </div>
      <fieldset className="picker" disabled={disabled}>
        <legend>Between two correctly signed spends of one output, what decides the winner?</legend>
        <div className="chips">
          {DECIDERS.map((d) => (
            <label key={d.id} className={`chip check ${decidedBy === d.id ? 'on' : ''}`}>
              <input type="radio" name="decided-by" checked={decidedBy === d.id} onChange={() => setDecidedBy(d.id)} />
              <span>{d.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  )
}
