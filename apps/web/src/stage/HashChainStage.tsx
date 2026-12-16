import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Link2, Pencil, RefreshCw, Wand2 } from 'lucide-react'
import type { HashChainBlock } from '@agora/contracts'
import { bits, changedBits, hashBlock, short, ZERO_HASH } from '../lib/chain.ts'
import type { StageProps } from './types.ts'

type Status = 'original' | 'edited' | 'rehashed' | 'stale' | 'broken'

/** 256-cell avalanche grid: stored hash bits, with cells that differ from the original in terracotta. */
export function BitGrid({ hash, original, label }: { hash: string; original: string; label: string }) {
  const now = bits(hash),
    was = bits(original)
  return (
    <div className="bitgrid" role="img" aria-label={label}>
      {now.map((b, i) => (
        <i key={i} className={`${b ? 'one' : ''} ${b !== was[i] ? 'flip' : ''}`} />
      ))}
    </div>
  )
}

export function HashChainStage({ spec, disabled, emit, onAnswer, onSummary }: StageProps<'hash-chain'>) {
  const initial = spec.blocks
  const [blocks, setBlocks] = useState<HashChainBlock[]>(() => initial.map((b) => ({ ...b })))
  const [touched, setTouched] = useState<Set<number>>(new Set())
  const [editing, setEditing] = useState<number | null>(null)
  const [invalid, setInvalid] = useState<Set<number>>(new Set())
  const [rewrite, setRewrite] = useState<Set<number>>(new Set())

  const original = useMemo(() => new Map(initial.map((b) => [b.height, b])), [initial])

  const status = (b: HashChainBlock, i: number): Status => {
    const stale = hashBlock(b) !== b.hash
    const broken = b.prevHash !== (i === 0 ? (original.get(b.height)?.prevHash ?? ZERO_HASH) : blocks[i - 1]!.hash)
    if (stale) return 'stale'
    if (broken) return 'broken'
    const o = original.get(b.height)!
    if (b.hash !== o.hash) return 'rehashed'
    if (b.data !== o.data) return 'edited'
    return touched.has(b.height) ? 'edited' : 'original'
  }

  const totals = useMemo(() => {
    let flipped = 0,
      changed = 0
    for (const b of blocks) {
      const o = original.get(b.height)!
      if (b.hash !== o.hash) {
        changed++
        flipped += changedBits(b.hash, o.hash)
      }
    }
    return { flipped, changed }
  }, [blocks, original])

  useEffect(() => {
    onSummary(
      totals.changed
        ? `${totals.flipped} bits changed across ${totals.changed} block${totals.changed === 1 ? '' : 's'}`
        : 'Chain untouched · every stored hash matches its contents',
    )
  }, [totals, onSummary])

  useEffect(() => {
    onAnswer({
      kind: 'hash-chain',
      invalidHeights: [...invalid].sort((a, b) => a - b),
      rewriteHeights: [...rewrite].sort((a, b) => a - b),
    })
  }, [invalid, rewrite, onAnswer])

  const editData = (height: number, data: string) => {
    setBlocks((bs) => bs.map((b) => (b.height === height ? { ...b, data } : b)))
    setTouched((t) => new Set(t).add(height))
    emit({ op: 'edit-data', data: { height, data } }, `edit-${height}`)
  }
  const rehash = (height: number) => {
    setBlocks((bs) => bs.map((b) => (b.height === height ? { ...b, hash: hashBlock(b) } : b)))
    emit({ op: 'rehash', data: { height } })
  }
  const relink = (height: number) => {
    setBlocks((bs) => {
      const i = bs.findIndex((b) => b.height === height)
      return bs.map((b, j) => (j === i ? { ...b, prevHash: bs[i - 1]?.hash ?? ZERO_HASH } : b))
    })
    emit({ op: 'relink', data: { height } })
  }
  const toggle = (set: Set<number>, update: (s: Set<number>) => void, h: number) => {
    const next = new Set(set)
    if (next.has(h)) next.delete(h)
    else next.add(h)
    update(next)
  }

  const a = spec.attack
  return (
    <div className="hash-chain">
      <p className="stage-brief">
        <Wand2 size={14} aria-hidden="true" /> The attacker changes block <b className="mono">#{a.height}</b> to{' '}
        <q>{a.newData}</q>
        {a.rehashThrough === null ? (
          <> and does not recompute any stored hash.</>
        ) : (
          <>
            {' '}
            and recomputes stored hashes from <b className="mono">#{a.height}</b> through{' '}
            <b className="mono">#{a.rehashThrough}</b>.
          </>
        )}
      </p>

      <div className="stage-visual chain-row" role="list">
        {blocks.map((b, i) => {
          const st = status(b, i)
          const o = original.get(b.height)!
          return (
            <div key={b.height} className="chain-cell" role="listitem">
              {i > 0 && <ArrowRight className={`chain-arrow ${st === 'broken' ? 'cut' : ''}`} size={16} aria-hidden="true" />}
              <article className={`block-card st-${st}`}>
                <header>
                  <span className="block-name">Block #{b.height}</span>
                  <span className={`state mono st-${st}`}>{st === 'original' ? '' : st}</span>
                </header>
                {editing === b.height && !disabled ? (
                  <textarea
                    className="block-data editing"
                    value={b.data}
                    maxLength={400}
                    autoFocus
                    rows={2}
                    aria-label={`Data of block ${b.height}`}
                    onChange={(e) => editData(b.height, e.target.value)}
                    onBlur={() => setEditing(null)}
                  />
                ) : (
                  <p className="block-data" title={b.data}>
                    {b.data}
                  </p>
                )}
                <BitGrid
                  hash={b.hash}
                  original={o.hash}
                  label={`Stored hash of block ${b.height}, ${changedBits(b.hash, o.hash)} of 256 bits differ from the original`}
                />
                <dl className="hash-lines mono">
                  <div>
                    <dt>prev</dt>
                    <dd className={st === 'broken' ? 'bad' : ''}>{short(b.prevHash, 8)}</dd>
                  </div>
                  <div>
                    <dt>hash</dt>
                    <dd>
                      {b.hash !== o.hash ? (
                        <>
                          <s>{short(o.hash, 8)}</s> <ArrowRight size={10} aria-hidden="true" />{' '}
                          <span className="accent">{short(b.hash, 8)}</span>
                        </>
                      ) : (
                        short(b.hash, 8)
                      )}
                    </dd>
                  </div>
                  <div className="flipcount">
                    {changedBits(b.hash, o.hash)} / 256 bits flipped
                  </div>
                </dl>
                {!disabled && (
                  <div className="block-tools">
                    <button type="button" className="mini" onClick={() => setEditing(b.height)} aria-label={`Edit data of block ${b.height}`}>
                      <Pencil size={12} aria-hidden="true" /> Edit
                    </button>
                    <button type="button" className="mini" onClick={() => rehash(b.height)} aria-label={`Rehash block ${b.height}`}>
                      <RefreshCw size={12} aria-hidden="true" /> Rehash
                    </button>
                    {i > 0 && (
                      <button type="button" className="mini" onClick={() => relink(b.height)} aria-label={`Relink block ${b.height} to its predecessor`}>
                        <Link2 size={12} aria-hidden="true" /> Relink
                      </button>
                    )}
                  </div>
                )}
              </article>
            </div>
          )
        })}
      </div>

      <div className="answer-panel">
        <HeightPicker
          legend="After the attack, which blocks fail a local check?"
          hint="A stale stored hash or a prevHash that no longer matches its predecessor."
          heights={initial.map((b) => b.height)}
          selected={invalid}
          disabled={disabled}
          onToggle={(h) => toggle(invalid, setInvalid, h)}
        />
        <HeightPicker
          legend="Which blocks must the attacker rehash to leave the whole chain consistent?"
          heights={initial.map((b) => b.height)}
          selected={rewrite}
          disabled={disabled}
          onToggle={(h) => toggle(rewrite, setRewrite, h)}
        />
      </div>
    </div>
  )
}

function HeightPicker(props: {
  legend: string
  hint?: string
  heights: number[]
  selected: Set<number>
  disabled: boolean
  onToggle: (h: number) => void
}) {
  return (
    <fieldset className="picker" disabled={props.disabled}>
      <legend>{props.legend}</legend>
      {props.hint && <p className="hint">{props.hint}</p>}
      <div className="chips">
        {props.heights.map((h) => (
          <label key={h} className={`chip check ${props.selected.has(h) ? 'on' : ''}`}>
            <input type="checkbox" checked={props.selected.has(h)} onChange={() => props.onToggle(h)} />
            <span className="mono">#{h}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
