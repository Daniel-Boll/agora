import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Check, Copy, KeyRound, Loader2, Plug, Trash2, X } from 'lucide-react'
import {
  ApiError,
  MCP_CLIENTS,
  MCP_SCOPES,
  api,
  type McpClientName,
  type McpGrant,
  type McpIssuedGrant,
  type McpScope,
} from '../api/client.ts'

const SCOPE_NOTE: Record<McpScope, string> = {
  'read:catalog': 'Search approved concepts and aliases',
  'read:progress': 'Earned levels and due bands for chosen subjects',
  'write:signal': 'Report exposure or struggle; never grants credit',
}

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'unavailable'; message: string } | { kind: 'error'; message: string }

function when(v: number | string | null | undefined): string | null {
  if (v === null || v === undefined || v === '') return null
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Per-installation grants for the external MCP server (§6): issue a scoped token, copy it once, mute or revoke.
 * The modal never sees learning commands; a grant can only read the catalog or progress, or log a passive signal.
 */
export function McpGrantsModal({ onClose, subjects }: { onClose: () => void; subjects: Array<{ id: string; title: string }> }) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const [grants, setGrants] = useState<McpGrant[]>([])
  const [client, setClient] = useState<McpClientName>('T3 Code')
  const [label, setLabel] = useState('')
  const [scopes, setScopes] = useState<Set<McpScope>>(() => new Set<McpScope>(['read:catalog']))
  const [chosenSubjects, setChosenSubjects] = useState<Set<string>>(() => new Set())
  const [issuing, setIssuing] = useState(false)
  const [issued, setIssued] = useState<McpIssuedGrant | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setStatus({ kind: 'loading' })
    try {
      setGrants(await api.mcpGrants())
      setStatus({ kind: 'ready' })
    } catch (e) {
      if (e instanceof ApiError && (e.status === 0 || e.status === 404 || e.status === 405 || e.status === 501))
        setStatus({
          kind: 'unavailable',
          message: e.status === 0 ? 'The daemon is not reachable.' : 'This daemon does not expose external MCP grants yet.',
        })
      else setStatus({ kind: 'error', message: e instanceof Error ? e.message : 'Could not load grants' })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    dialogRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const toggle = <T,>(set: Set<T>, value: T): Set<T> => {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next
  }

  const needsSubjects = scopes.has('read:progress')
  const canIssue = scopes.size > 0 && (!needsSubjects || chosenSubjects.size > 0) && !issuing

  const issue = async () => {
    if (!canIssue) return
    setIssuing(true)
    setActionError(null)
    setCopied(false)
    try {
      const result = await api.issueMcpGrant({
        client,
        label: label.trim() || undefined,
        scopes: MCP_SCOPES.filter((s) => scopes.has(s)),
        subjects: needsSubjects ? [...chosenSubjects] : undefined,
      })
      setIssued(result)
      setLabel('')
      await load()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not issue a grant')
    } finally {
      setIssuing(false)
    }
  }

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id)
    setActionError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(null)
      setConfirmRevoke(null)
    }
  }

  const copy = async (text?: string | null) => {
    const value = text ?? issued?.snippet ?? issued?.token
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const live = grants.filter((g) => !g.revokedAt)

  return (
    <div className="scrim" role="presentation" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} tabIndex={-1} className="modal mcp-modal enter" role="dialog" aria-modal="true" aria-labelledby="mcp-title">
        <header className="mcp-head">
          <div>
            <span className="kicker">External agents</span>
            <h2 id="mcp-title">MCP grants</h2>
          </div>
          <button type="button" className="icon-btn ghost" aria-label="Close" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <p className="lede mcp-lede">
          Each coding agent gets its own revocable token. Grants can read the catalog or chosen progress and log passive signals. None can record a
          check, change a level or read your answers.
        </p>

        {status.kind === 'unavailable' ? (
          <div className="mcp-empty" role="status">
            <Plug size={16} aria-hidden="true" />
            <span>{status.message}</span>
          </div>
        ) : (
          <>
            <section className="mcp-issue" aria-labelledby="mcp-issue-title">
              <h3 id="mcp-issue-title" className="kicker">
                Issue a grant
              </h3>
              <div className="segmented sm mcp-clients" role="radiogroup" aria-label="Agent">
                {MCP_CLIENTS.map((c) => (
                  <button type="button" key={c} role="radio" aria-checked={client === c} className={client === c ? 'on' : ''} onClick={() => setClient(c)}>
                    {c}
                  </button>
                ))}
              </div>
              <label className="field">
                <span className="kicker subtle">Label (optional)</span>
                <span className="field-input">
                  <input value={label} maxLength={60} placeholder={`${client} on this machine`} onChange={(e) => setLabel(e.target.value)} />
                </span>
              </label>
              <fieldset className="mcp-scopes">
                <legend className="kicker subtle">Scopes</legend>
                {MCP_SCOPES.map((s) => (
                  <label key={s} className="mcp-check">
                    <input type="checkbox" checked={scopes.has(s)} onChange={() => setScopes((cur) => toggle(cur, s))} />
                    <span className="mono">{s}</span>
                    <span className="subtle">{SCOPE_NOTE[s]}</span>
                  </label>
                ))}
              </fieldset>
              {needsSubjects && (
                <fieldset className="mcp-scopes">
                  <legend className="kicker subtle">Progress subjects</legend>
                  {subjects.length === 0 && <p className="hint">No subjects yet. Start an inquiry first.</p>}
                  {subjects.map((g) => (
                    <label key={g.id} className="mcp-check">
                      <input type="checkbox" checked={chosenSubjects.has(g.id)} onChange={() => setChosenSubjects((cur) => toggle(cur, g.id))} />
                      <span>{g.title}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <button type="button" className="btn primary" disabled={!canIssue} onClick={() => void issue()}>
                {issuing ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <KeyRound size={14} aria-hidden="true" />} Issue token
              </button>
              {issued && (
                <div className="mcp-token" role="status">
                  {issued.token ? (
                    <>
                      <span className="kicker accent">Copy now: shown once</span>
                      <div className="mcp-token-row">
                        <code className="mono">{issued.snippet ?? issued.token}</code>
                        <button type="button" className="btn ghost sm" onClick={() => void copy(issued.snippet ?? issued.token)}>
                          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied ? 'Copied' : issued.snippet ? 'Copy MCP config' : 'Copy'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <span className="hint">Grant issued. The daemon delivers the token out of band.</span>
                  )}
                </div>
              )}
            </section>

            <section className="mcp-list" aria-labelledby="mcp-list-title">
              <h3 id="mcp-list-title" className="kicker">
                Active grants {status.kind === 'ready' && <span className="mono subtle">· {live.length}</span>}
              </h3>
              {status.kind === 'loading' && (
                <p className="hint mono">
                  <Loader2 size={13} className="spin" aria-hidden="true" /> Loading…
                </p>
              )}
              {status.kind === 'error' && <p className="hint warn">{status.message}</p>}
              {status.kind === 'ready' && live.length === 0 && <p className="hint">No agent has access.</p>}
              <ul>
                {live.map((g) => {
                  const created = when(g.createdAt)
                  const used = when(g.lastUsedAt)
                  return (
                    <li key={g.id} className={`mcp-grant ${g.muted ? 'muted' : ''}`}>
                      <div className="mcp-grant-main">
                        <span className="mcp-grant-name">
                          {g.label || g.client || 'Agent'}
                          {g.label && g.client && <span className="subtle"> · {g.client}</span>}
                          {g.muted && <span className="term mono subtle">muted</span>}
                        </span>
                        <span className="mcp-grant-meta mono subtle">
                          {(g.scopes ?? []).join(' ')}
                          {g.tokenHint ? ` · …${g.tokenHint}` : ''}
                          {created ? ` · issued ${created}` : ''}
                          {used ? ` · used ${used}` : ''}
                        </span>
                      </div>
                      <div className="mcp-grant-tools">
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={busy === g.id}
                          aria-pressed={!!g.muted}
                          onClick={() => void act(g.id, () => api.muteMcpGrant(g.id, !g.muted))}
                        >
                          {g.muted ? <Bell size={14} aria-hidden="true" /> : <BellOff size={14} aria-hidden="true" />} {g.muted ? 'Unmute' : 'Mute'}
                        </button>
                        {confirmRevoke === g.id ? (
                          <button type="button" className="btn danger sm" disabled={busy === g.id} onClick={() => void act(g.id, () => api.revokeMcpGrant(g.id))}>
                            <Trash2 size={14} aria-hidden="true" /> Confirm
                          </button>
                        ) : (
                          <button type="button" className="btn ghost sm" disabled={busy === g.id} onClick={() => setConfirmRevoke(g.id)}>
                            <Trash2 size={14} aria-hidden="true" /> Revoke
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
            {actionError && <p className="hint warn">{actionError}</p>}
          </>
        )}
      </div>
    </div>
  )
}
