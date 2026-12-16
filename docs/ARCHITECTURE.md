# Agorá — Finalized System Architecture (v1.0)

> **Co-designed by**: Orchestrator (Gemini 4 Neon) & Co-Architect / Challenger (GPT Astra 6.3)  
> **Implementation target**: Claude Opus 5.5 (core platform) · Aquarium machine (optional Phase 3 Blender 3D Socrates pipeline)  
> **Source specs**: [RFC v0.1](architecture-draft.md) · [Astra Architecture Critique & Verification](astra-architecture-critique.md) · [Design System Spec](design-system-spec.md)

---

## 1. Executive Verdict & Architectural Pillars

Agorá is a **local-first, single-writer Epistemic Brain and Maieutic Socratic Tutor** built as a clean TypeScript monorepo (**Option B** — rejecting a full T3 Code fork while adopting **Anomaly/OpenCode's client-server architecture** and **T3 Code's inline interactive artifact & BYOS provider discipline**).

### Six Non-Negotiable Invariants
1. **Separate Epistemic Claims**: Never overload one status field. Earned `level` (0–5) & `peak`, four cognitive facets (`recall`, `explanation`, `application`, `critique`), nullable FSRS-5 `recall_state`, active `claim_state` (misconceptions), and external exposure `signals` are strictly orthogonal projections computed deterministically via `project(validEvents, graphRevision, policyRegistry, asOf)`.
2. **Evidence-Only Promotion (Zero LLM Self-Grading Credit)**: Every promotion (0→5) requires **two independent passing first submissions** across distinct episodes & task families within 30 days, with ≥1 unprompted **Cold Recall (`C`)** check, zero revealed answers, and zero open critical misconceptions. Counterevidence wins (failed due review demotes 1 step, preserves `peak`, opens a mandatory repair objective).
3. **Graph Inference Routes, Never Grants Credit**: Prerequisite propagation (`hard(A, B)`) produces short-lived (7-day), one-hop diagnostic queue hints (`probe_gap`, `check_assumption`) — never synthetic mastery levels or unlocked credit. Editing an edge cannot invent past performance.
4. **One Authoritative Turn Transaction**: Adjudication affecting the next question runs **synchronously** (`Accept → Assess → Decide → Commit → Deliver → Enrich Later`) inside a single SQLite `BEGIN IMMEDIATE` transaction + outbox cursor. Socrates never streams speculative praise or grades before commit.
5. **Host-Owned Agorá Stage (Inline Interactive Artifacts & Video)**: Inspired by T3's `html_render`, Socrates can embed interactive simulations, declarative diagrams, and checkpoint-gated videos inside turns. **The host owns the challenge, prediction lock, and server-side grader**; sandboxed frames (`sandbox="allow-scripts"`, strict SHA-256 CSP, cookie-free origin, `MessageChannel` with 128-bit challenge) emit bounded semantic actions (`window.agora.emit(...)`) and can never forge `"pass"`.
6. **External MCP Epistemic Firewall**: External agents (T3 Code, Claude Code, Codex, Antigravity) connect over a scoped local stdio shim (`read:catalog`, `read:progress`, `write:signal`). Privileged learning mutations (`record_check`, `void`, `edit_graph`, `resolve_misconception`) do not exist on the external MCP surface. Passive signals are coalesced (1/principal/topic/kind/UTC day) and can never touch levels, peaks, or FSRS clocks.

---

## 2. System Topology (OpenCode Client/Server Pattern + Clean Monorepo)

Adopting **Anomaly's OpenCode** client/server architecture gives Agorá a clean, multi-client foundation (web first, CLI/desktop/mobile later) without inheriting T3 Code's git-worktree/PR IDE complexity:

