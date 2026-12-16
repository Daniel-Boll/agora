import { useEffect, useMemo, useRef, useState } from 'react'
import { Calculator, Hammer, Square } from 'lucide-react'
import type { BlockHeader, BlockVerdict } from '@agora/contracts'
import { headerHash, leadingZeroBits, merkleRoot, mineAsync, short } from '../lib/chain.ts'
import { SignatureBadge, TxCard, UtxoTable, partyNamer } from './ledger-ui.tsx'
import type { SpecOf, StageProps } from './types.ts'

type Rest = Omit<StageProps<'block-builder'>, 'spec'>
type BuildSpec = Extract<SpecOf<'block-builder'>, { mode: 'build' }>
type AuditSpec = Extract<SpecOf<'block-builder'>, { mode: 'audit' }>

const HEX64 = /^[0-9a-f]{64}$/

export function BlockBuilderStage(props: StageProps<'block-builder'>) {
  return props.spec.mode === 'build' ? <Build {...props} spec={props.spec} /> : <Audit {...props} spec={props.spec} />
}

function Build({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: BuildSpec }) {
  const name = useMemo(() => partyNamer(spec.parties), [spec.parties])
  const verified = useMemo(() => new Set(spec.verifiedSignatures), [spec.verifiedSignatures])
  const [parent, setParent] = useState<string | null>(null)
  const [txids, setTxids] = useState<string[]>([])
  const [root, setRoot] = useState('')
  const [nonce, setNonce] = useState<number | null>(null)
  const [mining, setMining] = useState<number | null>(null)
  const abort = useRef<AbortController | null>(null)

  const parentBlock = spec.tips.find((t) => t.id === parent) ?? null
  const header: BlockHeader | null =
    parentBlock && HEX64.test(root) && nonce !== null
      ? {
          height: parentBlock.header.height + 1,
          prevHash: parentBlock.id,
          merkleRoot: root,
          timestamp: spec.timestamp,
          bits: spec.bits,
          nonce,
        }
      : null
  const hash = header ? headerHash(header) : null
  const zeros = hash ? leadingZeroBits(hash) : 0

  useEffect(() => {
    onAnswer(header && txids.length ? { kind: 'block-builder', mode: 'build', header, txids } : null)
    const steps = [parent ? 'parent ✓' : 'parent ·', txids.length ? `${txids.length} tx` : 'tx ·', HEX64.test(root) ? 'root ✓' : 'root ·', nonce !== null ? `nonce ${nonce}` : 'nonce ·']
    onSummary(`${steps.join('  ')}${hash ? ` · hash has ${zeros}/${spec.bits} zero bits` : ''}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parent, txids, root, nonce])

  useEffect(() => () => abort.current?.abort(), [])

  const toggleTx = (id: string) => {
    const next = txids.includes(id) ? txids.filter((t) => t !== id) : spec.mempool.map((t) => t.txid).filter((t) => t === id || txids.includes(t))
    setTxids(next)
    emit({ op: 'set-transactions', data: { txids: next } }, 'txids')
  }
  const setRootValue = (value: string) => {
    const v = value.trim().toLowerCase()
    setRoot(v)
    if (HEX64.test(v)) emit({ op: 'set-merkle-root', data: { root: v } }, 'root')
  }
  const setNonceValue = (v: number | null) => {
    setNonce(v)
    if (v !== null) emit({ op: 'set-nonce', data: { nonce: v } }, 'nonce')
  }
  const mine = async () => {
    if (!parentBlock || !HEX64.test(root)) return
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    setMining(0)
    const found = await mineAsync(
      { height: parentBlock.header.height + 1, prevHash: parentBlock.id, merkleRoot: root, timestamp: spec.timestamp, bits: spec.bits },
      ctrl.signal,
      (n) => setMining(n),
    )
    setMining(null)
    if (found) setNonceValue(found.nonce)
  }

  return (
    <div className="builder">
      <div className="stage-visual builder-grid">
        <section className="builder-step">
          <h4 className="kicker">1 · Parent tip</h4>
          <div className="chips">
            {spec.tips.map((t) => (
              <label key={t.id} className={`chip check ${parent === t.id ? 'on' : ''}`}>
                <input
                  type="radio"
                  name="parent"
                  disabled={disabled}
                  checked={parent === t.id}
                  onChange={() => {
                    setParent(t.id)
                    emit({ op: 'select-parent', data: { blockId: t.id } })
                  }}
                />
                <span>{t.label}</span>
                <span className="mono subtle">
                  h{t.header.height} · {short(t.id, 6)}
                </span>
              </label>
            ))}
          </div>
          {spec.ancestors.length > 0 && (
            <p className="hint mono">
              ancestors: {spec.ancestors.map((a) => `${a.label}(h${a.header.height})`).join(' ← ')}
            </p>
          )}
        </section>

        <section className="builder-step">
          <h4 className="kicker">2 · Transactions from the mempool</h4>
          <UtxoTable utxos={spec.utxos} name={name} />
          <div className="tx-list">
            {spec.mempool.map((tx) => (
              <TxCard key={tx.txid} tx={tx} name={name} verified={verified.has(tx.txid)}>
                <label className={`include ${txids.includes(tx.txid) ? 'on' : ''}`}>
                  <input type="checkbox" disabled={disabled} checked={txids.includes(tx.txid)} onChange={() => toggleTx(tx.txid)} />
                  Include in block
                </label>
              </TxCard>
            ))}
          </div>
        </section>

        <section className="builder-step">
          <h4 className="kicker">3 · Merkle root</h4>
          <div className="field-row">
            <input
              className="mono hex-input"
              value={root}
              disabled={disabled}
              placeholder="64 hex characters"
              spellCheck={false}
              aria-label="Merkle root"
              onChange={(e) => setRootValue(e.target.value)}
            />
            <button type="button" className="btn ghost sm" disabled={disabled || txids.length === 0} onClick={() => setRootValue(merkleRoot(txids))}>
              <Calculator size={14} aria-hidden="true" /> Compute from selection
            </button>
          </div>
          {root && !HEX64.test(root) && <p className="hint warn">A root is 64 lowercase hex characters.</p>}
        </section>

        <section className="builder-step">
          <h4 className="kicker">4 · Proof of work · {spec.bits} leading zero bits</h4>
          <div className="field-row">
            <input
              className="mono nonce-input"
              type="number"
              min={0}
              value={nonce ?? ''}
              disabled={disabled}
              placeholder="nonce"
              aria-label="Nonce"
              onChange={(e) => setNonceValue(e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))}
            />
            {mining === null ? (
              <button type="button" className="btn ghost sm" disabled={disabled || !parentBlock || !HEX64.test(root)} onClick={mine}>
                <Hammer size={14} aria-hidden="true" /> Mine
              </button>
            ) : (
              <button type="button" className="btn ghost sm" onClick={() => abort.current?.abort()}>
                <Square size={12} aria-hidden="true" /> Stop · {mining.toLocaleString()} tried
              </button>
            )}
          </div>
          <dl className="header-readout mono">
            <div>
              <dt>height</dt>
              <dd>{parentBlock ? parentBlock.header.height + 1 : '—'}</dd>
            </div>
            <div>
              <dt>prev</dt>
              <dd>{parentBlock ? short(parentBlock.id, 12) : '—'}</dd>
            </div>
            <div>
              <dt>time</dt>
              <dd>{spec.timestamp}</dd>
            </div>
            <div>
              <dt>hash</dt>
              <dd className={hash && zeros >= spec.bits ? 'ok' : ''}>{hash ? `${short(hash, 16)} · ${zeros} zero bits` : '—'}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  )
}

const BLOCK_VERDICTS: Array<{ id: BlockVerdict; label: string }> = [
  { id: 'valid', label: 'Valid' },
  { id: 'bad-prev-link', label: 'Bad prev link' },
  { id: 'bad-merkle-root', label: 'Bad Merkle root' },
  { id: 'invalid-transaction', label: 'Invalid tx' },
  { id: 'insufficient-work', label: 'Insufficient work' },
]

function Audit({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: AuditSpec }) {
  const name = useMemo(() => partyNamer(spec.parties), [spec.parties])
  const verified = useMemo(() => new Set(spec.verifiedSignatures), [spec.verifiedSignatures])
  const [verdicts, setVerdicts] = useState<Record<string, BlockVerdict>>({})
  const [open, setOpen] = useState<string | null>(spec.candidates[0]?.label ?? null)

  useEffect(() => {
    const done = spec.candidates.filter((c) => verdicts[c.label]).length
    onSummary(`${done} of ${spec.candidates.length} candidates judged · parent ${spec.parent.label} · ${spec.requiredBits} bits required`)
    onAnswer(
      done === spec.candidates.length
        ? { kind: 'block-builder', mode: 'audit', verdicts: spec.candidates.map((c) => ({ label: c.label, verdict: verdicts[c.label]! })) }
        : null,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verdicts])

  const set = (label: string, verdict: BlockVerdict) => {
    setVerdicts((v) => ({ ...v, [label]: verdict }))
    emit({ op: 'set-verdict', data: { label, verdict } })
  }

  return (
    <div className="audit">
      <div className="stage-visual">
        <p className="stage-brief mono">
          parent {spec.parent.label} · h{spec.parent.header.height} · id {short(spec.parent.id, 12)}
        </p>
        <UtxoTable utxos={spec.utxos} name={name} />
        <div className="candidates">
          {spec.candidates.map((c) => {
            const zeros = leadingZeroBits(c.hash)
            const computedRoot = merkleRoot(c.transactions.map((t) => t.txid))
            const expanded = open === c.label
            return (
              <article key={c.label} className={`candidate ${expanded ? 'open' : ''}`}>
                <button type="button" className="candidate-head" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : c.label)}>
                  <span className="block-name">Candidate {c.label}</span>
                  <span className="mono subtle">
                    {c.transactions.length} tx · {zeros} zero bits
                  </span>
                  {verdicts[c.label] && <span className="chip on sm">{BLOCK_VERDICTS.find((v) => v.id === verdicts[c.label])?.label}</span>}
                </button>
                {expanded && (
                  <div className="candidate-body">
                    <dl className="header-readout mono">
                      <div>
                        <dt>prev</dt>
                        <dd className={c.header.prevHash === spec.parent.id ? 'ok' : 'bad'}>{short(c.header.prevHash, 12)}</dd>
                      </div>
                      <div>
                        <dt>root</dt>
                        <dd>{short(c.header.merkleRoot, 12)}</dd>
                      </div>
                      <div>
                        <dt>Σ txs</dt>
                        <dd>{short(computedRoot, 12)}</dd>
                      </div>
                      <div>
                        <dt>bits</dt>
                        <dd>
                          header {c.header.bits} · hash {zeros} · need {spec.requiredBits}
                        </dd>
                      </div>
                      <div>
                        <dt>hash</dt>
                        <dd>{short(c.hash, 16)}</dd>
                      </div>
                    </dl>
                    <div className="tx-list compact">
                      {c.transactions.map((tx) => (
                        <TxCard key={tx.txid} tx={tx} name={name} verified={verified.has(tx.txid)} />
                      ))}
                    </div>
                    {c.transactions.some((t) => !verified.has(t.txid)) && (
                      <p className="hint">
                        <SignatureBadge ok={false} /> at least one signature fails verification
                      </p>
                    )}
                  </div>
                )}
                <div className="verdicts" role="radiogroup" aria-label={`Verdict for candidate ${c.label}`}>
                  {BLOCK_VERDICTS.map((v) => (
                    <button
                      type="button"
                      key={v.id}
                      role="radio"
                      aria-checked={verdicts[c.label] === v.id}
                      className={`chip ${verdicts[c.label] === v.id ? (v.id === 'valid' ? 'on sage' : 'on') : ''}`}
                      disabled={disabled}
                      onClick={() => set(c.label, v.id)}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </div>
  )
}
