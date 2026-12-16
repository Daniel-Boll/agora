import { useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import { AgoraMark } from './primitives.tsx'

/** Shown only when loopback bootstrap is disabled (tests, non-dev daemons). */
export function PairingModal({ onPair }: { onPair: (secret: string) => Promise<void> }) {
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="scrim" role="presentation">
      <form
        className="modal enter"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pair-title"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!secret.trim()) return
          setBusy(true)
          setError(null)
          try {
            await onPair(secret.trim())
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Pairing failed')
          } finally {
            setBusy(false)
          }
        }}
      >
        <div className="modal-mark">
          <AgoraMark size={34} />
        </div>
        <h2 id="pair-title">Pair this browser</h2>
        <p className="lede">
          The daemon on this machine asks for its pairing secret. Run <code className="mono">agora pair</code> in a terminal, or copy the secret the
          daemon printed at start-up.
        </p>
        <label className="field">
          <span className="kicker">Pairing secret</span>
          <span className="field-input">
            <KeyRound size={15} aria-hidden="true" />
            <input
              autoFocus
              type="password"
              autoComplete="one-time-code"
              spellCheck={false}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </span>
        </label>
        {error && <p className="hint warn">{error}</p>}
        <button type="submit" className="btn primary wide" disabled={busy || !secret.trim()}>
          {busy && <Loader2 size={15} className="spin" aria-hidden="true" />} Pair
        </button>
      </form>
    </div>
  )
}
