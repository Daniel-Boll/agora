import { useState } from 'react'
import {
  ArrowUp,
  BarChart3,
  BookmarkCheck,
  ChevronsDown,
  ChevronsUp,
  CircleHelp,
  HandHelping,
  Lightbulb,
  Loader2,
} from 'lucide-react'
import type { Ambiguity, Command, Resolution, SessionSummary } from '../api/types.ts'
import { relativeTime } from '../components/primitives.tsx'

const COMMANDS: Array<{ id: Command; label: string; icon: typeof ArrowUp }> = [
  { id: 'show_progress', label: 'Show progress', icon: BarChart3 },
  { id: 'harder', label: 'Harder', icon: ChevronsUp },
  { id: 'easier', label: 'Easier', icon: ChevronsDown },
  { id: 'just_tell_me', label: 'Just tell me', icon: Lightbulb },
  { id: 'i_dont_recall', label: 'I don’t recall', icon: CircleHelp },
  { id: 'save_state', label: 'Save state', icon: BookmarkCheck },
]

/** The learner's reply: a constructed answer, the command bar and the honesty toggle. */
export function ResponseComposer({
  busy,
  phase,
  placeholder,
  onSend,
  onCommand,
}: {
  busy: boolean
  phase: string | null
  placeholder: string
  onSend: (text: string, usedHelp: boolean) => void
  onCommand: (command: Command, usedHelp: boolean) => void
}) {
  const [text, setText] = useState('')
  const [usedHelp, setUsedHelp] = useState(false)
  const send = () => {
    const t = text.trim()
    if (!t || busy) return
    onSend(t, usedHelp)
    setText('')
    setUsedHelp(false)
  }
  return (
    <div className="composer-wrap">
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <label className="sr-only" htmlFor="reply">
          Reply to Socrates
        </label>
        <textarea
          id="reply"
          value={text}
          rows={3}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="composer-foot">
          <label className={`honesty ${usedHelp ? 'on' : ''}`} title="Answers you had help with are recorded but never earn mastery credit">
            <input type="checkbox" checked={usedHelp} onChange={(e) => setUsedHelp(e.target.checked)} />
            <HandHelping size={14} aria-hidden="true" />I used outside help
          </label>
          <span className="composer-hint mono">{phase ?? '⌘ ↵ to send'}</span>
          <button type="submit" className="send" disabled={busy || !text.trim()} aria-label="Send reply">
            {busy ? <Loader2 size={17} className="spin" aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}
          </button>
        </div>
      </form>
      <div className="command-bar" role="toolbar" aria-label="Session commands">
        {COMMANDS.map((c) => (
          <button type="button" key={c.id} className="cmd-btn" disabled={busy} onClick={() => onCommand(c.id, usedHelp)}>
            <c.icon size={13} aria-hidden="true" />
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Empty state: one featured course and an open field for any subject. */
export function InquiryComposer({
  busy,
  error,
  ambiguities,
  recent,
  blockchainGoalId,
  onStart,
  onResume,
}: {
  busy: boolean
  error: string | null
  ambiguities: Ambiguity[] | null
  recent: SessionSummary[]
  blockchainGoalId: string | null
  onStart: (input: { message: string; targetLevel: 4 | 5; goalId?: string; resolutions?: Record<string, Resolution> }) => void
  onResume: (sessionId: string) => void
}) {
  const [message, setMessage] = useState('')
  const [target, setTarget] = useState<4 | 5>(4)
  const [choices, setChoices] = useState<Record<string, Resolution>>({})
  const [lastMessage, setLastMessage] = useState('')

  const start = (msg: string, goalId?: string) => {
    if (!msg.trim() || busy) return
    setLastMessage(msg.trim())
    onStart({ message: msg.trim(), targetLevel: target, goalId })
  }

  if (ambiguities && ambiguities.length) {
    const ready = ambiguities.every((a) => choices[a.key])
    return (
      <section className="inquiry enter">
        <span className="kicker">Before we begin</span>
        <h1 className="stoa">Which meaning do you intend?</h1>
        <p className="lede">Your Brain already holds concepts with these names. Reuse one so your evidence stays in one place, or start a new one.</p>
        {ambiguities.map((a) => (
          <fieldset key={a.key} className="disambiguation">
            <legend>
              “<b>{a.term}</b>”
            </legend>
            <div className="cand-grid">
              {a.candidates.map((c) => (
                <label key={c.conceptId} className={`cand ${JSON.stringify(choices[a.key]) === JSON.stringify({ use: c.conceptId }) ? 'on' : ''}`}>
                  <input type="radio" name={a.key} onChange={() => setChoices((s) => ({ ...s, [a.key]: { use: c.conceptId } }))} />
                  <span className="cand-title">{c.title}</span>
                  <span className="cand-def">{c.definition}</span>
                </label>
              ))}
              <label className={`cand new ${choices[a.key] === 'new' ? 'on' : ''}`}>
                <input type="radio" name={a.key} onChange={() => setChoices((s) => ({ ...s, [a.key]: 'new' }))} />
                <span className="cand-title">Something new</span>
                <span className="cand-def">Mint a separate concept for this inquiry.</span>
              </label>
            </div>
          </fieldset>
        ))}
        <div className="row-end">
          <button
            type="button"
            className="btn primary"
            disabled={!ready || busy}
            onClick={() => onStart({ message: lastMessage || message, targetLevel: target, resolutions: choices })}
          >
            {busy && <Loader2 size={15} className="spin" aria-hidden="true" />} Continue
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="inquiry enter">
      <span className="kicker">New inquiry</span>
      <h1 className="stoa">What would you like to understand from first principles?</h1>
      <p className="lede">Socrates will ask before he tells. Every level you earn is backed by evidence you can inspect and dispute.</p>

      <button
        type="button"
        className="feature-card"
        disabled={busy}
        onClick={() => start('Teach me blockchain from first principles', blockchainGoalId ?? undefined)}
      >
        <span className="kicker accent">Course · 5 concepts</span>
        <span className="feature-title">Blockchain from First Principles</span>
        <span className="feature-sub">Hash commitments → Merkle proofs → signatures &amp; UTXO → proof-of-work fork choice → build a chain by hand.</span>
        <span className="feature-sims mono">SHA-256 avalanche · Merkle inclusion · double-spend trace · cumulative work · block builder</span>
      </button>

      <form
        className="composer inquiry-composer"
        onSubmit={(e) => {
          e.preventDefault()
          start(message)
        }}
      >
        <label className="sr-only" htmlFor="inquiry">
          Any subject
        </label>
        <textarea
          id="inquiry"
          rows={3}
          value={message}
          placeholder="Or name any subject — “how compilers allocate registers”, “Bayesian updating”, “the Krebs cycle”…"
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              start(message)
            }
          }}
        />
        <div className="composer-foot">
          <div className="segmented" role="radiogroup" aria-label="Target mastery">
            <button type="button" role="radio" aria-checked={target === 4} className={target === 4 ? 'on' : ''} onClick={() => setTarget(4)}>
              <span className="mono">4/5</span> Independent
            </button>
            <button type="button" role="radio" aria-checked={target === 5} className={target === 5 ? 'on' : ''} onClick={() => setTarget(5)}>
              <span className="mono">5/5</span> Full mastery
            </button>
          </div>
          <span className="composer-hint">{target === 4 ? 'Use it unaided.' : 'Teach it and defend edge cases.'}</span>
          <button type="submit" className="send" disabled={busy || !message.trim()} aria-label="Begin inquiry">
            {busy ? <Loader2 size={17} className="spin" aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}
          </button>
        </div>
      </form>
      {error && <p className="hint warn">{error}</p>}

      {recent.length > 0 && (
        <div className="recent">
          <span className="kicker">Resume</span>
          <ul>
            {recent.slice(0, 4).map((s) => (
              <li key={s.id}>
                <button type="button" className="recent-row" onClick={() => onResume(s.id)}>
                  <span>{s.goalTitle}</span>
                  <span className="mono subtle">
                    {s.turnCount} turns · {s.phase} · {relativeTime(s.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
