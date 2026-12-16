import { useEffect, useMemo, useState } from 'react'
import { Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import type { TreeBlock } from '@agora/contracts'
import { cumulativeWork, short, tips as tipsOf } from '../lib/chain.ts'
import type { SpecOf, StageProps } from './types.ts'

type Rest = Omit<StageProps<'fork-choice'>, 'spec'>
type ReorgSpec = Extract<SpecOf<'fork-choice'>, { mode: 'reorg' }>
type RaceSpec = Extract<SpecOf<'fork-choice'>, { mode: 'race' }>

const BW = 96,
  BH = 52,
  GX = 34,
  GY = 26

interface Placed {
  block: TreeBlock
  col: number
  lane: number
}

/** Columns by height, lanes by branch: the first child keeps its parent's lane. */
function placeDag(blocks: readonly TreeBlock[]): { placed: Placed[]; cols: number; lanes: number } {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const children = new Map<string, TreeBlock[]>()
  for (const b of blocks) {
    const list = children.get(b.header.prevHash) ?? []
    list.push(b)
    children.set(b.header.prevHash, list)
  }
  const roots = blocks.filter((b) => !byId.has(b.header.prevHash))
  const minH = Math.min(...blocks.map((b) => b.header.height))
  const placed: Placed[] = []
  let nextLane = 0
  const visit = (b: TreeBlock, lane: number) => {
    placed.push({ block: b, col: b.header.height - minH, lane })
    const kids = (children.get(b.id) ?? []).slice().sort((x, y) => depthOf(y) - depthOf(x))
    kids.forEach((k, i) => visit(k, i === 0 ? lane : ++nextLane))
  }
  const depthCache = new Map<string, number>()
  function depthOf(b: TreeBlock): number {
    const hit = depthCache.get(b.id)
    if (hit !== undefined) return hit
    const d = 1 + Math.max(0, ...(children.get(b.id) ?? []).map(depthOf))
    depthCache.set(b.id, d)
    return d
  }
  roots.forEach((r, i) => visit(r, i === 0 ? 0 : ++nextLane))
  return {
    placed,
    cols: Math.max(...placed.map((p) => p.col)) + 1,
    lanes: nextLane + 1,
  }
}

function Dag({
  blocks,
  marks,
  onPick,
  disabled,
  caption,
}: {
  blocks: readonly TreeBlock[]
  marks: (b: TreeBlock) => { cls: string; badge?: string; sub?: string }
  onPick?: (b: TreeBlock) => void
  disabled: boolean
  caption: string
}) {
  const { placed, cols, lanes } = useMemo(() => placeDag(blocks), [blocks])
  const pos = new Map(placed.map((p) => [p.block.id, p]))
  const width = cols * (BW + GX) + GX
  const height = lanes * (BH + GY) + GY
  const x = (p: Placed) => GX + p.col * (BW + GX)
  const y = (p: Placed) => GY + p.lane * (BH + GY)
  return (
    <svg className="dag" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="group" aria-label={caption}>
      <g className="dag-edges">
        {placed.map((p) => {
          const parent = pos.get(p.block.header.prevHash)
          if (!parent) return null
          const x1 = x(parent) + BW,
            y1 = y(parent) + BH / 2,
            x2 = x(p),
            y2 = y(p) + BH / 2
          return <path key={p.block.id} d={`M${x1} ${y1}C${x1 + GX / 2} ${y1} ${x2 - GX / 2} ${y2} ${x2} ${y2}`} />
        })}
      </g>
      {placed.map((p) => {
        const m = marks(p.block)
        const work = 2 ** p.block.header.bits
        return (
          <g
            key={p.block.id}
            className={`dag-node ${m.cls} ${onPick && !disabled ? 'clickable' : ''}`}
            transform={`translate(${x(p)} ${y(p)})`}
            role={onPick ? 'button' : undefined}
            tabIndex={onPick && !disabled ? 0 : undefined}
            aria-label={`Block ${p.block.label}, height ${p.block.header.height}, ${p.block.header.bits} bits, work ${work}${m.badge ? `, ${m.badge}` : ''}`}
            onClick={() => !disabled && onPick?.(p.block)}
            onKeyDown={(e) => {
              if (!disabled && onPick && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault()
                onPick(p.block)
              }
            }}
          >
            <rect width={BW} height={BH} rx={6} />
            <text x={10} y={20} className="dag-label">
              {p.block.label}
            </text>
            <text x={BW - 10} y={20} textAnchor="end" className="dag-h mono">
              h{p.block.header.height}
            </text>
            <text x={10} y={39} className="dag-work mono">
              2^{p.block.header.bits} = {work}
            </text>
            {m.badge && (
              <g transform={`translate(${BW - 4} -8)`}>
                <rect x={-m.badge.length * 6.4 - 10} width={m.badge.length * 6.4 + 10} height={16} rx={8} className="badge-bg" />
                <text x={-5} y={11.5} textAnchor="end" className="badge-text mono">
                  {m.badge}
                </text>
              </g>
            )}
            {m.sub && (
              <text x={BW / 2} y={BH + 14} textAnchor="middle" className="dag-sub mono">
                {m.sub}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

export function ForkChoiceStage(props: StageProps<'fork-choice'>) {
  return props.spec.mode === 'reorg' ? <Reorg {...props} spec={props.spec} /> : <Race {...props} spec={props.spec} />
}

type Tool = 'tip' | 'disconnect' | 'connect'

function Reorg({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: ReorgSpec }) {
  const [tool, setTool] = useState<Tool>('tip')
  const [tip, setTip] = useState<string | null>(null)
  const [disconnected, setDisconnected] = useState<Set<string>>(new Set())
  const [connected, setConnected] = useState<Set<string>>(new Set())
  const tipIds = useMemo(() => new Set(tipsOf(spec.blocks).map((b) => b.id)), [spec.blocks])

  useEffect(() => {
    onAnswer(tip ? { kind: 'fork-choice', mode: 'reorg', tip, disconnected: [...disconnected], connected: [...connected] } : null)
    onSummary(
      `${tip ? `Tip ${spec.blocks.find((b) => b.id === tip)?.label}` : 'No tip chosen'} · ${disconnected.size} disconnected · ${connected.size} connected`,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tip, disconnected, connected])

  const pick = (b: TreeBlock) => {
    if (tool === 'tip') {
      setTip(b.id)
      emit({ op: 'select-tip', data: { blockId: b.id } })
    } else if (tool === 'disconnect') {
      const on = !disconnected.has(b.id)
      setDisconnected((s) => {
        const n = new Set(s)
        if (on) n.add(b.id)
        else n.delete(b.id)
        return n
      })
      emit({ op: 'mark-disconnected', data: { blockId: b.id, on } })
    } else {
      setConnected((s) => {
        const n = new Set(s)
        if (n.has(b.id)) n.delete(b.id)
        else n.add(b.id)
        return n
      })
    }
  }

  return (
    <div className="fork">
      <div className="fork-toolbar">
        <div className="segmented" role="radiogroup" aria-label="What a click marks">
          {(
            [
              ['tip', 'Winning tip'],
              ['disconnect', 'Disconnected'],
              ['connect', 'Connected'],
            ] as const
          ).map(([id, label]) => (
            <button type="button" key={id} role="radio" aria-checked={tool === id} className={tool === id ? 'on' : ''} disabled={disabled} onClick={() => setTool(id)}>
              {label}
            </button>
          ))}
        </div>
        <span className="hint">Work per block is 2^bits. Tips show cumulative work.</span>
      </div>
      <div className="stage-visual dag-wrap">
        <Dag
          blocks={spec.blocks}
          disabled={disabled}
          caption="Block tree"
          onPick={pick}
          marks={(b) => {
            const cls = [
              b.id === tip ? 'tip' : '',
              disconnected.has(b.id) ? 'disc' : '',
              connected.has(b.id) ? 'conn' : '',
              b.id === spec.currentTip ? 'current' : '',
            ].join(' ')
            const badge = b.id === tip ? 'TIP' : disconnected.has(b.id) ? '− OUT' : connected.has(b.id) ? '+ IN' : b.id === spec.currentTip ? 'NOW' : undefined
            return { cls, badge, sub: tipIds.has(b.id) ? `Σ ${cumulativeWork(spec.blocks, b.id)}` : undefined }
          }}
        />
      </div>
    </div>
  )
}

function Race({ spec, disabled, emit, onAnswer, onSummary }: Rest & { spec: RaceSpec }) {
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [publishAfter, setPublishAfter] = useState<number | null | undefined>(undefined)
  const [reversed, setReversed] = useState<Set<string>>(new Set())
  const n = spec.events.length

  useEffect(() => {
    if (!playing) return
    if (step >= n) {
      setPlaying(false)
      return
    }
    const t = window.setTimeout(() => setStep((s) => s + 1), 700)
    return () => window.clearTimeout(t)
  }, [playing, step, n])

  const work = useMemo(() => {
    let honest = 0,
      attacker = 0
    return spec.events.map((e) => {
      if (e.miner === 'honest') honest += 2 ** e.block.header.bits
      else attacker += 2 ** e.block.header.bits
      return { honest, attacker }
    })
  }, [spec.events])

  useEffect(() => {
    const w = step > 0 ? work[step - 1]! : { honest: 0, attacker: 0 }
    onSummary(`Event ${step}/${n} · honest work ${w.honest} · private work ${w.attacker}`)
  }, [step, work, n, onSummary])

  useEffect(() => {
    onAnswer(publishAfter === undefined ? null : { kind: 'fork-choice', mode: 'race', publishAfter, reversed: [...reversed] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishAfter, reversed])

  const choose = (i: number | null) => {
    setPublishAfter(i)
    if (i !== null) emit({ op: 'publish-at', data: { event: i } })
  }
  const toggleReversed = (id: string) => {
    const on = !reversed.has(id)
    setReversed((s) => {
      const nx = new Set(s)
      if (on) nx.add(id)
      else nx.delete(id)
      return nx
    })
    emit({ op: 'mark-disconnected', data: { blockId: id, on } })
  }

  const lanes = { honest: spec.events.filter((e) => e.miner === 'honest'), attacker: spec.events.filter((e) => e.miner === 'attacker') }

  return (
    <div className="race">
      <div className="race-transport">
        <button type="button" className="icon-btn" aria-label="Back to start" onClick={() => setStep(0)}>
          <SkipBack size={14} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn" aria-label={playing ? 'Pause' : 'Play mining timeline'} onClick={() => setPlaying((p) => !p)}>
          {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
        </button>
        <button type="button" className="icon-btn" aria-label="Next event" onClick={() => setStep((s) => Math.min(n, s + 1))}>
          <SkipForward size={14} aria-hidden="true" />
        </button>
        <input
          type="range"
          min={0}
          max={n}
          value={step}
          aria-label="Mining timeline position"
          onChange={(e) => setStep(Number(e.target.value))}
          style={{ ['--pct' as string]: `${(step / n) * 100}%` }}
        />
        <span className="mono subtle">
          {step}/{n}
        </span>
      </div>

      <div className="stage-visual race-lanes">
        {(['honest', 'attacker'] as const).map((miner) => (
          <div key={miner} className={`lane ${miner}`}>
            <span className="kicker">{miner === 'honest' ? 'Public chain' : 'Private branch'}</span>
            <div className="lane-track">
              <span className="fork-point mono" title={spec.forkPoint}>
                ⑂ {short(spec.forkPoint, 6)}
              </span>
              {lanes[miner].map((e) => {
                const idx = spec.events.indexOf(e)
                const shown = idx < step
                return (
                  <button
                    type="button"
                    key={e.block.id}
                    className={`race-block ${shown ? 'shown' : ''} ${reversed.has(e.block.id) ? 'rev' : ''}`}
                    disabled={disabled || miner !== 'honest'}
                    aria-pressed={miner === 'honest' ? reversed.has(e.block.id) : undefined}
                    aria-label={`${e.block.label}, event ${idx + 1}, ${e.block.header.bits} bits${miner === 'honest' ? (reversed.has(e.block.id) ? ', marked reversed' : ', mark as reversed') : ''}`}
                    onClick={() => miner === 'honest' && toggleReversed(e.block.id)}
                  >
                    <span>{e.block.label}</span>
                    <span className="mono">2^{e.block.header.bits}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
        <p className="hint">Click public blocks that a successful publication would reverse.</p>
      </div>

      <fieldset className="picker" disabled={disabled}>
        <legend>After which event does publishing the private branch first cause a reorg?</legend>
        <div className="chips">
          {spec.events.map((e, i) => (
            <label key={i} className={`chip check ${publishAfter === i ? 'on' : ''} ${i < step ? '' : 'future'}`}>
              <input type="radio" name="publish-after" checked={publishAfter === i} onChange={() => choose(i)} />
              <span className="mono">
                {i + 1}·{e.miner === 'honest' ? 'H' : 'A'}
              </span>
            </label>
          ))}
          <label className={`chip check ${publishAfter === null ? 'on' : ''}`}>
            <input type="radio" name="publish-after" checked={publishAfter === null} onChange={() => choose(null)} />
            <span>Never</span>
          </label>
        </div>
      </fieldset>
    </div>
  )
}
