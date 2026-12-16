import { useEffect, useState } from 'react'
import type { StageProps } from './types.ts'

export function PredictionStage({ spec, disabled, emit, onAnswer, onSummary }: StageProps<'prediction'>) {
  const [chosen, setChosen] = useState<string[]>([])

  useEffect(() => {
    onAnswer(chosen.length ? { kind: 'prediction', choiceIds: chosen } : null)
    onSummary(chosen.length ? `${chosen.length} choice${chosen.length === 1 ? '' : 's'} selected` : spec.multiple ? 'Select every choice that applies' : 'Select one choice')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen])

  const toggle = (id: string) => {
    const on = !chosen.includes(id)
    if (spec.multiple) setChosen((c) => (on ? [...c, id] : c.filter((x) => x !== id)))
    else {
      for (const prev of chosen) if (prev !== id) emit({ op: 'choose', data: { choiceId: prev, on: false } })
      setChosen(on ? [id] : [])
    }
    emit({ op: 'choose', data: { choiceId: id, on } })
  }

  return (
    <div className="prediction">
      {spec.stimulus.length > 0 && (
        <dl className="stimulus stage-visual">
          {spec.stimulus.map((s, i) => (
            <div key={i}>
              <dt>{s.label}</dt>
              <dd className="mono">{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <fieldset className="choices" disabled={disabled}>
        <legend className="sr-only">{spec.multiple ? 'Choose all that apply' : 'Choose one'}</legend>
        {spec.choices.map((c, i) => (
          <label key={c.id} className={`choice ${chosen.includes(c.id) ? 'on' : ''}`}>
            <input type={spec.multiple ? 'checkbox' : 'radio'} name="prediction" checked={chosen.includes(c.id)} onChange={() => toggle(c.id)} />
            <span className="choice-key mono">{String.fromCharCode(65 + i)}</span>
            <span>{c.label}</span>
          </label>
        ))}
      </fieldset>
    </div>
  )
}
