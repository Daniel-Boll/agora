# Agorá Daemon HTTP / OpenAPI / SSE Contract (Phase 1)

Single local daemon (`apps/daemon`, Hono + Zod OpenAPI + SSE) running on `http://127.0.0.1:4190` by default (`PORT` env override). Vite dev server (`apps/web`) proxies `/api` to `http://127.0.0.1:4190`. In production, `apps/daemon` serves `apps/web/dist`.

All shared domain types come from `@agora/contracts`.

---

## Auth & Security (Loopback + CSRF)
- Binds to `127.0.0.1` only.
- Validates `Host` and `Origin` headers (allowlist: `127.0.0.1:*`, `localhost:*`).
- `GET /api/health` → `{ ok: true, version: string, dbPath: string, activeProvider: string }`
- `GET /api/auth/status` → `{ authenticated: boolean, pairingRequired: boolean, csrfToken: string | null }`
- `POST /api/auth/pair` `{ secret: string }` → validates single-use or daemon pairing secret, sets `HttpOnly; SameSite=Strict; Path=/` cookie `agora_session`, returns `{ authenticated: true, csrfToken: string }`.
- `POST /api/auth/bootstrap` → allowed only on loopback when `AGORA_DEV_AUTO_PAIR=1` (default `1` in `pnpm dev`), issues session cookie + `{ authenticated: true, csrfToken: string }` for zero-friction local browser startup while preserving full pairing/CSRF checks in tests and non-dev mode.
- Every mutating `/api/*` `POST`/`DELETE` (except `/api/auth/pair` & `/api/auth/bootstrap`) requires valid `agora_session` cookie + matching `X-Agora-CSRF` header.

---

## Brain & Atlas Endpoints
- `GET /api/brain/overview` →
  ```ts
  {
    graphRevision: number
    dueCount: number
    topics: Array<{ id: string; parent: string | null; title: string }>
    goals: Array<{ id: string; title: string; targetCount: number; metCount: number }>
    sessions: Array<{
      id: string
      goalId: string
      goalTitle: string
      phase: string
      openProbeId: string | null
      turnCount: number
      updatedAt: number
    }>
    activeProvider: string
  }
  ```
- `GET /api/brain/atlas?goalId=<optional>` →
  ```ts
  {
    graphRevision: number
    asOf: number
    activeGoalId: string | null
    goals: Array<{ id: string; title: string; targets: Array<{ conceptId: string; ver: number; level: number }> }>
    topics: Array<{ id: string; parent: string | null; title: string }>
    concepts: Array<{
      id: string
      scope: string
      slug: string
      title: string
      definition: string
      topicIds: string[]
      ver: number
      projection: ConceptProjection // from @agora/contracts
      isGoalTarget: boolean
      targetLevel: number | null
      inFrontier: boolean
    }>
    edges: Array<{ src: string; dst: string; kind: EdgeKind; rationale: string }>
    frontier: {
      targetsMet: boolean
      frontierConceptIds: string[]
      reviewQueueIds: string[]
      repairQueueIds: string[]
    }
  }
  ```
- `GET /api/brain/concepts/:conceptId` →
  ```ts
  {
    concept: { id: string; scope: string; slug: string; title: string; definition: string; ver: number }
    projection: ConceptProjection
    evidence: Array<{
      seq: number
      eventId: string
      atMs: number
      kind: 'check' | 'cue' | 'claim' | 'void'
      outcome?: string
      probeType?: string
      assistance?: string
      summary: string
      voided: boolean
    }>
    analogies: Array<{ conceptId: string; title: string; rationale: string; level: number }>
    prerequisites: Array<{ conceptId: string; title: string; kind: EdgeKind; level: number }>
  }
  ```
- `POST /api/brain/evidence/:eventId/void` `{ reason: string }` → appends `kind='void'` correction, replays projections, returns `{ ok: true, conceptId: string, projection: ConceptProjection }`.
- `GET /api/brain/calibration` → holdout recall calibration over committed, non-voided evidence. Each scored FSRS recall review after an objective's first contributes its pre-review forecast `R` and whether it was recalled. Every metric is `null` and every bin empty until such a review exists.
  ```ts
  {
    asOf: number
    sampleCount: number
    recalled: number
    baselineP: 0.9            // the fixed-interval scheduler's implied recall
    brier: number | null       // mean((R_before - recalled)^2)
    baselineBrier: number | null
    skillDelta: number | null  // baselineBrier - brier; positive beats the baseline
    skillScore: number | null  // 1 - brier / baselineBrier
    ece: number | null
    mce: number | null
    bins: Array<{ index, lower, upper, count, meanPredicted, observedRate, gap, meanElapsedDays }> // 10 bins
  }
  ```

