# Agorá — Draft Architecture RFC (v0.1)

> **Purpose of this document**: Initial architectural proposal by the Orchestrator (Gemini 4 Neon) for **Agorá**, a personal Epistemic Brain and Socratic Learning Platform. This draft is designed to be ruthlessly challenged, stress-tested, and co-refined with **GPT Astra 6.3** before handing finalized implementation specs to **Claude Opus 5.5**.

---

## 1. Product Thesis

Most AI learning tools fail for two reasons:
1. **Amnesia + Sycophancy**: They treat every chat as a blank slate, flatter the learner, give away answers too quickly, and mistake "the user nodded along" for mastery.
2. **Shallow Knowledge Representation**: Tools that *do* track progress store flat tags (`rust: 70%`) with no memory decay, no distinction between *exposure* vs *verified mastery*, no prerequisite structure, and no memory of recurring misconceptions.

**Agorá** combines:
- A **persistent, evidence-backed Epistemic Brain** (graph + memory decay + cognitive depth facets + misconception ledger + inference engine).
- A **Maieutic Socratic Tutor (Socrates)** grounded in the strict `socratic-tutor` pedagogy (0–5 mastery scale, diagnostic placement, one question at a time, devil's advocate probing, practical exercises, spaced interleaving, unprompted recall gates).
- A **Bring-Your-Own-Subscription (BYOS) Local Agent Runtime** (inspired by T3 Code's architecture) so Socrates and background curators can run on top of locally authenticated coding/reasoning agents (Claude Code, Codex, ACP, OpenCode) without reselling tokens.
- A **first-class MCP Server (`agora-brain-mcp`)** so *both* Socrates inside Agorá and external agents (T3 Code, Claude Code, Codex, Antigravity) can read and contribute signals to the same Brain.

---

## 2. Core Subsystem: The Epistemic Brain Engine

This is the highest-priority subsystem. Every decision here prioritizes **epistemic honesty** over convenience.

### 2.1 Ontology & Graph Model
Knowledge is modeled as a multi-scale **Knowledge DAG** stored locally in SQLite (WAL mode, Drizzle ORM) + `sqlite-vec` (or lightweight local embeddings) for semantic concept resolution & analogy search:

1. **Stoa (Domain)** — Broad intellectual arena (e.g., *Distributed Systems*, *Linear Algebra*, *Modern Macroeconomics*, *Rust Internals*).
2. **Subject (Curriculum / Cluster)** — Coherent area within a Stoa (e.g., *Consensus Algorithms*, *Eigenvalues & Spectral Decomposition*).
3. **Concept (Atomic Epistemic Unit)** — The smallest independently assessable idea, skill, or mental model (e.g., *Raft Log Matching Property*, *CAP vs PACELC Tradeoff*, *Borrow Checker Non-Lexical Lifetimes*).
   - Canonical slug, concise definition, aliases (for deduplication), difficulty baseline, canonical failure modes.
4. **Typed Directed Edges**:
   - `PREREQUISITE_OF (weight: 0.3..1.0, kind: hard | soft)` — Mastering B depends on A.
   - `PART_OF` — Compositional rollup for hierarchical skill maps.
   - `REFINES` — B is a deeper/more accurate mental model replacing a simplified A (e.g., *Newtonian Gravity* → *General Relativity*, *Mutexes* → *Lock-free Memory Ordering*).
   - `ANALOGOUS_TO (mappingNote)` — Structural analogy across domains so Socrates can bridge *new* concepts to concepts the user already mastered at Level 4–5!
   - `CONTRASTS_WITH` — Commonly confused pair (e.g., *Concurrency vs Parallelism*, *Variance vs Covariance*); prime fuel for Socratic discrimination questions.

### 2.2 Multi-Dimensional Epistemic State (No Single Fake Number)
Each `Concept` maintains a computed **Epistemic Projection** derived from the immutable Evidence Ledger:

| Field | Semantics |
|---|---|
| `masteryLevel` (`0..5`) | Strict `socratic-tutor` level: `0` unaware, `1` heard of it / exposed, `2` can follow along, `3` can do with help, `4` independent, `5` can teach / handle adversarial edge cases. |
| `epistemicStatus` | `unseen` · `exposed` (read/logged externally, unverified) · `inferred` (estimated via graph propagation) · `provisional` (1 check) · `verified` (passed strict promotion gates) · `stale` (verified previously, retrievability decayed below threshold). |
| `confidence` (`0.0..1.0`) | Certainty of the current mastery estimate (inverse of epistemic uncertainty). High uncertainty triggers diagnostic probes. |
| `fsrsState` (`stability`, `difficulty`, `lastReviewAt`, `dueAt`, `lapses`) | **FSRS-5** spaced repetition state. Computes real-time `retrievability(now)` = $(1 + \frac{t}{9S})^{-1}$. |
| `verifiedPeak` (`0..5`) | Highest strictly earned level (so re-learning after decay is faster and visibly distinguished from never having learned it). |
| `facets` (4 independent evidence buckets) | `recall` (unprompted), `explanation` (mental model / why), `application` (predict / solve / build novel case), `critique` (adversarial defense / edge-case detection). |

### 2.3 Event-Sourced Evidence Ledger & Deterministic Promotion Gates
LLMs are notoriously sycophantic and inconsistent if allowed to directly `UPDATE concepts SET level = 4`. Therefore:

- **Append-Only `evidence_events` table**: Every probe and learner response writes a structured record:
  ```ts
  type EvidenceEvent = {
    id: string;
    conceptId: string;
    sessionId: string;
    turnId: string;
    probeType: 'diagnostic' | 'recall' | 'explanation' | 'prediction' | 'application' | 'adversarial' | 'transfer' | 'teach_back' | 'practical_exercise';
    prompted: boolean;          // true if answer was hinted/taught in recent turns
    outcome: 'strong_pass' | 'pass' | 'partial' | 'fail' | 'misconception_triggered';
    confidenceWeight: number;   // 0.2..1.0 based on probe rigor
    evidenceQuote: string;      // verbatim excerpt of learner's reasoning
    evaluatorNote: string;
    createdAt: number;
  };
  ```
- **Deterministic Mastery Engine (Code, not Prompt-only)**:
  - **Level 0 → 1**: External exposure (`brain_log_exposure`) or brief introduction.
  - **Level 1 → 2**: ≥1 `pass` on `explanation` or guided `prediction` (may be prompted).
  - **Level 2 → 3**: ≥2 `pass` across ≥2 turns, including `application` or `prediction`.
  - **Level 3 → 4**: ≥2 independent `pass`/`strong_pass` across ≥2 distinct probe types, **at least 1 unprompted** (either after a time/topic gap or unprompted recall/transfer), AND **zero unresolved critical misconceptions** on this concept.
  - **Level 4 → 5**: Passed Level 4 gates + ≥1 `strong_pass` on `adversarial` (edge case / devil's advocate defense) + ≥1 `strong_pass` on `teach_back` or cross-domain `transfer`.
  - **Demotion / Lapse**: Failing an unprompted spaced review (`recall` / `transfer`) updates FSRS `lapses += 1`, drops stability, and downgrades active `masteryLevel` by 1 (preserving `verifiedPeak`) until re-verified.

### 2.4 Misconception Ledger ("Shadow Knowledge")
```ts
type Misconception = {
  id: string;
  conceptId: string;
  claim: string;                // e.g. "Believes TCP guarantees message boundary framing"
  rootCauseConceptId?: string;  // upstream concept causing the confusion
  status: 'active' | 'challenged' | 'resolved';
  occurrences: number;
  counterExampleUsed?: string;
  firstSeenAt: number;
  lastTriggeredAt: number;
  resolvedAt?: number;
};
```
When Socrates enters a session, active misconceptions for the target concept *and its neighbors* are injected into his working context so he can craft targeted *elenchus* (contradiction-exposing) questions.

### 2.5 Epistemic Inference & Frontier Planning
1. **Backward Failure Propagation**: Failing concept `B` lowers `confidence` (raises uncertainty) on hard prerequisites `A → B` that haven't been verified recently, flagging them as diagnostic candidates.
2. **Forward Provisional Inference**: Passing an advanced concept `B` at Level 4+ sets `inferred` (never `verified`!) provisional estimates on `unseen` hard prerequisites `A`, visually rendered as dotted/translucent nodes until directly probed.
3. **Zone of Proximal Development (ZPD) Frontier**: Given a `LearningGoal(targetConceptId, targetLevel)`:
   - Compute prerequisite subgraph via topological sort.
   - Frontier = concepts where all hard prerequisites have `effectiveMastery >= 3` (or `inferred >= 3`) AND the concept itself is `< targetLevel`.
   - Rank diagnostic questions by **Expected Information Gain** (preferring mid-DAG "pivot" concepts during diagnostic placement to bisect what the user knows in 3–5 questions instead of 30!).
4. **Analogical Bridging**: When teaching a new concept `C`, retrieve `ANALOGOUS_TO` neighbors (and vector-similar concepts) where user has `verified mastery >= 4` so Socrates can say *"Think of this like X that you already know — where does the analogy break?"*

---

## 3. Agent Runtime & T3 Code Strategy (Open Architecture Decision)

The user noted: *"I want this app to begin as web version that similar to T3, we might as well even fork some things or just use they base if possible, to have access to the agents underlying."*

We evaluate three concrete architectural options for GPT Astra 6.3 to challenge:

### Option A: Direct Fork of `pingdotgg/t3code`
- **Pros**: Immediate access to `apps/server`, `packages/provider-*` (Claude Code, Codex, ACP, OpenCode), multi-client WebSocket sync, auth/Tailscale remote access.
- **Cons**: T3 Code is deeply optimized for coding-agent threads (git worktrees, diff views, terminals, PR workflows). Forking pulls in massive coding-IDE complexity, tight coupling to Electron/mobile workspace contracts, and painful upstream rebases.

### Option B: Clean Agorá Monorepo Adopting T3's Control-Plane Architecture + Reusable Provider Adapters (Recommended Draft)
- **Architecture**:
  - `apps/web` — Next.js (App Router) web application (fast interactive UI, SSR/SEO ready, DialKit/Motion playground, dithered Socrates WebGL/Canvas stage).
  - `apps/daemon` — Local Node/TypeScript Agorá Control Plane (WebSocket + HTTP RPC, SQLite + `sqlite-vec` Brain DB, FSRS & Mastery Engine, Provider Adapter Manager, embedded/stdio+SSE `agora-brain-mcp`).
  - `packages/brain-core` — Pure TypeScript Epistemic Engine (DAG, FSRS-5, promotion state machine, ZPD frontier planner, misconception tracker, canonicalization). Zero UI/LLM coupling; 100% unit-testable.
  - `packages/brain-mcp` — Standalone MCP server wrapping `brain-core` (usable both by Agorá's internal Socrates sessions AND externally by Claude Code / Codex / T3 Code / Antigravity!).
  - `packages/agent-runtime` — T3-inspired BYOS Provider Adapter interface (`ClaudeCodeAdapter`, `CodexAdapter`, `AcpAdapter`, `ApiDirectAdapter` fallback) — cleanly extracted/adapted from T3 Code's MIT-licensed adapter concepts (or referencing `pingdotgg/t3code` adapter patterns) WITHOUT git-worktree/PR/terminal bloat.
  - `packages/contracts` — Shared Zod/TypeScript schemas for WS events, Socratic session states, Brain diffs, and interactive exercise widgets.

### Option C: Thin Agorá Web App + T3 Code as External Execution Backend
- **Pros**: Zero adapter maintenance; delegates all agent execution to a running `t3` daemon.
- **Cons**: T3's public API is centered on repo/project/worktree threads, not low-latency structured Socratic turn loops with inline interactive widgets, sub-turn pedagogical state machines, and invisible background Brain curators.

---

## 4. Socratic Session Architecture (Dual-Loop Design)

A naive single-prompt chatbot drifts out of Socratic discipline within 10 turns. Agorá separates **Dialogue** from **Epistemic Adjudication**:

1. **Interactive Turn Loop (Socrates Persona — Fast, Disciplined)**:
   - Explicit Session State Machine: `INTENT_CHECK` → `DIAGNOSTIC` (3–5 bisecting probes, zero lecturing) → `SKILL_MAP_PROPOSAL` → `MAIEUTIC_LOOP` (1 question at a time, tracks consecutive failed attempts `0..3` per concept, triggers devil's advocate on streaks, injects spaced-review interleaves) → `PRACTICAL_EXERCISE` → `FINAL_SYNTHESIS_ASSESSMENT`.
   - Receives a compact, compiled **Epistemic Brief** (<1.5k tokens): current goal, ZPD frontier, relevant verified analogies, active misconceptions, due spaced reviews, and exact pedagogical directive for *this turn* (e.g., *"User failed attempt 1 on X; do NOT explain — ask a narrower contradiction-exposing question"*).
   - Emits both:
     - **Natural Socratic dialogue** (streamed, clean typography `<= 66ch`).
     - **Optional Structured Turn Metadata / Interactive Widget** (e.g., prediction prompt, mini code/math sandbox, diagram ordering check, skill map delta).
2. **Epistemic Adjudicator & Brain Curator (Structured Tool/MCP Loop)**:
   - After each learner response (or asynchronously on turn boundary), evaluates the learner's response strictly against the rubric using `brain_record_evidence`, `brain_record_misconception`, and `brain_upsert_concept_graph`.
   - Deterministic `brain-core` validates promotion gates and emits a **Live Brain Diff** event over WebSocket → UI subtly animates the affected node/mastery bar and Socrates's dithered state!
   - **Canonicalization Guard**: Before creating a new concept node, performs hybrid FTS + vector similarity lookup against existing concepts to prevent duplicate sprawl (`"raft-consensus"` vs `"raft-algorithm"`).

---

## 5. MCP Server Design (`agora-brain-mcp`)

Dual transport: `stdio` (for local Claude Code / Codex / T3 Code / Antigravity) + `Streamable HTTP` (hosted by `apps/daemon` for local web/remote clients).

### Core Tool Surface
- **Read / Query**:
  - `brain_get_overview` — Stoas, active goals, due reviews, mastery summary.
  - `brain_get_subject_map(subjectSlug)` — Full hierarchy, levels (0–5), retrievability, verified vs inferred status, active misconceptions.
  - `brain_plan_frontier(goalOrTopic, targetLevel)` — Computes ZPD path + highest-information-gain diagnostic probes.
  - `brain_find_analogies(conceptId)` — Verified (Level 4+) concepts structurally analogous to target.
  - `brain_search(query)` — Hybrid lexical + semantic search over concepts, evidence, and misconceptions.
- **Write / Mutate (Audited & Gated)**:
  - `brain_propose_concepts(concepts[], edges[])` — Deduplicated upsert with canonicalization warnings.
  - `brain_record_evidence(conceptId, probeType, prompted, outcome, evidenceQuote, note)` — Appends evidence, runs deterministic FSRS + promotion engine, returns exact `{ previousLevel, newLevel, gateStatus, nextRequirement }`.
  - `brain_record_misconception(conceptId, claim, rootCauseConceptId?)` / `brain_resolve_misconception(id, evidenceId)`.
  - `brain_log_external_exposure(topic, summary, sourceAgent, struggleSignals[])` — Safe write path for external coding agents (caps impact at `exposed` / Level 1 or flags uncertainty; **never** grants verified mastery).
  - `brain_create_goal(title, targetConcepts[], targetLevel)`.

---

## 5.5 Inline Generative Interactive Components, Visuals & Video Artifacts (T3-Style)

A core differentiator requested by the user: **Socrates must be able to draw interactive components, visuals, simulations, and videos directly inside the chat thread**, inspired by T3 Code's inline `html_render` capability.

### Architecture of the Inline Artifact Runtime ("Agorá Stage")
1. **Two-Tier Artifact Model**:
   - **Tier 1 — Structured Native Pedagogical Primitives** (zero-latency, strongly typed, bidirectional):
     - `SkillMapCard` (0–5 bars + facets + delta), `PredictionCheck`, `ConceptContrastMatrix`, `CodeOrMathExercise`, `MisconceptionContrast`.
   - **Tier 2 — Generative Sandboxed HTML/JS/SVG/Canvas/WebGL Components** (T3 `html_render` style!):
     - Socrates invokes an MCP/runtime tool `stage_render_artifact({ kind: 'interactive_html' | 'diagram_svg' | 'animation' | 'video', title, html?, mediaUrl?, initialHeight, evalHookSpec? })` (optionally preceded by a headless verification check like `html_preview` so broken scripts or clipped layouts never reach the learner!).
     - Rendered in a **strictly sandboxed `<iframe sandbox="allow-scripts">`** (no `allow-same-origin`, strict CSP, zero network exfiltration) with **automatic Agorá CSS theme token injection** (`--bg`, `--fg`, `--accent`, `--border`, `--font-sans`, `--font-mono`, light/dark synced live) and `ResizeObserver` auto-height sizing.
     - **Bidirectional Pedagogical Bridge (`postMessage`)**: Interactive simulations can expose a tiny `window.agora.reportInteraction(payload)` hook (e.g., learner partitioned a network node, dragged a vector, placed states on a timeline, or ran a test case). Those events attach directly to the learner's turn so Socrates sees *what the learner actually did*, not just what they claimed!
   - **Tier 3 — Procedural Visuals & Video**:
     - Support inline lazy-loaded video artifacts (e.g., Manim / Remotion / Blender-rendered explainer clips from Aquarium, or Canvas/WebGL frame-stepped animations with scrubbable timelines) so learners can pause, scrub, and answer Socratic prediction questions at specific timestamps.

---

## 6. Visual & Asset Pipeline (Dithered Socrates + Optional Aquarium Blender)

- **Real-time Dithered Socrates Portrait**:
  - WebGL2 / Canvas2D Bayer 4x4 & Atkinson error-diffusion shader driving a reactive monochrome/warm-stone portrait of Socrates.
  - Driven by live session state (`idle_contemplative`, `listening`, `thinking_elenchus`, `skeptical_probe`, `insight_breakthrough`).
  - Phase 1: High-contrast sculpted bust silhouette / height-normal render + real-time procedural lighting & dithering shader in browser.
  - Phase 2 (Optional on **Aquarium** machine): Blender headless/MCP bust sculpt with normal/depth/AO passes (or lightweight GLB mesh) rendered on Aquarium and exported to `apps/web/public/assets/socrates/` so the browser dithers real 3D dynamic lighting that subtly tracks cursor & dialogue state!

---

## 7. Key Open Questions for GPT Astra 6.3 to Challenge

1. **Epistemic Model Rigor vs Complexity**: Is FSRS-5 + 4 cognitive facets + Bayesian/confidence intervals + prerequisite propagation the right mathematical core, or will parts of it become brittle/uncalibrated in real Socratic dialogue? What exact probabilistic/graph propagation formulas should we actually implement?
2. **LLM Adjudication Reliability**: How do we prevent the dual-loop (Socrates + Adjudicator) from either adding unacceptable turn latency OR creating split-brain drift between what Socrates thinks and what the Brain recorded?
3. **Concept Graph Hygiene**: How do we prevent ontology rot (duplicate concepts, wrong granularity — too coarse like "Math" vs too fine like "for-loop syntax") when new topics are dynamically created during conversation?
4. **T3 Code Fork vs Clean Runtime**: Should we actually fork `pingdotgg/t3code` (Option A) or build a clean monorepo borrowing its provider adapter architecture (Option B)? What are the hidden traps of wrapping Claude Code / Codex CLIs for conversational Socratic tutoring (cold-start latency, system prompt steering, structured output, MCP attachment)?
5. **External MCP Ingestion**: How do we make external agent updates (from T3 Code / Claude Code) genuinely valuable without polluting the Brain with noisy chatter?
6. **Practical Exercises & Inline Generative Artifacts**: How should we architect the T3-style inline interactive HTML/visual/video sandbox (`stage_render_artifact`) safely and reliably? Specifically: (a) sandbox security + bidirectional `postMessage` telemetry into the Brain, (b) pre-render validation (catching broken JS/layout before showing the user), (c) when Socrates should generate a bespoke HTML simulation vs use a native typed widget vs generate a short video/Manim animation, and (d) how this impacts the T3 Code fork vs clean runtime decision!