```text
agora/
├── apps/
│   ├── daemon/                 # Local Node/Bun Hono + OpenAPI (Zod) + SSE Control Plane
│   │   ├── routes/             # Typed REST commands (idempotent requestId) & SSE outbox stream
│   │   ├── auth/               # Loopback bind, pairing secret -> HttpOnly cookie, Host/Origin checks
│   │   └── workers/            # Single-writer turn queue + background enrichment/preflight queue
│   ├── web/                    # React + TypeScript SPA served by daemon (Athenian Marble / Dark)
│   │   ├── symposium/          # 66ch Socratic dialogue, Dithered Socrates canvas, Epistemic Lens
│   │   ├── atlas/              # Interactive DAG Brain Atlas, FSRS decay, misconceptions, frontier
│   │   └── stage-host/         # Native pedagogical widgets + sandboxed iframe MessageChannel host
│   └── stage-frame/            # Cookie-free sandbox bootstrap origin (SHA-256 hashed, CSP locked)
├── packages/
│   ├── contracts/              # Shared Zod schemas, OpenAPI spec, auto-generated @agora/sdk client
│   ├── brain-core/             # Pure deterministic Epistemic Engine (FSRS-5, gates, DAG, replay)
│   ├── tutor-engine/           # Socratic state machine, rubric compiler, 1,440-token context budget
│   ├── provider-runtime/       # Narrow TutorProvider interface (Codex app-server, Claude CLI, ACP, OpenCode SDK)
│   ├── stage-runtime/          # Declarative spec compiler, preflight headless verifier, reference graders
│   └── brain-mcp/              # Scoped stdio shim forwarding restricted RPCs to daemon socket
└── domains/
    └── blockchain-v1/          # Phase 1 flagship interactive domain: Blockchain from First Principles + 40-case benchmark
```

### Why Hono + OpenAPI + Typed SDK + SSE (from Anomaly / OpenCode)?
- **Typed Commands + Cursor-Resumable SSE**: State mutations (learner answers, stage actions, grade disputes, ontology approvals) go over idempotent HTTP `POST` with `requestId` and CSRF/Origin validation. Real-time updates (`TurnCommitted`, `BrainDiff`, `Status`, `StageReady`) stream over **SSE** keyed by the SQLite `outbox.cursor` (`Last-Event-ID`), giving effortless reconnect & atomic client replay.
- **Auto-Generated `@agora/sdk`**: Any future desktop wrapper (Tauri/Electron), CLI, or mobile companion shares the exact OpenAPI contract.
- **Clean Auth Boundary**: Loopback bind (`127.0.0.1`), single-use pairing secret → host-only `HttpOnly; SameSite=Strict` cookie for browser, separate per-installation socket credentials for external MCP shims.

---

## 3. Epistemic Brain Core (`packages/brain-core`)

Full DDL, constraints, recursive CTE cycle checks, and replay semantics are pinned in [astra-architecture-critique.md §1–§2](astra-architecture-critique.md) (validated in-memory against SQLite with 11 invalid-write rejection checks).

### 3.1 Bounded FSRS-5 Recall Scheduler (`agora-fsrs5-day-v1`)
- **One explicit recall item per atomic concept version** (never pooling unrelated tasks or video views).
- Correct **FSRS-5 forgetting curve**: $R(t, S) = \left(1 + \frac{19}{81}\cdot\frac{t}{S}\right)^{-0.5}$ with pinned 19 upstream parameters (`w[0..18]`), integer whole-day elapsed $t$, desired retention $r = 0.90$, clamped interval $1..365$ days.
- Eligible at most once per rolling 24h on a cold, unassisted retrieval (`1 Again`, `2 Hard`, `3 Good` default, `4 Easy` only on explicit effortless signal).
- `due = now >= dueAt`; `stale = previouslyRecalled && R(now) < 0.80` (surfaces review without silently lowering earned level).

