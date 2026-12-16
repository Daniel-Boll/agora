# Agorá — Complete System Architecture

> **Agorá** is a local-first **Epistemic Brain** and **Maieutic Socratic Tutor** platform. It models what a learner genuinely understands, tracks forgetting with FSRS-5, enforces strict evidence-backed mastery gates in code, lets Socrates embed interactive cryptographic/visual simulations inside dialogue turns, exposes a firewalled MCP surface for external coding agents, and renders a live Atkinson/Bayer-dithered 3D sculpture of Socrates driven by committed cognitive state.

This document is the complete, code-accurate architectural reference for the implemented repository (10 workspace packages, 24 SQLite tables, 673 automated tests across 31 test files).

---

## Table of Contents

1. [Product Thesis & Six Architectural Invariants](#1-product-thesis--six-architectural-invariants)
2. [Monorepo Topology & Package Dependency Graph](#2-monorepo-topology--package-dependency-graph)
3. [Epistemic Brain Core (`@agora/brain-core`)](#3-epistemic-brain-core-agorabrain-core)
4. [Persistence Contract & SQLite WAL Schema](#4-persistence-contract--sqlite-wal-schema)
5. [Ontology Hygiene & Chat-First Dynamic Inquiry](#5-ontology-hygiene--chat-first-dynamic-inquiry)
6. [Flagship Domain Pack: Blockchain from First Principles (`@agora/domain-blockchain`)](#6-flagship-domain-pack-blockchain-from-first-principles-agoradomain-blockchain)
7. [Socratic Tutor Engine (`@agora/tutor-engine`) & Turn Transaction](#7-socratic-tutor-engine-agoratutor-engine--turn-transaction)
8. [BYOS Provider Runtime (`@agora/provider-runtime`)](#8-byos-provider-runtime-agoraprovider-runtime)
9. [Local Control-Plane Daemon (`@agora/daemon`)](#9-local-control-plane-daemon-agoradaemon)
10. [Agorá Stage (`@agora/stage-runtime` + Web Host) & Recall Calibration](#10-agorá-stage-agorastage-runtime--web-host--recall-calibration)
11. [External MCP Epistemic Firewall (`@agora/brain-mcp`)](#11-external-mcp-epistemic-firewall-agorabrain-mcp)
12. [Web Client (`@agora/web`), Design System & 3D Socrates Pipeline](#12-web-client-agoraweb-design-system--3d-socrates-pipeline)
13. [Security Model & Threat Boundaries](#13-security-model--threat-boundaries)
14. [Verification & Test Matrix](#14-verification--test-matrix)
15. [Runtime Configuration & Operations](#15-runtime-configuration--operations)
16. [Design Provenance & Extension Points](#16-design-provenance--extension-points)

---

## 1. Product Thesis & Six Architectural Invariants

Most AI learning assistants suffer from two structural failures:
1. **Amnesia and sycophancy**: Every conversation starts fresh, praises vague answers, gives away solutions prematurely, and mistakes conversational agreement for mastery.
2. **Shallow knowledge state**: Flat tags (`blockchain: 70%`) conflate passive exposure with verified mastery, ignore forgetting curves, omit prerequisite structure, and forget recurring misconceptions.

Agorá solves both by placing an **event-sourced, deterministic Epistemic Engine** underneath a **chat-first Socratic tutor** and a **host-owned interactive Stage**.

### The Six Non-Negotiable Invariants

| # | Invariant | Architectural Mechanism |
|---|---|---|
| 1 | **Separate epistemic claims** | Earned `level` (0–5) & `peak`, four cognitive facets (`recall`, `explanation`, `application`, `critique`), nullable FSRS-5 `recall_state`, active misconceptions (`claim_state`), external exposures (`signal`), and routing hints are strictly orthogonal projections from `project(validEvents, graphRevision, policyRegistry, asOf)`. |
| 2 | **Evidence-only promotion** | No LLM can directly set a mastery level. Promotion requires **two independent passing first submissions** across distinct episodes and task families within 30 days, with ≥1 unprompted **Cold Recall (`C`)** check, zero revealed answers, and zero open critical misconceptions. Counterevidence demotes immediately while preserving `peak`. |
| 3 | **Graph inference routes, never grants credit** | Hard prerequisite edges (`hard(A, B)`) emit short-lived (7-day), one-hop diagnostic queue hints (`probe_gap`, `check_assumption`). Editing an edge can never fabricate historical mastery or unlock credit. |
| 4 | **One authoritative turn transaction** | Every turn affecting the next question runs synchronously (`Accept → Assess → Decide → Commit → Deliver`) inside a single SQLite `BEGIN IMMEDIATE` transaction and `outbox` cursor. Socrates never streams speculative praise or grades before commit. |
| 5 | **Host-owned Agorá Stage** | Inline interactive simulations, declarative diagrams, and checkpoint-gated videos cannot self-grade. The daemon owns the seed, prediction lock, and reference grader; sandboxed frames emit only bounded semantic actions (never `pass`). |
| 6 | **External MCP Epistemic Firewall** | External coding agents (T3 Code, Claude Code, Codex, Antigravity) connect over a `0600` local Unix socket through a fail-closed stdio shim with revocable scoped tokens (`read:catalog`, `read:progress`, rate-limited/coalesced `write:signal`). Privileged mastery-mutation RPCs do not exist on MCP. |

---

## 2. Monorepo Topology & Package Dependency Graph

Agorá is a **pnpm TypeScript ESM monorepo** targeting **Node ≥ 24** (verified on Node `26.13.0`), taking advantage of Node's built-in `node:sqlite` (`DatabaseSync`) and native TypeScript execution for zero native C++ addon builds.

```mermaid
flowchart TB
  subgraph Clients["Client & Sandbox Surfaces"]
    Web["apps/web (@agora/web)<br/>React 19 · Vite · Athenian Marble / Nocturnal Dark"]
    StageFrame["Sandboxed Stage Frame<br/>SHA-256 CSP · MessageChannel · ResizeObserver"]
    ExtAgents["External Agents<br/>T3 Code · Claude Code · Codex · Antigravity"]
  end

  subgraph Bridge["MCP Epistemic Firewall"]
    Mcp["packages/brain-mcp (@agora/brain-mcp)<br/>Scoped stdio shim · zero SQLite imports"]
  end

  subgraph ControlPlane["Local Control Plane (127.0.0.1:4190)"]
    Daemon["apps/daemon (@agora/daemon)<br/>Hono · OpenAPI 3.1 · SSE Outbox · 0600 Unix Socket"]
    Tutor["packages/tutor-engine (@agora/tutor-engine)<br/>Socratic State Machine · 1,440-Token Brief"]
    StageRT["packages/stage-runtime (@agora/stage-runtime)<br/>Declarative Compiler · Video Gate · Brier Calibration"]
  end

  subgraph Core["Deterministic Core & BYOS Runtime"]
    Brain["packages/brain-core (@agora/brain-core)<br/>SQLite WAL · FSRS-5 · Promotion Gates · DAG · Ontology"]
    Blockchain["domains/blockchain-v1 (@agora/domain-blockchain)<br/>5 Atomic Concepts · 10 Stage Families · SHA-256 Graders"]
    Providers["packages/provider-runtime (@agora/provider-runtime)<br/>Replay · Codex app-server · Claude CLI"]
    Contracts["packages/contracts (@agora/contracts)<br/>Strict Zod Schemas & Shared Wire Types"]
  end

  Web -->|REST + CSRF + SSE Last-Event-ID| Daemon
  StageFrame <-->|128-bit Challenge + MessageChannel| Web
  ExtAgents <-->|MCP stdio| Mcp
  Mcp -->|0600 Unix Socket + Revocable Token| Daemon

  Daemon --> Tutor
  Daemon --> StageRT
  Daemon --> Brain
  Daemon --> Blockchain
  Daemon --> Providers

  Tutor --> Brain
  Tutor --> Blockchain
  Tutor --> Providers
  StageRT --> Contracts
  Brain --> Contracts
  Blockchain --> Contracts
  Providers --> Contracts
  Mcp --> Contracts
  Web -.->|types only| Contracts
```

### Workspace Layout

```text
agora/
├── apps/
│   ├── daemon/                 # @agora/daemon — Hono HTTP/OpenAPI/SSE server, auth, Unix socket MCP bridge
│   └── web/                    # @agora/web — React 19 SPA, Symposium, Dithered 3D Socrates, Stage Host, Brain Atlas
├── packages/
│   ├── contracts/              # @agora/contracts — Strict Zod schemas & types shared across all layers
│   ├── brain-core/             # @agora/brain-core — SQLite WAL store, pure FSRS-5, projector, ontology, scheduler
│   ├── tutor-engine/           # @agora/tutor-engine — Turn transaction orchestrator, rubric brief, Socratic rules
│   ├── provider-runtime/       # @agora/provider-runtime — Narrow TutorProvider interface (Replay, Codex, Claude)
│   ├── stage-runtime/          # @agora/stage-runtime — Tier 2 CSP compiler, Tier 3 video gate, Brier calibration
│   └── brain-mcp/              # @agora/brain-mcp — Fail-closed stdio MCP server forwarding to daemon socket
├── domains/
│   └── blockchain-v1/          # @agora/domain-blockchain — Flagship Blockchain from First Principles domain pack
└── docs/                       # RFC, Astra critique, API contract, design system spec, interactive mocks & Paper exports
```

---

## 3. Epistemic Brain Core (`@agora/brain-core`)

`packages/brain-core` is the pure, deterministic heart of Agorá. It contains zero UI code and zero LLM calls. All epistemic projections are computed via:

```ts
project(validEvents, graphRevision, policyRegistry, asOf)
```

where the clock (`asOf`) is injected explicitly and `policyRegistry` resolves each historical event's pinned policy ID to its original reducer. Replaying the ledger offline with every model disabled reproduces identical mastery levels, peaks, FSRS clocks, misconceptions, and diagnostic queues.

### 3.1 Independent Epistemic Claims

Each `(conceptId, ver)` projection exposes strictly separated fields (defined in `packages/contracts/src/projection.ts` and computed in `packages/brain-core/src/projector.ts`):

- **Earned mastery**: `level` (`0..5`), `peak` (`level..5`), `assessed` (`boolean`), qualifying `witnesses` (`eventId[]`), `lastDirectCheckAt`, and transparent **support** counts (independent checks, cold recalls, latest check date) instead of uncalibrated Bayesian confidence intervals.
- **Four cognitive facets**: `recall`, `explanation`, `application`, `critique` — each tracks `attempts`, `passes`, `lastOutcome`, `lastAssistance`, and `lastAt` independently so `"critique untested"` is visibly distinct from `"critique failed"`.
- **Nullable recall item**: `recallState` (`s`, `d`, `lastMs`, `dueMs`, `lapses`, `retrievability`, `due`, `stale`, `profile`) plus `recallReady` (whether a new retrieval currently satisfies cold-recall spacing). Watching a clip or passing a non-recall transfer task never initializes or resets `recallState`.
- **Misconceptions (`claims`)**: Lifecycle `suspected → active → challenged → resolved` with `critical` flag, occurrence count, and causal event IDs.
- **Repair objectives (`repairs`)**: Set of failed capabilities opened by counterevidence that must pass direct unaided retests before level recovery.
- **One-hop routing hints (`hints`)**: Ephemeral 7-day suggestions (`probe_gap`, `check_assumption`) derived from direct evidence against the current graph revision.

### 3.2 Probes, Episodes, Assistance & Cold Recall (`C`)

Every check starts as an immutable `probe` issued by the daemon before the learner sees the question:

- **One observation per submission**: A learner submits once against a live probe; a response may satisfy multiple facets, yet counts as one check. Final integrative problems carry `courseOnly: true` and are excluded from per-concept level reducers.
- **Episode & family independence**: Retries, narrower contradiction probes, reworded prompts, or new numeric seeds in the same reasoning pattern inherit the root `episode` and reviewed `family_id`. A new chat tab, provider switch, or artifact mount never grants independence.
- **Observable assistance**: `none` (unaided), `scaffold` (structure without revealing the target claim), `revealed` (key step, worked solution, visible Stage playback before prediction, or `"just tell me"`). Any reveal taints the remainder of that episode. Learners can also self-report `"I used outside help"` (`usedHelp: true`) or void a past check.
- **Cold Recall (`C`)**: Requires a constructed response (no multiple-choice options, no visible solution, no scaffolding, first submission of the episode). Eligible on a genuinely cold first encounter; after any related teaching, answer, or cue, requires either:
  1. A different task family after **3 intervening graded episodes** on unrelated concepts (excluding the target, one-hop hard neighbors, and tasks tagged as revealing the target), **or**
  2. A fresh unseen instance after **24 elapsed hours**.

### 3.3 Strict 0–5 Promotion Gates & Counterevidence (`src/gates.ts`)

At the time of a candidate promotion on `(conceptId, ver)`, the reducer considers passing first submissions within the **preceding 30 days** after the most recent failed review or confirmed critical contradiction. Every promotion requires **two witnesses** from distinct episodes, distinct task families, and distinct submissions, neither revealed, with **at least one satisfying `C`**:

| Target Level | Meaning | Required Evidence Across the Two Witnesses |
|---|---|---|
| **0 → 1** | Heard of it | Unaided identifying feature retrieval + distinguishing the idea from a plausible neighbor (either order). |
| **1 → 2** | Can follow along | Cold recall `C` + correct explanation, trace, or guided prediction with an explicit reason. |
| **2 → 3** | Can do with help | `C` + completed application on a different case (at most `scaffold`), with observable work or checked output. |
| **3 → 4** | Independent | Both unaided: one `C` and one novel application/transfer showing mechanism + consequence, trusted output check if executable, **zero open critical misconceptions**. |
| **4 → 5** | Can teach & defend | Already at active `4` + two fresh unaided post-4 tasks: a `strong_pass` adversarial edge-case defense AND a `strong_pass` teach-back (naming rule, mechanism, original example, validity boundary), ≥1 includes `C`, **zero open critical misconceptions**. |

The engine evaluates the **highest satisfied gate first** (so an expert demonstrating mechanism + unfamiliar checked application can jump directly to `4` without artificial rung-by-rung exams, while repeating a definition twice earns nothing).

**Counterevidence wins**:
- A failed or incomplete unaided **review** of an already-earned capability lowers `level = max(0, level - 1)` once per review episode, preserves `peak`, clears pending promotion witnesses, and opens a mandatory repair objective.
- Recovery requires both a direct unaided retest of every open repair objective and a fresh qualifying two-witness pair after the failure.
- Confirming a critical misconception (via a trusted task's discriminating error code or two separate unaided episodes asserting the same false claim) immediately blocks levels 4, 5, and goal completion, marks an existing high level contested, and requires an unaided counterexample task with valid explanation to resolve.

### 3.4 Bounded FSRS-5 Recall Scheduler (`src/fsrs.ts`)

Agorá implements the versioned profile **`agora-fsrs5-day-v1`** over **one explicit recall objective per concept version**, using the exact FSRS-5 forgetting curve (inherited from FSRS-4.5) and 19 pinned upstream weights:

```text
w = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604,
     0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605,
     2.2698, 0.2315, 2.9898, 0.51655, 0.6621]

F = 19 / 81,   r = 0.90,   day = 86_400_000 ms
D0(g) = clamp(w[4] - exp(w[5] * (g - 1)) + 1, 1, 10)

First cold attempt (G in 1..4):
  S' = w[G - 1],   D' = D0(G),   lapses = 0

Subsequent due attempt (t = floor((receivedAt - lastReviewAt) / day)):
  R  = (1 + F * t / S)^(-0.5)                              // pre-review retrievability
  d  = D - w[6] * (G - 3) * (10 - D) / 9
  D' = clamp(w[7] * D0(4) + (1 - w[7]) * d, 1, 10)
  if G == 1 (Again):
    S' = min(S, w[11] * D^(-w[12]) * ((S + 1)^w[13] - 1) * exp(w[14] * (1 - R)))
    lapses += 1
  else (Hard=2, Good=3, Easy=4):
    m  = (G == 2 ? w[15] : G == 4 ? w[16] : 1)
    S' = S * (1 + exp(w[8]) * (11 - D) * S^(-w[9]) * expm1(w[10] * (1 - R)) * m)

S' = max(0.01, S')
intervalDays = clamp(floor(S' / F * (r^(-2) - 1) + 0.5), 1, 365)
dueAt = receivedAt + intervalDays * day
```

- **Eligibility**: At most once per rolling 24 hours per item, cold & unassisted only. Same-day remediation stays in teaching state without mutating `S` or `D`.
- **Ratings**: `1 Again` (missing/wrong/`I don't know`), `2 Hard` (correct with self-correction or reported difficulty), `3 Good` (default complete recall), `4 Easy` (first-try + explicit effortless signal).
- **Flags**: `due = now >= dueAt`; `stale = previouslyRecalled && R(now) < 0.80`. Neither flag silently lowers `level`.
- **Golden fixture verified in `fsrs.test.ts`**: First `Good` → `S = 3.173d`, `D ≈ 5.282434`, due in `3` days; 3 days later `R ≈ 0.904698`; `Again` → `S ≈ 1.055561`, `D ≈ 6.796933`, interval `1d`; `Good` instead → `S ≈ 10.738926`, interval `11d` (asserted to `1e-6`).

### 3.5 Graph Rules, Cycle Rejection & Frontier Planning (`src/graph.ts`, `src/scheduler.ts`)

- **Edge kinds**: `hard` (acyclic prerequisite required for assessment), `soft` (recommended preparation), `refines` (deeper model with validity boundary), `analogy` (cross-domain structural bridge with breaking point), `contrast` (symmetric commonly confused pair).
- **Cycle rejection**: Inside `BEGIN IMMEDIATE`, adding `hard(A, B)` executes a recursive CTE checking whether `B` already reaches `A` through `hard` edges; bulk edits additionally run Kahn's topological sort before committing and return the witness cycle on rejection.
- **One-hop non-credit hints**:
  - `B` fails an unaided check with a missed clause requiring unready `A` → adds `probe_gap(A, B)` (7-day expiry).
  - `B` reaches `4+` while required `A` is unassessed → adds `check_assumption(A, B)` (dashed prompt, zero synthetic score).
  - `A` becomes `ready` (`level >= 3`, no open critical claim, no unresolved repair, fresh) → re-evaluates direct children `B` for the frontier.
- **Placement & teaching scheduler**: Placement probes `easy → medium → hard` bands choosing the untested node with the widest distinct hard-edge coverage; teaching prioritizes open repairs → eligible spaced reviews → frontier tasks ordered by newly unblocked direct children.

---

## 4. Persistence Contract & SQLite WAL Schema

One single-writer local daemon owns writes to SQLite (`~/.agora/brain.sqlite`, `chmod 0600`). Every connection enables:

```sql
PRAGMA busy_timeout = 2500;
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;
PRAGMA journal_mode = WAL;
```

Enabling `recursive_triggers = ON` ensures the append-only triggers also reject `INSERT OR REPLACE` against `evidence_event`.

### 24 STRICT Tables + FTS5

| Subsystem | Tables (`packages/brain-core/src/db/schema.ts` & `apps/daemon/src/stage-store.ts`) | Role & Key Constraints |
|---|---|---|
| **Ontology & Graph (9)** | `graph_change`, `topic`, `concept`, `assessment`, `membership`, `term`, `concept_search` (`FTS5`), `edge`, `proposal` | Immutable `assessment(concept_id, ver)` contracts; redirect integrity `CHECK((status='merged')=(redirect IS NOT NULL))`; canonical undirected ordering for `analogy`/`contrast` (`src < dst`); deduplicated `pending_proposal` partial unique index. |
| **Sessions & Probes (4)** | `goal`, `target`, `session`, `probe` | `one_open_probe` partial unique index guarantees at most one open probe per session (`WHERE closed_ms IS NULL`); `probe` freezes `graph_rev`, `family`, `episode`, and `spec_json`. |
| **Append-Only Ledger (2)** | `submission`, `evidence_event` | `evidence_no_update` and `evidence_no_delete` triggers enforce append-only immutability; `valid_void` trigger guarantees corrections target an existing non-void event on the same `(concept_id, ver)`; compound foreign keys tie `(submission_id, probe_id)` and `(probe_id, concept_id, ver)`. |
| **Materialized Projections (3)** | `skill_state`, `recall_state`, `claim_state` | Disposable projections recomputable from `evidence_event` via `refreshState`; `due_queue` index on `recall_state(due_ms, concept_id, ver)`; partial index `open_claims` on unresolved claims. |
| **Delivery & Stage (5)** | `outbox`, `artifact`, `stage_action`, `stage_frame`, `video_checkpoint`, `video_unlock` | `outbox` provides atomic monotonic `cursor` for SSE replay & idempotent `request_id` responses; `stage_action` records bounded semantic actions per `(probe_id, mount, n)`; `stage_frame` caches verified Tier 2 scenes by SHA-256; `video_checkpoint`/`video_unlock` withhold post-checkpoint clips server-side until prediction lock. |
| **External Signals (1)** | `signal` | Isolated passive inbox from external MCP agents with `UNIQUE(principal, topic_key, kind, day_utc)` coalescing and 30-day expiry index. Never joins into `evidence_event`. |

---

## 5. Ontology Hygiene & Chat-First Dynamic Inquiry

Implemented in `packages/brain-core/src/ontology.ts`, `draft.ts`, and `terms.ts`:

- **Identity by assessment contract**: Two labels represent the same concept iff the same unseen probes, rubrics, and interventions apply within the same validity boundary.
- **Normalization & hybrid search**: `normalizeTerm` applies Unicode NFKC while preserving semantically significant casing and operators (`C`, `C++`, `C#`). `searchConcepts` merges scoped exact/redirect matches and `FTS5` lexical rankings via Reciprocal Rank Fusion (`sum(1 / (60 + rank))`).
- **Chat-first dynamic topic crystallization (`crystallizeDynamicInquiry`)**: A learner can type *any* topic in the Symposium (e.g., `"Teach me how compilers allocate registers"`). The active provider (or structured offline fallback) emits a `CrystallizedTopicProposal` (1–10 atomic concepts, each with an observable verb/object/boundary, recall objective, ≥1 application/transfer task so level 3+ is reachable, canonical misconceptions, and prerequisite edges). `brain-core` compiles each draft into a full `AssessmentContract`, checks for ambiguous existing terms (returning a `disambiguation` card if needed so duplicates aren't created), validates DAG acyclicity, and commits the goal + concepts in one transaction.
- **Reversible migrations**: `mergeConcepts`, `splitConcept`, and `undoMigration` record full before/after deltas in `graph_change.delta_json`, preserve all original `evidence_event` rows, replay chronologically without ever cloning or averaging mastery, and roll back cleanly on failure.

---

## 6. Flagship Domain Pack: Blockchain from First Principles (`@agora/domain-blockchain`)

Implemented in `domains/blockchain-v1/` and auto-seeded idempotently on daemon boot (`seedBlockchainDomain`):

### 5 Atomic Concepts & Hard Prerequisite DAG

```mermaid
flowchart LR
  H["bc-hash-commitments<br/>Hash Commitments & Linked Blocks"]
  M["bc-merkle-proofs<br/>Merkle Inclusion Proofs"]
  U["bc-tx-auth-utxo<br/>Signatures, UTXO & Double-Spend"]
  F["bc-pow-fork-choice<br/>Proof-of-Work & Fork Choice"]
  B["bc-build-minimal-chain<br/>Build & Validate a Block by Hand"]

  H -->|hard| M
  H -->|hard| U
  H -->|hard| F
  U -.->|soft| F
  M -->|hard| B
  U -->|hard| B
  F -->|hard| B
```

### 10 Interactive Stage Task Families & Cryptographic Ground Truth
Every concept ships with **2 distinct task families**, a dedicated recall objective, adversarial defense and teach-back rubrics, canonical misconceptions, and **deterministic server-side reference graders** using real `node:crypto` SHA-256 and Ed25519 keys (matched byte-for-byte by browser `WebCrypto`/SHA-256 helpers in `apps/web/src/lib/chain.ts`):

1. **`hash-chain`** (`HashChainSpec`): Tamper avalanche & partial-rehash localization across hash-linked block headers.
2. **`merkle-proof`** (`MerkleProofSpec`): `assemble` (construct sibling inclusion proof from decoy pool) and `localize` (logarithmic binary-search tamper isolation comparing trusted vs replica trees).
3. **`utxo-ledger`** (`UtxoLedgerSpec`): `verdicts` (classify transactions as `accept`, `bad-signature`, `wrong-owner`, `missing-or-spent-input`, `overspend` with Ed25519 instrument verification) and `ordering` (double-spend conflict resolution across competing block orders).
4. **`fork-choice`** (`ForkChoiceSpec`): `reorg` (cumulative expected work `2^bits` vs naive block-count trap, selecting tip/disconnected/connected blocks) and `race` (withheld private attacker chain reorg timing).
5. **`block-builder`** (`BlockBuilderSpec`): `build` (assemble valid parent link, non-conflicting mempool transactions, Merkle root, and valid PoW nonce) and `audit` (diagnose candidate blocks for `bad-prev-link`, `bad-merkle-root`, `invalid-transaction`, or `insufficient-work`).

---

## 7. Socratic Tutor Engine (`@agora/tutor-engine`) & Turn Transaction

Implemented in `packages/tutor-engine/src/` (`engine.ts`, `brief.ts`, `planner.ts`, `questions.ts`, `queue.ts`, `state.ts`, `saved-state.ts`).

### 7.1 Synchronous 6-Stage Turn Transaction

```mermaid
sequenceDiagram
  participant Web as Web SPA
  participant Queue as Daemon Single-Writer Queue
  participant Val as Reference Grader / TutorProvider
  participant DB as SQLite WAL (brain-core)
  participant SSE as SSE Outbox Stream

  Web->>Queue: POST /sessions/:id/submissions (requestId, probeId, text/stageAnswer)
  Queue->>DB: 1. ACCEPT (short tx: verify sessionRev, openProbe, freeze input/aid/Stage prefix)
  Queue-->>SSE: event: status { phase: "checking" }
  Queue->>Val: 2. ASSESS (no DB lock! Reference grader first; bounded <=1,440-token brief if open reasoning)
  Val-->>Queue: AssessmentProposal (strict JSON + UTF-8 byte spans / validator receipt)
  Queue->>Queue: 3. DECIDE (verify spans, run pure reducers, pick 1 legal terminal Ask template)
  Queue->>DB: 4. COMMIT (BEGIN IMMEDIATE: append evidence_event, update states, close/open probe, bump rev, insert outbox)
  Queue-->>Web: 5. DELIVER HTTP 200 { receipt, turn, skillMap }
  Queue-->>SSE: event: TurnCommitted { cursor, sessionRev, blocks, brainDiff, openProbe, mood }
  Queue->>Queue: 6. ENRICH LATER (off-critical proposals/preflight — never edits delivered turn)
```

### 7.2 Structural Enforcement of `socratic-tutor` Rules
- **Idempotency & crash recovery**: `requestId` is checked before open-probe validation; replaying the same `(requestId, inputHash)` returns the original committed outbox receipt, while reusing `requestId` with different input returns `409`. On daemon restart, `engine.recover()` reconciles any interrupted `pending` submissions cleanly.
- **Placement batch**: Asks 3–5 easy→hard probes with zero teaching, hints, or praise, persisting observations immediately and applying the batch at the placement boundary before showing the initial skill map.
- **Single terminal question**: `TurnBlocks` Zod refinement enforces at most one `ask` block and requires it to be the **final block** of the turn, rendered from reviewed templates with zero flattery.
- **Wrong-answer remediation**: 1st genuine miss → narrower contradiction question targeting the learner's own assertion; 2nd miss → concise explanation (≤3 sentences, `reveals: true`, taints episode) + immediate retest from a different angle.
- **Devil's advocate & spaced interleaving**: Schedules a plausible objection every **3rd unaided pass** (or when level-5 defense is missing); silently interleaves the oldest eligible due review every **4th completed teaching episode** (deferred during active repairs).
- **Commands**: `show_progress`, `harder`, `easier`, `just_tell_me` (single question only, taints episode), `i_dont_recall`, `focus_concept` (Atlas override), and `save_state` (HMAC-signed compact snapshot).
- **1,440-token context brief (`src/brief.ts`)**: Allocates fixed token budgets across task/rubric (400), aid & validator facts (240), legal moves (220), last exchange (240), target & claims (160), analogy/review (100), and identifiers (80). The grader never sees desired mastery levels, suggested promotions, private history, or write tools; every positive assertion must cite valid UTF-8 byte offsets or a server validator receipt.

---

## 8. BYOS Provider Runtime (`@agora/provider-runtime`)

Agorá deliberately **avoids forking T3 Code** (rejecting coding-IDE git-worktree/PR coupling) and instead adopts a narrow, testable `TutorProvider` interface (`probe`, `open`, `run`, `close`) with explicit capability reporting (`Caps: { instructions, structured, resume, cancellation, toolIsolation, mcp }`):

| Provider ID | Adapter | Isolation & Protocol |
|---|---|---|
| `replay` (default) | `ReplayProvider` | Zero-network deterministic rubric matcher & course crystallizer for CI, tests, and offline demos. |
| `codex` | `CodexAppServerProvider` | Drives locally authenticated `codex app-server` over stdio JSON-RPC with per-turn `outputSchema`, isolated empty working directory, read-only posture, immediate cancellation on any tool request, and hard deadline process reaping (`12s` default, configurable via `AGORA_GRADING_TIMEOUT_MS`). Reports `toolIsolation: false` transparently where global Codex instructions apply. |
| `claude` | `ClaudeCliProvider` | Drives locally authenticated `claude -p --tools "" --strict-mcp-config --output-format stream-json --json-schema ...` in an isolated empty directory with no tools, MCP servers, or ambient project files (`toolIsolation: true`). |

**Account boundary**: Agorá invokes only user-installed, user-authenticated binaries cleanly—never harvesting OAuth caches or relaying subscription tokens.

---

## 9. Local Control-Plane Daemon (`@agora/daemon`)

Modeled on **Anomaly / OpenCode's** clean `Hono + OpenAPI + SSE` client/server architecture so web, CLI, desktop, or future native mobile clients share one strongly typed API.

### HTTP / OpenAPI / SSE Route Surface

Binds strictly to `127.0.0.1:${PORT || 4190}` with `Host`/`Origin` loopback allowlisting, `256 KiB` body limit, `Cache-Control: no-store` on `/api/*`, and `secureHeaders` (`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'` everywhere except `GET /api/stage/frame/:hash`). Routes marked 🔒 require `agora_session` (`HttpOnly; SameSite=Strict`, 30-day cookie) + matching `X-Agora-CSRF` header.

| Category | Method & Path | Purpose |
|---|---|---|
| **System & Auth** | `GET /api/health` | Version, DB path, active provider |
| | `GET /api/openapi.json` | Full OpenAPI 3.1 specification |
| | `GET /api/auth/status` | Session auth & pairing requirement check |
| | `POST /api/auth/pair` | Exchange single-use/configured secret for cookie + CSRF token |
| | `POST /api/auth/bootstrap` | Loopback auto-pair (enabled in `pnpm dev` / `AGORA_DEV_AUTO_PAIR=1`) |
| **Brain & Atlas** | `GET /api/brain/overview` | Topics, goals, active sessions, due count |
| | `GET /api/brain/atlas?goalId=` | Full DAG nodes with projections, edges, frontier/review/repair queues |
| | `GET /api/brain/concepts/:conceptId` | Concept contract, projection, evidence timeline, analogies, prerequisites |
| | 🔒 `POST /api/brain/evidence/:eventId/void` | Append `void` correction & replay projections |
| | `GET /api/brain/calibration` | Holdout FSRS Brier score, fixed-baseline delta, ECE/MCE, 10 reliability bins |
| **Sessions & SSE** | `GET /api/sessions` | Session list |
| | 🔒 `POST /api/inquiries` | Launch Blockchain or dynamically crystallize any new topic |
| | `GET /api/sessions/:sessionId` | Full session turns, open probe, skill map, mood, learner messages |
| | 🔒 `POST /api/sessions/:sessionId/actions` | Validate & persist bounded Stage interaction (`allowedOps` enforced) |
| | 🔒 `POST /api/sessions/:sessionId/submissions` | Synchronous turn transaction (answers & Socratic commands) |
| | `GET /api/sessions/:sessionId/events?cursor=` | SSE stream (`TurnCommitted` + `status`), honors `Last-Event-ID` outbox cursor |
| **Stage** | `GET /api/stage/frame/:hash[?mount&challenge]` | Serves verified Tier 2 scene bootstrap with strict HTTP `Content-Security-Policy` header |
| | 🔒 `POST /api/sessions/:sessionId/video/unlock` | Locks learner prediction and releases server-withheld `postCheckpointSrc` |
| **Providers** | `GET /api/providers` | List installed providers, availability & capabilities |
| | 🔒 `POST /api/providers/select` | Persist & switch active provider |
| **External MCP** | `GET /api/mcp/grants` | Socket path & active grants (never exposes tokens or hashes) |
| | 🔒 `POST /api/mcp/grants` | Issue revocable grant; returns one-time token + ready-to-paste MCP config snippet |
| | 🔒 `POST /api/mcp/grants/:grantId/mute` | Mute/unmute external agent grant |
| | 🔒 `DELETE /api/mcp/grants/:grantId` | Immediately revoke external agent grant |

When `apps/web/dist` exists, `apps/daemon/src/static.ts` serves the built SPA directly with immutable cache headers for `/assets/*` and SPA fallback to `index.html`.

---

## 10. Agorá Stage (`@agora/stage-runtime` + Web Host) & Recall Calibration

Inspired by T3 Code's inline interactive HTML rendering, **Agorá Stage** lets Socrates embed interactive components, declarative diagrams, and checkpoint-gated videos directly inside dialogue turns while preserving strict security and epistemic integrity:

### Three-Tier Containment Model

| Tier | Medium | Security & Grading Contract |
|---|---|---|
| **Tier 1** | Typed Native Components (`hash-chain`, `merkle-proof`, `utxo-ledger`, `fork-choice`, `block-builder`, `prediction`, `skill-map`) | First-class React components in `apps/web/src/stage/` with keyboard controls and complete accessible text alternatives (`artifact.alt`). Actions are rate-limited (10/s, 200/attempt, 4 KiB) and forwarded to `/actions`; the server grades `stageAnswer` against private reference seeds. |
| **Tier 2** | Declarative Generative Scenes (`DeclarativeSceneSpec`) | Preflight verifier (`packages/stage-runtime/src/declarative.ts`) enforces **≤64 KiB**, **≤500 nodes**, **≤32 depth**, finite numbers, zero scripts/URLs/`foreignObject`/`on*` attributes/arbitrary CSS, and rejects `op: "pass"`. Compiled with a fixed, invariant bootstrap runtime (`bootstrap-runtime.ts`) whose SHA-256 hash is pinned in a real HTTP `Content-Security-Policy` header at `GET /api/stage/frame/:hash` (`default-src 'none'; script-src 'sha256-...'`, per-response style nonce, `Permissions-Policy` locked down). Host mounts `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`, verifies a 128-bit random challenge + `event.source === iframe.contentWindow` to bind a dedicated `MessageChannel`, syncs theme tokens, and clamps `ResizeObserver` height (120–720 px, anti-oscillation). |
| **Tier 3** | Checkpoint-Gated Video (`VideoCheckpointSpec`) | Native `<video>` outside the sandbox with lazy loading, captions, expandable transcript, and speed controls. `toLockedVideoSpec` strips `postCheckpointSrc` and `postTranscript` server-side until `POST /api/sessions/:sessionId/video/unlock` records a locked prediction. |

### Holdout Recall Calibration (`packages/stage-runtime/src/calibration.ts` + `apps/daemon/src/calibration.ts`)
Replays committed, non-voided recall reviews through `projectBrain` to extract pre-review FSRS forecasts (`rBefore`, skipping initial reviews) and observed outcomes, computing:
- **Brier score** $\frac{1}{N}\sum (R_{\text{before}} - y)^2$ vs. a constant fixed-interval baseline (`0.9`), skill delta, and skill score
- **Expected Calibration Error (ECE)**, **Maximum Calibration Error (MCE)**, Murphy decomposition, and 10 reliability bins
- Surfaced quietly in `BrainAtlasView` via `CalibrationReadout.tsx` (progressive disclosure).

---

## 11. External MCP Epistemic Firewall (`@agora/brain-mcp`)

External coding agents can read permitted Brain context and report passive learning/struggle signals **without ever gaining write access to mastery records**:

```mermaid
flowchart LR
  Agent["External Coding Agent<br/>(T3 Code / Claude / Codex / Antigravity)"]
  Shim["@agora/brain-mcp (stdio CLI)<br/>Zero SQLite imports · Fail-closed"]
  Sock["Unix Domain Socket (0600)<br/>~/.agora/brain.sock"]
  Bridge["apps/daemon/src/mcp-bridge.ts<br/>Token SHA-256 Auth · Scope & Rate Limits"]
  Tools["6 Allowed Read/Signal Tools<br/>(No privileged mastery RPCs)"]
  DB[("SQLite WAL<br/>signal table only for writes")]

  Agent <-->|JSON-RPC stdio| Shim
  Shim <-->|Length/line-bounded RPC + Bearer token| Sock
  Sock --> Bridge
  Bridge --> Tools
  Tools --> DB
```

### Grant Scopes & Strict Limits
- **Storage**: Per-installation grants live in `<db>.mcp-grants.json` (`0600`), storing only SHA-256 hashes of issued tokens; plaintext token + ready-to-paste `mcpServers` JSON snippet are shown exactly once upon creation.
- **Tools**:
  - `read:catalog`: `brain_search` (≤10 approved concepts/aliases; never returns raw transcripts or evidence quotes).
  - `read:progress` (explicitly scoped to `allowedSubjects` topic IDs or `*`): `brain_get_overview`, `brain_get_subject_map`, `brain_plan_frontier`, `brain_find_analogies`. Out-of-scope subjects are completely invisible (identical response to a Brain where they don't exist).
  - `write:signal`: `brain_log_external_exposure` accepting strictly `{ requestId, conceptId | topicLabel, kind: 'exposure' | 'struggle', reason }` (`≤1 KiB`, unknown keys/notes/code/mastery fields rejected).
- **Abuse & noise guards**: **10 writes/min**, **50 accepted/day per principal**, **100 accepted/day aggregate**, and **1 accepted bucket per `(principal, topicKey, kind, UTC day)`** (additional requests return `coalesced` or `ignored`). Unknown labels are stored only as keyed digests (never creating concepts). Two struggle days within 7 days produce at most one optional passive diagnostic suggestion—never touching `evidence_event`, `skill_state`, `recall_state`, `claim_state`, or cold-recall gaps.
- **Process guard**: `packages/brain-mcp/test/no-sqlite.mjs` verifies that the MCP shim process exits with an error if anything attempts to load `node:sqlite` or `@agora/brain-core`.

---

## 12. Web Client (`@agora/web`), Design System & 3D Socrates Pipeline

### Design System (Locked Direction A + B)
Co-designed with GPT Astra 6.3 (explorations in [Agorá — Design Explorations](https://app.paper.design/file/01M9P88GFKWQ1FYGRNKY5EXBE1) and [docs/design-system-spec.md](docs/design-system-spec.md)):

- **Dual Native Themes** (`apps/web/src/styles/tokens.css`, applied before first paint):
  - **Athenian Marble (Light — Direction A)**: `#f6f4ed` warm limestone ground, `#fffef9` card surface, `#292b26` charcoal ink, `#a74527` Attic terracotta accent, `#396c5a` Aegean patina sage.
  - **Nocturnal Symposium (Dark — Direction B)**: `#191d1b` obsidian-slate ground, `#222723` surface, `#f3eedf` parchment ink, `#fa9f78` terracotta, `#95ceaf` patina, `#101512` portrait theatre.
- **Typography & Measure**: `Newsreader` editorial serif for Stoas, headings, and the closing Socratic question; `Inter` UI sans capped at **`66ch`** with **`150%`** (`1.5`) line height for dialogue; `JetBrains Mono` with `tabular-nums` for telemetry (`4/5`, `S: 14.2d`, `R: 84%`).
- **Elevation & Restraint**: Three layered shadow planes (`--key`, `--stage`, `--drawer`), `cubic-bezier(0.2, 0.75, 0.22, 1)` motion, `prefers-reduced-motion` compliance, zero AI slop (no sparkle badges, no cluttered persistent widgets—Epistemic Lens, DialKit portrait controls, and Calibration readout all progressively disclose).
- **Layout**: Left collapsible **Socrates Astrolabe Theatre + topologically ordered Skill Mastery Spine** (`SkillSpine.tsx`) paired with the centered `66ch` Symposium dialogue column (`SymposiumView.tsx`), dedicated **Brain Atlas** DAG + Monograph view (`BrainAtlasView.tsx` with non-overlapping skip-edge arcs, 5-segment rings, dashed unassessed halos, `<75%` FSRS terracotta decay pulse, misconception fracture marker, and Evidence Ledger inspector with Void/Dispute + "Summon Socrates to probe"), and **MCP Grants** modal (`McpGrantsModal.tsx`).

### Real-Time Dithered 3D Socrates Pipeline (`sculpture.ts` + Aquarium Blender)
1. **Instant First Paint (Procedural Relief)**: On page load, `buildRelief()` synthesizes a deterministic `420×450` sculptural depth/normal/AO relief once per session so the portrait renders immediately with zero network wait.
2. **Aquarium Blender 3D Baked Passes**: A classical Pentelic marble bust of Socrates (157,000-triangle sculpted mesh, `socrates.glb`) was sculpted and baked headlessly in **Blender 4.5.17 LTS** using **Cycles OptiX** on the linked **Aquarium** RTX 4070 SUPER machine into pixel-aligned `420×450` linear RGBA passes stored in `apps/web/public/assets/socrates/`:
   - `manifest.json` (`version: 1`, `normalConvention: "opengl"`, `depthNear: "white"`, SHA-256 digests)
   - `socrates-normal.png` (camera-space normals: front `B ≥ 251`, left cheek `R ≈ 99`, right cheek `R ≈ 198`, cranium `G ≈ 240`, transparent background `A = 0`)
   - `socrates-ao.png` (cavity ambient occlusion for eyes, beard curls, toga folds)
   - `socrates-depth.png` (normalized depth `30–255`, white near)
3. **Seamless Hot-Swap & Live Shading**: `loadBakedRelief()` asynchronously probes `/assets/socrates/manifest.json` when idle, decodes the three passes into the exact same `Relief` buffers (`nx, ny, nz, ao, depth, mask`), and cross-dissolves from procedural to **3D Sculpt** over 650ms (with a `3D Sculpt / Procedural` toggle in the DialKit lighting popover).
4. **Live Cognitive Choreography**: `createPortrait()` drives dynamic key, fill, and grazing rim lighting + subtle pointer tracking (165ms exponential ease, 25fps active / 12.5fps idle, skipped on hidden tabs) quantized live via **Atkinson error diffusion**, **Bayer 4×4**, **Bayer 8×8**, or **Stipple** dithering, reacting strictly to committed `SocratesMood` (`contemplative`, `probing`, `skeptical`, `breakthrough`).

---

## 13. Security Model & Threat Boundaries

| Boundary | Enforcement |
|---|---|
| **Network exposure** | Daemon binds strictly to `127.0.0.1`; `loopbackOnly` validates `Host` and `Origin` headers on every request. |
| **Browser session & CSRF** | `HttpOnly; SameSite=Strict` cookie (`agora_session`) signed with owner-only (`0600`) key in `<db>.local.json`; every mutating `POST`/`DELETE` requires matching `X-Agora-CSRF`. Production `pnpm start` prints a single-use pairing secret. |
| **Storage permissions** | SQLite database, `.local.json`, `.mcp-grants.json`, and `brain.sock` are created `0600` (owner-only). |
| **LLM provider isolation** | Grading adapters run in empty temporary directories outside any repository, disable tools/MCP where supported, reject tool execution requests, enforce hard deadlines, and validate every returned JSON field and UTF-8 evidence byte span. |
| **Tier 2 Stage containment** | Dedicated CSP header (`default-src 'none'`, SHA-256 pinned fixed bootstrap script, per-response style nonce, `Permissions-Policy` locked), `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`, 128-bit challenge + `MessageChannel` source verification, `pass` op forbidden at both client and daemon. |
| **Tier 3 Video containment** | Post-checkpoint video URLs and transcripts never leave the server before prediction lock. |
| **External MCP isolation** | No SQLite access in `brain-mcp`; `0600` Unix socket; hashed revocable tokens; strict schema, size (`≤1 KiB`), scope, subject, and rate limits; zero mastery-mutation RPCs. |

---

## 14. Verification & Test Matrix

All **673 automated Vitest tests across 31 test files**, full monorepo `pnpm typecheck`, and production `pnpm build` pass with exit code `0`:

| Workspace Package | Test Files | Tests | Key Verified Properties |
|---|---:|---:|---|
| `@agora/contracts` | 1 | 22 | Strict Zod schemas, TurnBlocks single-terminal-ask invariant, Stage spec/kind matching, `pass` rejection |
| `@agora/brain-core` | 7 | 161 | 21-table SQLite triggers & 11 invalid-write rejections, FSRS-5 golden day-3 vectors, 0–5 promotion gates, cold recall `C`, lapse/repair, DAG cycle CTE rejection, reversible merge/split/undo, signal coalescing |
| `@agora/domain-blockchain` | 3 | 82 | Byte-exact SHA-256, Merkle proofs, Ed25519 UTXO verdicts, PoW cumulative-work reorgs, block builder & all 10 Stage scenario graders |
| `@agora/provider-runtime` | 2 | 50 | `ReplayProvider`, `CodexAppServerProvider` (tool-refusal cancellation, deadline interrupt & SIGKILL reaping), `ClaudeCliProvider` isolation flags |
| `@agora/tutor-engine` | 5 | 127 | Full novice/expert/uneven courses, placement silence, 1-question enforcement, 2nd-miss reveal taint, devil's advocate, silent spaced reviews, 1,440-token brief ceiling, dynamic topic crystallization, lapse/repair/void replay |
| `@agora/stage-runtime` | 5 | 47 | Preflight XSS/depth/size/node/`pass` rejections, deterministic SHA-256 bootstrap & CSP header, `MessageChannel` handshake & emit limits, video withholding, exact Brier/ECE/Murphy calibration |
| `@agora/brain-mcp` | 2 | 50 | 48 firewall unit/adversarial checks, `no-sqlite` guard, 2 live stdio CLI end-to-end tests over Unix socket against running daemon |
| `@agora/daemon` | 6 | 134 | HTTP auth/CSRF/Host/Origin security (36), adversarial MCP firewall & 1,000-retry coalescing (59), Stage CSP/video unlock/Brier calibration (14), SSE cursor replay (7), crash recovery (7), full novice/expert E2E flows (10) |
| **Total** | **31** | **673** | **673 passed · 0 failed** |

---

## 15. Runtime Configuration & Operations

### Quickstart
```bash
# Install dependencies (Node >= 24, pnpm 10+)
pnpm install

# Run daemon + Vite web app in development (auto-pairs loopback browser)
pnpm dev

# Build all packages & production web bundle
pnpm build

# Run single-process production server on http://127.0.0.1:4190
# (prints a single-use browser pairing secret in the terminal)
pnpm --filter @agora/daemon start

# Typecheck and run all 673 tests
pnpm typecheck
pnpm test
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4190` | Loopback HTTP port for `@agora/daemon` |
| `AGORA_DB_PATH` | `~/.agora/brain.sqlite` | SQLite WAL database path (`:memory:` supported for ephemeral runs) |
| `AGORA_PROVIDER` | `replay` | Default provider (`replay`, `codex`, `claude`) |
| `AGORA_DEV_AUTO_PAIR` | `1` in `pnpm dev`, `0` otherwise | Enables loopback `/api/auth/bootstrap` without entering a pairing secret |
| `AGORA_PAIRING_SECRET` | generated single-use | Fixed pairing secret override |
| `AGORA_MCP_SOCKET` | `<db dir>/brain.sock` | Local Unix domain socket path for `@agora/brain-mcp` |
| `AGORA_GRADING_TIMEOUT_MS` | `12000` | Per-turn provider grading deadline (ms) |

---

## 16. Design Provenance & Extension Points

- **Design & Spec Trail**: [RFC v0.1](docs/architecture-draft.md) → [GPT Astra 6.3 Architecture Critique](docs/astra-architecture-critique.md) → [HTTP/SSE API Contract](docs/api-contract.md) → [Design System Spec](docs/design-system-spec.md) → Interactive HTML Prototypes ([docs/mocks/](docs/mocks/)) & Paper Explorations ([docs/paper-exports/](docs/paper-exports/)).
- **Clean Extension Points**:
  - **Native Mobile Client**: Because `@agora/daemon` exposes a typed OpenAPI 3.1 + SSE outbox cursor API (modeled on OpenCode), a future native iOS/Android companion for 2-minute cold-recall pocket drills plugs directly into the same daemon.
  - **Tutor-Generated Tier 2 & Tier 3 Producers**: `daemon.stageFrames.register(scene)` and `daemon.videoCheckpoints.register(probeId, spec)` are already live and tested—future tutor turns or offline Remotion/Manim/Aquarium Blender pipelines can register content-addressed interactive scenes and checkpoint clips directly onto probes.
  - **Additional Domain Packs**: Any subject can be explored dynamically via chat today, or promoted into a curated pack under `domains/` with native Stage widgets and reference graders following `domains/blockchain-v1/`.
