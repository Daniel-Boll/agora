import { useEffect, useState } from 'react'
import { ChevronDown, Gauge } from 'lucide-react'
import { api } from '../api/client.ts'
import type { CalibrationBin, RecallCalibration } from '../api/types.ts'

const fmt = (x: number | null, digits = 3) => (x === null ? '—' : x.toFixed(digits))
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)

const W = 280
const H = 120
const PAD = { top: 8, right: 8, bottom: 22, left: 28 }
const GAP = 2

/**
 * Reliability diagram: one bar per forecast bin, its height the observed recall rate, against the dashed
 * diagonal of perfect calibration. Empty bins draw nothing. Each bar names its numbers on hover.
 */
function ReliabilityChart({ bins }: { bins: CalibrationBin[] }) {
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top - PAD.bottom
  const step = plotW / bins.length
  const y = (v: number) => PAD.top + plotH * (1 - v)
  return (
    <svg className="calibration-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Reliability: observed recall rate for each forecast range, against perfect calibration">
      {[0, 0.5, 1].map((t) => (
        <g key={t}>
          <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
          <text className="tick" x={PAD.left - 6} y={y(t) + 3} textAnchor="end">
            {t * 100}%
          </text>
        </g>
      ))}
      <line className="ideal" x1={PAD.left} y1={y(0)} x2={W - PAD.right} y2={y(1)} />
      {bins.map((b) => {
        if (b.observedRate === null || b.count === 0) return null
        const x = PAD.left + b.index * step + GAP / 2
        const top = y(b.observedRate)
        const h = Math.max(1, y(0) - top)
        const w = step - GAP
        const r = Math.min(4, w / 2, h)
        // Rounded data end, square at the baseline.
        const d = `M${x} ${y(0)}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${y(0)}Z`
        return (
          <g key={b.index} className="bin">
            <rect className="hit" x={PAD.left + b.index * step} y={PAD.top} width={step} height={plotH} />
            <path className="bar" d={d} />
            <title>
              {`Forecast ${pct(b.lower)}–${pct(b.upper)}: recalled ${pct(b.observedRate)} of ${b.count} (mean forecast ${pct(b.meanPredicted)})`}
            </title>
          </g>
        )
      })}
      <line className="axis" x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} />
      {[0, 0.5, 1].map((t) => (
        <text key={t} className="tick" x={PAD.left + plotW * t} y={H - 6} textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}>
          {t * 100}%
        </text>
      ))}
    </svg>
  )
}

/**
 * A restrained readout of how well pre-review recall forecasts matched what the learner recalled. Silent until
 * the daemon answers; a single quiet line until recall reviews exist; then a disclosure with Brier against the
 * fixed-interval baseline, ECE and the reliability bars.
 */
export function CalibrationReadout({ refreshKey }: { refreshKey?: unknown }) {
  const [report, setReport] = useState<RecallCalibration | null>(null)

  useEffect(() => {
    let alive = true
    api
      .calibration()
      .then((r) => alive && setReport(r))
      .catch(() => alive && setReport(null))
    return () => {
      alive = false
    }
  }, [refreshKey])

  if (!report) return null
  if (report.sampleCount === 0)
    return (
      <p className="calibration-note mono" aria-live="polite">
        Calibration · awaiting recall reviews
      </p>
    )

  const better = (report.skillDelta ?? 0) > 0
  return (
    <details className="calibration">
      <summary className="pill">
        <Gauge size={13} aria-hidden="true" />
        Calibration
        <span className="mono">
          Brier {fmt(report.brier)} · baseline {fmt(report.baselineBrier)}
        </span>
        <ChevronDown size={13} aria-hidden="true" className="chev" />
      </summary>
      <div className="calibration-panel">
        <dl className="calibration-stats">
          <div>
            <dt>Brier score</dt>
            <dd className="mono">{fmt(report.brier)}</dd>
            <dd className="hint">
              {better ? 'Better' : 'No better'} than a fixed {pct(report.baselineP)} forecast ({fmt(report.baselineBrier)}). Lower is better.
            </dd>
          </div>
          <div>
            <dt>Calibration error</dt>
            <dd className="mono">{pct(report.ece)}</dd>
            <dd className="hint">Average gap between forecast and outcome. Worst range {pct(report.mce)}.</dd>
          </div>
          <div>
            <dt>Recall reviews</dt>
            <dd className="mono">{report.sampleCount}</dd>
            <dd className="hint">{report.recalled} recalled. Each forecast was logged before the answer.</dd>
          </div>
        </dl>
        <figure className="calibration-figure">
          <ReliabilityChart bins={report.bins} />
          <figcaption className="hint">Bars: how often you recalled, per forecast range. Dashed line: perfect calibration.</figcaption>
        </figure>
        <table className="sr-only">
          <caption>Recall by forecast range</caption>
          <thead>
            <tr>
              <th scope="col">Forecast</th>
              <th scope="col">Reviews</th>
              <th scope="col">Mean forecast</th>
              <th scope="col">Recalled</th>
            </tr>
          </thead>
          <tbody>
            {report.bins
              .filter((b) => b.count > 0)
              .map((b) => (
                <tr key={b.index}>
                  <td>
                    {pct(b.lower)}–{pct(b.upper)}
                  </td>
                  <td>{b.count}</td>
                  <td>{pct(b.meanPredicted)}</td>
                  <td>{pct(b.observedRate)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