### 3.2 Mastery Promotion & Counterevidence Rules
- **0 → 1** (*heard of it*): Unaided identifying feature + distinguish from plausible neighbor.
- **1 → 2** (*follows*): Cold recall `C` + correct explanation/trace/guided prediction with explicit reason.
- **2 → 3** (*can do with help*): `C` + completed application on a different case (at most scaffolded) with observable/checked work.
- **3 → 4** (*independent*): Two unaided witnesses (`C` + novel application/transfer), trusted output check if executable, **zero open critical misconceptions**.
- **4 → 5** (*can teach & defend*): Already active 4 + two fresh unaided post-4 tasks: a strong adversarial edge-case defense AND a strong teach-back (≥1 includes `C`), zero open critical misconceptions.
- **Cold Recall `C`**: Constructed response, no options/scaffolding/visible solution, first submission of episode; after any related teaching/cue, requires either a different task family after 3 unrelated graded episodes OR a fresh unseen instance after 24h.
- **Chat-First Dynamic Exploration (Day 1)**: Learners start by chatting with Socrates about *any* topic (e.g., *"I want to understand blockchain intuitively and build one by hand"*). Socrates crystallizes a live 4–10 subskill DAG + Learning Goal right in chat (`socratic-tutor` session start), lets the learner steer or override it, runs a 3–5 question diagnostic, and materializes those nodes into the persistent Brain Atlas. Dynamic concepts obey the exact same strict evidence, cold-recall, and FSRS-5 rules; curated domains additionally supply native interactive Stage widgets and server-side reference graders.
- **Ontology Hygiene**: Concepts are defined by **assessable capabilities** (observable verb + object + validity boundary + ≥2 distinct task families). Chat-minted concepts check aliases/FTS first to avoid duplicates and support fully reversible, replay-verified **merge** and **split** migrations.

---

## 4. Turn Transaction & Provider Runtime