---

## Inquiries & Socratic Sessions
- `GET /api/sessions` → `{ sessions: Array<SessionSummary> }`
- `POST /api/inquiries`
  Request:
  ```ts
  {
    requestId: string
    message: string              // e.g. "Teach me blockchain from first principles" or any topic
    mode?: 'course' | 'explore'  // default 'course'
    targetLevel?: 4 | 5          // default 4
    goalId?: string              // optional: directly launch an existing goal (e.g. blockchain-v1)
    resolutions?: Record<string, { use: string } | 'new'> // if resolving ambiguous_term
  }
  ```
  Response (`200`):
  ```ts
  {
    kind: 'started'
    session: SessionDetail
  } | {
    kind: 'disambiguation'
    ambiguities: Array<{ key: string; term: string; candidates: Array<{ conceptId: string; title: string; definition: string }> }>
  }
  ```
- `GET /api/sessions/:sessionId` → `SessionDetail`:
  ```ts
  {
    id: string
    goalId: string
    goalTitle: string
    sessionRev: number
    phase: string
    mood: SocratesMood
    turns: TurnCommittedEvent[]
    openProbe: PublicProbe | null
    skillMap: SkillMapSnapshot
    focusConceptId: string | null
    learnerMessages: Record<string, { text: string; submittedAt: number; command?: string }> // keyed by requestId
  }
  ```
- `POST /api/sessions/:sessionId/actions`
  Request: `{ probeId: string; mount: string; action: StageAction }`
  Response: `{ ok: true; n: number; atMs: number }`
- `POST /api/sessions/:sessionId/video/unlock` (cookie + CSRF)
  Request: `{ probeId: string; predictionText: string }` or `{ probeId: string; requestId: string }`
  Response: `{ unlocked: true; probeId: string; lockedAt: number; postCheckpointSrc: string; postTranscript?: string }`
  - Public `video-checkpoint` specs never contain `postCheckpointSrc` or `postTranscript` (the contract's strict object refuses them).
  - `predictionText` is recorded as the lock first; the first lock stands and later calls return the same release.
  - `requestId` must name an answer already submitted on that probe, otherwise `409 prediction_not_locked`.
  - `404` when the probe is not in this session or has no checkpoint clip.
- `POST /api/sessions/:sessionId/submissions`
  Request:
  ```ts
  {
    requestId: string
    probeId?: string | null
    text?: string
    stageAnswer?: StageAnswer
    usedHelp?: boolean
    command?: 'show_progress' | 'harder' | 'easier' | 'just_tell_me' | 'save_state' | 'focus_concept' | 'i_dont_recall'
    focusConceptId?: string
  }
  ```
  Response (`200`):
  ```ts
  {
    receipt: { requestId: string; receivedAt: number; status: 'done' }
    turn: TurnCommittedEvent
    skillMap: SkillMapSnapshot
    savedState?: string
  }
  ```
- `GET /api/sessions/:sessionId/events?cursor=<n>` (SSE `text/event-stream`)
  - Supports `Last-Event-ID` header or `cursor` query param.
  - Emits `id: <cursor>\nevent: TurnCommitted\ndata: <JSON TurnCommittedEvent>\n\n` for missed outbox entries and live commits.
  - Emits `event: status\ndata: {"phase":"checking"|"grading"|"committed","requestId":"..."}\n\n` during synchronous assessment.

---

## Stage
- `GET /api/stage/frame/:hash[?mount=<id>&challenge=<32 hex>]` → `text/html` frame document for one verified declarative scene, keyed by the hex part of its `sha256:` manifest hash. Mount it in `<iframe sandbox="allow-scripts">`.
  - Response headers: the scene's strict `Content-Security-Policy` (script pinned by hash, style by a fresh per-response nonce, no network, `frame-ancestors` the requesting loopback app origin), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, a locked-down `Permissions-Policy`, `Cache-Control: no-store`.
  - `mount` and `challenge` are the host's own mount binding, echoed by the frame's `hello`; generated when omitted.
  - `404` for an unknown hash, `400` for a malformed mount or challenge.
- Declarative Stage specs: `{ kind: 'declarative', scene, manifestHash: 'sha256:<hex>', allowedOps: string[] }`. Actions `{ kind: 'declarative', action: { op, data } }` are recorded only when `op` is in `allowedOps`.

---

## Providers & OpenAPI
- `GET /api/providers` → `{ active: string; providers: Array<{ id: string; label: string; available: boolean; caps: ProviderCaps; note?: string }> }`
- `POST /api/providers/select` `{ providerId: string }` → `{ active: string }`
- `GET /api/openapi.json` → OpenAPI 3.1 specification document.
