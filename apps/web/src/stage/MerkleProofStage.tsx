import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import type { MerkleStep } from '@agora/contracts'
import { foldProof, leafHash, proofDepth, short } from '../lib/chain.ts'
import type { SpecOf, StageProps } from './types.ts'

interface Node {
  level: number
  index: number
  x: number
  y: number
}

/** Leaves at the bottom, root on top. A node without a partner moves up unchanged, as in blockchain-v1. */
function layout(sizes: number[], width: number, rowGap: number) {
  const nodes: Node[][] = []
  const n = sizes[0]!
  const step = width / n
  nodes.push(Array.from({ length: n }, (_, i) => ({ level: 0, index: i, x: step * (i + 0.5), y: 0 })))
  for (let l = 1; l < sizes.length; l++) {
    const below = nodes[l - 1]!
    const row: Node[] = []
    for (let i = 0; i < sizes[l]!; i++) {
      const a = below[2 * i]!,
        b = below[2 * i + 1]
      row.push({ level: l, index: i, x: b ? (a.x + b.x) / 2 : a.x, y: 0 })
    }
    nodes.push(row)
  }
  const top = sizes.length - 1
  for (const row of nodes) for (const node of row) node.y = 24 + (top - node.level) * rowGap
  return nodes
}

function levelSizes(leaves: number): number[] {
  const sizes = [leaves]
  while (sizes.at(-1)! > 1) sizes.push(Math.ceil(sizes.at(-1)! / 2))
  return sizes
}

function Edges({ nodes, className, highlight }: { nodes: Node[][]; className?: string; highlight?: Set<string> }) {
  const paths: ReactNode[] = []
  for (let l = 1; l < nodes.length; l++)
    for (const p of nodes[l]!) {
      for (const c of [nodes[l - 1]![2 * p.index], nodes[l - 1]![2 * p.index + 1]]) {
        if (!c) continue
        const mid = (p.y + c.y) / 2
        const key = `${c.level}:${c.index}`
        paths.push(
          <path
            key={key}
            d={`M${c.x} ${c.y - 12}V${mid}H${p.x}V${p.y + 12}`}
            className={`${className ?? ''} ${highlight?.has(key) ? 'hot' : ''}`}
          />,
        )
      }
    }
  return <g className="tree-edges">{paths}</g>
}

export function MerkleProofStage(props: StageProps<'merkle-proof'>) {
  return props.spec.mode === 'assemble' ? (
    <Assemble {...props} spec={props.spec} />
  ) : (
    <Localize {...props} spec={props.spec} />
  )
}

type AssembleSpec = Extract<SpecOf<'merkle-proof'>, { mode: 'assemble' }>
type LocalizeSpec = Extract<SpecOf<'merkle-proof'>, { mode: 'localize' }>

