import type { ReactNode } from 'react'
import { CircleDot, Eye } from 'lucide-react'
import type { SkillMapSnapshot, StageAnswer, TurnBlock, TurnCommittedEvent } from '@agora/contracts'
import type { LearnerMessage } from '../api/types.ts'
import { BrainDiffPill } from '../components/primitives.tsx'
import { MOOD_LABEL } from '../components/SocratesPortrait.tsx'
import { StageHost } from '../stage/StageHost.tsx'

const OUTCOME_LABEL: Record<string, string> = {
  strong_pass: 'Strong pass',
  pass: 'Pass',
  partial: 'Partial',
  fail: 'Not yet',
  abstain: 'Abstained',
}

export function LearnerBubble({ message, pending }: { message: LearnerMessage; pending?: string }) {
  return (
    <section className={`learner ${pending ? 'pending' : ''}`} aria-label="You">
      <p className="bubble">
        {message.command && <span className="cmd mono">/{message.command.replaceAll('_', ' ')}</span>}
        {message.text}
      </p>
      {pending && <span className="pending-note mono">{pending}</span>}
    </section>
  )
}

/** The inline `skill_map` block: a typeset ledger with five-cell bars, like a printed progress table. */
export function SkillMapInline({ snapshot }: { snapshot: SkillMapSnapshot }) {
  const targets = snapshot.goal?.targets.map((t) => t.conceptId)
  const nodes = targets
    ? (targets.map((id) => snapshot.nodes.find((n) => n.concept.id === id)).filter(Boolean) as SkillMapSnapshot['nodes'])
    : snapshot.nodes
  return (
    <figure className="skillmap-inline">
      <figcaption className="row-between">
        <span className="kicker">{snapshot.goal?.title ?? 'Skill map'}</span>
        <span className="mono">{snapshot.scaleProgress}%</span>
      </figcaption>
      <ul>
        {nodes.map((n) => (
          <li key={n.concept.id}>
            <span className="name">{n.concept.title}</span>
            <span className="leader" aria-hidden="true" />
            <span className={`bar mono ${n.projection.assessed ? '' : 'inferred'}`} aria-hidden="true">
              {'■'.repeat(n.projection.level)}
              <span className="off">{'□'.repeat(5 - n.projection.level)}</span>
            </span>
            <span className="mono lvl">
              {n.projection.assessed ? n.projection.level : '—'}/5
            </span>
          </li>
        ))}
      </ul>
      {snapshot.unsampledCount > 0 && <p className="hint mono">{snapshot.unsampledCount} not yet sampled</p>}
    </figure>
  )
}

interface Props {
  turn: TurnCommittedEvent
  learner?: LearnerMessage
  sessionId: string
  /** True only for the newest turn while its question is open. */
  open: boolean
  submitting: boolean
  titleOf: (conceptId: string) => string
  onStageSubmit: (probeId: string, answer: StageAnswer) => void
}

export function TurnView({ turn, learner, sessionId, open, submitting, titleOf, onStageSubmit }: Props) {
  const ask = turn.blocks.find((b) => b.type === 'ask')
  const body = turn.blocks.filter((b) => b.type !== 'ask')
  return (
    <>
      {learner && <LearnerBubble message={learner} />}
      <section className={`socrates-turn ${open ? 'open' : 'past'}`} aria-label="Socrates">
        <div className="voice">
          <h2>Socrates</h2>
          <span className={`mood-dot m-${turn.mood}`}>
            <CircleDot size={10} aria-hidden="true" />
            {MOOD_LABEL[turn.mood]}
          </span>
          <span className="rule" aria-hidden="true" />
        </div>
        {body.map((b, i) => (
          <Block
            key={i}
            block={b}
            sessionId={sessionId}
            probeId={open ? turn.openProbeId : null}
            submitting={submitting}
            onStageSubmit={onStageSubmit}
          />
        ))}
        <BrainDiffPill diff={turn.brainDiff} titleOf={titleOf} />
        {ask && ask.type === 'ask' && <p className={`ask ${open ? '' : 'answered'}`}>{ask.text}</p>}
      </section>
    </>
  )
}

function Block({
  block,
  sessionId,
  probeId,
  submitting,
  onStageSubmit,
}: {
  block: Exclude<TurnBlock, { type: 'ask' }>
  sessionId: string
  probeId: string | null
  submitting: boolean
  onStageSubmit: (probeId: string, answer: StageAnswer) => void
}): ReactNode {
  switch (block.type) {
    case 'progress':
      return (
        <p className={`progress-note ${block.outcome ? `o-${block.outcome}` : ''}`}>
          {block.outcome && <span className="outcome mono">{OUTCOME_LABEL[block.outcome]}</span>}
          {block.text}
        </p>
      )
    case 'explanation':
      return (
        <div className="explanation">
          <p>{block.text}</p>
          {block.reveals && (
            <span className="reveal-tag mono" title="This explanation gives away a key step, so this episode earns no credit">
              <Eye size={11} aria-hidden="true" /> revealed · no credit this episode
            </span>
          )}
        </div>
      )
    case 'stage':
      return (
        <StageHost
          sessionId={sessionId}
          mount={block.mount}
          artifact={block.artifact}
          probeId={probeId}
          readOnly={block.readOnly}
          submitting={submitting}
          onSubmit={(answer) => probeId && onStageSubmit(probeId, answer)}
        />
      )
    case 'skill_map':
      return <SkillMapInline snapshot={block.snapshot} />
  }
}