### 4.1 Synchronous Turn Lifecycle (`Accept → Assess → Decide → Commit → Deliver → Enrich`)
1. **Accept**: Authenticate, check `session_rev` & `openProbe`, freeze input + visible aid + Stage action prefix + UTC receipt time in `submission (status='pending')`. Return receipt (<150ms p95).
2. **Assess**: Run deterministic server-side validator first. For open reasoning, send a strict **1,440-token changing-context brief** (frozen rubric, validator receipt, legal moves — *never* desired level or private history) to the isolated `TutorProvider` requesting a strict `AssessmentProposal` JSON schema with UTF-8 evidence spans.
3. **Decide**: Validate every clause ID, byte offset, and receipt; run pure `brain-core` reducer; choose one legal move (`Ask` terminal template — strictly 1 question at a time, 0 flattery, 2nd-miss 3-sentence cap + tainted episode, devil's advocate every 3rd unaided pass, spaced interleave every 4th episode).
4. **Commit**: Single SQLite `BEGIN IMMEDIATE` appends `evidence_event`, updates `skill_state` / `recall_state` / `claim_state`, closes old probe, opens at most one new probe, bumps `session_rev`, writes `outbox`.
5. **Deliver**: Publish `TurnCommitted{cursor, sessionRev, requestId, blocks, brainDiff, openProbeId}` via SSE.
6. **Enrich Later**: Async concept proposals, analogy indexing, optional audit, next-probe drafts, or media renders — never amending already-delivered turns or awarding silent credit.

### 4.2 BYOS Provider Adapters (`packages/provider-runtime`)
Narrow `TutorProvider` interface (`probe`, `open`, `run`, `close`) with explicit capability negotiation (`instructions`, `structured`, `resume`, `cancellation`, `toolIsolation`, `mcp`):
1. **Phase 1 — Codex (`app-server` stdio)**: Native `outputSchema` per turn, isolated workspace, denied tool execution, clean grading context.
2. **Phase 2 — Claude Code CLI & ACP (`--tools ""`, `--strict-mcp-config`, `--json-schema`, `--output-format stream-json`) + Optional `@opencode-ai/sdk` driver**: Only enabled for grading after passing the same tool-isolation & cancellation conformance suite.
3. **Account Boundary**: Always invoke user-installed, user-authenticated binaries cleanly; never scrape OAuth caches or silently switch billing modes.

---

## 5. Agorá Stage (Inline Interactive Components, Visuals & Video)

| Tier | Medium | Containment & Grading |
|---|---|---|
| **Tier 1 (Phase 1)** | Typed Native Pedagogical Widgets (**Blockchain Hash-Chain Avalanche**, **Merkle Tree Inclusion & Tamper**, **Fork-Choice / Reorg Simulator**, **Build-by-Hand Block Validator**, plus general Ordering, Prediction & Skill Map) | First-class React components with keyboard + text fallback; server recomputes ground truth from private seed + validated action prefix. |
| **Tier 2 (Phase 2)** | Generative Declarative Scenes (bounded SVG/Canvas/layout JSON compiled into sandboxed HTML) | Dedicated cookie-free origin, `<iframe sandbox="allow-scripts">`, strict SHA-256 CSP (`default-src 'none'`), per-mount 128-bit challenge + `MessageChannel`, host-synced theme tokens, clamped `ResizeObserver`, headless preflight verification (360px/960px, light/dark, keyboard, reduced-motion). |
| **Tier 3 (Phase 2–3)** | Scrubbable Traces & Checkpoint-Gated Video (Remotion, Manim, Blender on **Aquarium**) | Native `<video>` outside sandbox with captions & lazy loading; graded clips are split server-side at checkpoints so solutions are never exposed in client buffers. |

---

## 6. Design System & Dithered Socrates Identity

Specified in [design-system-spec.md](design-system-spec.md) and validated across three interactive prototypes:
- **Themes**: Semantic `:root` / `[data-theme="dark"]` tokens — **Athenian Marble** (`#f6f4ed` ground, `#292b26` ink, `#a74527` terracotta, `#396c5a` patina) and **Nocturnal Symposium** (`#191d1b` ground, `#f3eedf` ink, `#fa9f78` terracotta, `#95ceaf` patina).
- **Editorial Craft** (from Caleb Wu + Will Newton references): `Newsreader` serif headings, `Inter` sans UI (`<= 66ch` measure, `150%` leading), `JetBrains Mono` tabular telemetry (`4/5`, `S: 14.2d`, `R: 84%`), Lue Studio multi-layered shadows, progressive disclosure (Lens & DialKit controls closed by default).
- **Dithered Socrates**: Procedural 420×450 sculptural depth-normal bust quantized live via Atkinson / Bayer / Stipple dithering, responding smoothly to committed cognitive states (`Contemplative`, `Probing`, `Skeptical`, `Breakthrough`) with reduced-motion support. In Phase 3, optionally fed real normal/depth/AO renders generated in **Blender on Aquarium** (`environmentId: 193cb5c2-0531-4679-bea6-99ca34365eac`) — never blocking local lessons.

---

## 7. Phased Implementation Plan (for Claude Opus 5.5)

| Phase | Scope | Exit Gate |
|---|---|---|
| **Phase 1 · Trustworthy Vertical Slice** | Monorepo scaffold (`apps/daemon` Hono+OpenAPI+SSE, `apps/web`, `packages/contracts`, `packages/brain-core`, `packages/tutor-engine`, `packages/provider-runtime`), complete SQLite WAL DDL + replay, FSRS-5 golden vectors, **chat-first dynamic topic crystallization** (explore any subject immediately), flagship **Blockchain from First Principles** interactive domain (`domains/blockchain-v1`: Hash Commitments, Merkle Trees, Signatures & Double-Spend/UTXO, Fork Choice / PoW Reorgs + Build-by-Hand Minimal Chain), Codex `app-server` + replay adapter, Symposium UI + Dithered Socrates canvas + native Blockchain Stage widgets + Epistemic Lens + Brain Atlas. | All 13 release-blocking fixtures pass; Blockchain domain benchmark achieves 0 unsupported promotions; chat-first dynamic topic + Blockchain novice/expert + lapse + recovery + dispute + restart/replay end-to-end demo succeeds. |
| **Phase 2 · Growing Brain, Generative Stage & External MCP** | Curated concept proposals, reversible merge/split migrations, cross-course scheduling, scoped `brain-mcp` stdio shim (after adversarial permission/rate-limit tests), Tier 2 declarative Stage compiler + isolated headless preflight, checkpoint-gated `<video>`, Claude Code CLI + ACP + `@opencode-ai/sdk` adapters. | Seamless multi-course learning with zero duplicate clocks; ontology merge/split undo works; external MCP spam cannot alter mastery; Stage offline fallback preserves learner attempt. |
| **Phase 3 · Calibration, Media Pipelines & Aquarium 3D** | Holdout recall Brier-score calibration, embeddings (only if lexical alias miss rate justifies it), remote authenticated Streamable HTTP MCP + browser pairing, Remotion/Manim parameterized renders, and **Aquarium Blender** Socrates bust depth/normal/AO pipeline. | Measured calibration gain over baseline; remote revocation & backup/restore verified; Aquarium assets enhance portrait with zero runtime dependency. |