function Assemble({ spec, disabled, emit, onAnswer, onSummary }: Omit<StageProps<'merkle-proof'>, 'spec'> & { spec: AssembleSpec }) {
  const depth = proofDepth(spec.leafCount)
  const [slots, setSlots] = useState<Array<MerkleStep | null>>(() => Array(depth).fill(null))
  const [armed, setArmed] = useState<string | null>(null)

  const path = slots.filter((s): s is MerkleStep => s !== null)
  const folded = useMemo(() => (path.length ? foldProof(spec.leafData, path) : leafHash(spec.leafData)), [path, spec.leafData])
  const verified = path.length > 0 && folded === spec.root

  useEffect(() => {
    onAnswer(path.length ? { kind: 'merkle-proof', mode: 'assemble', path } : null)
    onSummary(
      path.length === 0
        ? `Leaf ${spec.leafIndex} of ${spec.leafCount} · choose sibling hashes from the pool`
        : verified
          ? `Root verified · ${path.length} sibling${path.length === 1 ? '' : 's'} fold to ${short(spec.root)}`
          : `${path.length} sibling${path.length === 1 ? '' : 's'} fold to ${short(folded)} · root is ${short(spec.root)}`,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots])

  const place = (position: number, step: MerkleStep) => {
    setSlots((s) => s.map((x, i) => (i === position ? step : x)))
    emit({ op: 'place-sibling', data: { position, step } })
  }
  const remove = (position: number) => {
    setSlots((s) => s.map((x, i) => (i === position ? null : x)))
    emit({ op: 'remove-sibling', data: { position } })
  }
  const used = new Set(path.map((p) => p.hash))

  const sizes = levelSizes(spec.leafCount)
  const width = Math.max(560, spec.leafCount * 56)
  const nodes = layout(sizes, width, 54)
  const route = new Set<string>()
  let at = spec.leafIndex
  for (let l = 0; l < sizes.length; l++) {
    route.add(`${l}:${at}`)
    at >>= 1
  }
  const height = 24 + (sizes.length - 1) * 54 + 24

  return (
    <div className="merkle">
      <div className="stage-visual tree-wrap">
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="tree" aria-hidden="true">
          <Edges nodes={nodes} highlight={route} />
          {nodes.flat().map((n) => {
            const onRoute = route.has(`${n.level}:${n.index}`)
            const isRoot = n.level === sizes.length - 1
            const isLeaf = n.level === 0
            const sib = !onRoute && route.has(`${n.level}:${n.index ^ 1}`) && !isRoot
            const label = isRoot ? `ROOT ${short(spec.root, 6)}` : isLeaf ? (n.index === spec.leafIndex ? 'LEAF' : `L${n.index}`) : ''
            const w = isRoot ? 128 : isLeaf ? 44 : 34
            return (
              <g key={`${n.level}:${n.index}`} className={`tnode ${onRoute ? 'route' : ''} ${sib ? 'sib' : ''} ${isRoot && verified ? 'ok' : ''}`}>
                <rect x={n.x - w / 2} y={n.y - 12} width={w} height={24} rx={4} />
                {label && (
                  <text x={n.x} y={n.y + 4} textAnchor="middle">
                    {label}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>

      <div className="proof-grid">
        <section>
          <h4 className="kicker">Proof path · leaf → root</h4>
          <ol className="slots">
            {slots.map((s, i) => (
              <li key={i} className={s ? 'filled' : armed ? 'armed' : ''}>
                <span className="mono slot-n">{i + 1}</span>
                {s ? (
                  <>
                    <span className="mono hash">{short(s.hash, 10)}</span>
                    <div className="segmented sm" role="radiogroup" aria-label={`Side of sibling ${i + 1}`}>
                      {(['left', 'right'] as const).map((side) => (
                        <button
                          type="button"
                          key={side}
                          role="radio"
                          aria-checked={s.side === side}
                          className={s.side === side ? 'on' : ''}
                          disabled={disabled}
                          onClick={() => place(i, { hash: s.hash, side })}
                        >
                          {side === 'left' ? 'L' : 'R'}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="icon-btn ghost" aria-label={`Remove sibling ${i + 1}`} disabled={disabled} onClick={() => remove(i)}>
                      <X size={13} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="slot-empty"
                    disabled={disabled || !armed}
                    onClick={() => {
                      if (!armed) return
                      place(i, { hash: armed, side: 'right' })
                      setArmed(null)
                    }}
                  >
                    {armed ? `Place ${short(armed)} here` : 'empty'}
                  </button>
                )}
              </li>
            ))}
          </ol>
          <p className={`fold mono ${verified ? 'ok' : ''}`}>
            {verified ? <Check size={13} aria-hidden="true" /> : null}
            fold → {short(folded, 12)} {verified ? '= root' : `≠ ${short(spec.root, 12)}`}
          </p>
        </section>
        <section>
          <h4 className="kicker">Hash pool · {spec.pool.length}</h4>
          <div className="pool">
            {spec.pool.map((h) => (
              <button
                type="button"
                key={h}
                className={`pool-hash mono ${armed === h ? 'armed' : ''} ${used.has(h) ? 'used' : ''}`}
                disabled={disabled}
                aria-pressed={armed === h}
                onClick={() => {
                  if (armed === h) return setArmed(null)
                  const free = slots.findIndex((s) => s === null)
                  if (free >= 0 && !used.has(h)) {
                    place(free, { hash: h, side: 'right' })
                  } else setArmed(h)
                }}
                title={h}
              >
                {short(h, 10)}
              </button>
            ))}
          </div>
          <p className="hint">Pick a hash to drop it in the next empty slot, then set which side it joins from.</p>
        </section>
      </div>
    </div>
  )
}

function Localize({ spec, disabled, emit, onAnswer, onSummary }: Omit<StageProps<'merkle-proof'>, 'spec'> & { spec: LocalizeSpec }) {
  const [compared, setCompared] = useState<Array<{ level: number; index: number }>>([])
  const [leaf, setLeaf] = useState<number | null>(null)
  const sizes = spec.replica.map((l) => l.length)
  const leaves = sizes[0]!
  const width = Math.max(560, leaves * 52)
  const nodes = layout(sizes, width, 56)
  const height = 24 + (sizes.length - 1) * 56 + 24
  const seen = new Set(compared.map((c) => `${c.level}:${c.index}`))

  useEffect(() => {
    onAnswer(leaf === null ? null : { kind: 'merkle-proof', mode: 'localize', leafIndex: leaf, compared })
    const mismatches = compared.filter((c) => spec.trusted[c.level]?.[c.index] !== spec.replica[c.level]?.[c.index]).length
    onSummary(
      compared.length === 0
        ? 'Compare nodes top-down to find the tampered leaf'
        : `${compared.length} comparison${compared.length === 1 ? '' : 's'} · ${mismatches} mismatch${mismatches === 1 ? '' : 'es'}`,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compared, leaf])

  const compare = (level: number, index: number) => {
    if (disabled || seen.has(`${level}:${index}`)) return
    setCompared((c) => [...c, { level, index }])
    emit({ op: 'compare-node', data: { level, index } })
  }

  return (
    <div className="merkle">
      <div className="stage-visual tree-wrap">
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="tree" role="group" aria-label="Replica Merkle tree">
          <Edges nodes={nodes} />
          {nodes.flat().map((n) => {
            const key = `${n.level}:${n.index}`
            const isSeen = seen.has(key)
            const t = spec.trusted[n.level]?.[n.index]
            const r = spec.replica[n.level]?.[n.index]
            const match = isSeen && t === r
            const isRoot = n.level === sizes.length - 1
            const w = isRoot ? 120 : n.level === 0 ? 46 : 62
            return (
              <g
                key={key}
                className={`tnode clickable ${isSeen ? (match ? 'match' : 'mismatch') : ''} ${n.level === 0 && leaf === n.index ? 'picked' : ''}`}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label={`${isRoot ? 'Root' : n.level === 0 ? `Leaf ${n.index}` : `Node level ${n.level} index ${n.index}`}${isSeen ? (match ? ', matches trusted' : ', differs from trusted') : ', compare'}`}
                onClick={() => compare(n.level, n.index)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), compare(n.level, n.index))}
              >
                <rect x={n.x - w / 2} y={n.y - 12} width={w} height={24} rx={4} />
                <text x={n.x} y={n.y + 4} textAnchor="middle">
                  {isSeen ? short(r ?? '', isRoot ? 8 : n.level === 0 ? 4 : 6) : isRoot ? 'ROOT' : n.level === 0 ? `L${n.index}` : '· · ·'}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      <div className="answer-panel">
        {compared.length > 0 && (
          <ol className="compare-log mono" aria-label="Comparisons in order">
            {compared.map((c, i) => {
              const t = spec.trusted[c.level]?.[c.index] ?? ''
              const r = spec.replica[c.level]?.[c.index] ?? ''
              return (
                <li key={i} className={t === r ? 'match' : 'mismatch'}>
                  <span>
                    L{c.level}·{c.index}
                  </span>
                  <span>trusted {short(t, 8)}</span>
                  <span>replica {short(r, 8)}</span>
                  <span>{t === r ? '=' : '≠'}</span>
                </li>
              )
            })}
          </ol>
        )}
        <fieldset className="picker" disabled={disabled}>
          <legend>Which leaf was tampered with?</legend>
          <div className="chips">
            {Array.from({ length: leaves }, (_, i) => (
              <label key={i} className={`chip check ${leaf === i ? 'on' : ''}`}>
                <input type="radio" name="tampered-leaf" checked={leaf === i} onChange={() => setLeaf(i)} />
                <span className="mono">L{i}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </div>
  )
}
