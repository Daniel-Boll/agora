<img src="assets/icon.svg" width="64" height="64" alt="Agorá">

# Agorá

**A local-first Epistemic Brain and Maieutic Socratic Tutor.**

Agorá tracks what you are learning, what you truly understand, what is fading from memory, and which misconceptions keep tripping you up—backed by an append-only SQLite evidence ledger, FSRS-5 spaced repetition, strict two-witness mastery promotion gates, interactive inline simulations (**Agorá Stage**), a firewalled MCP server for external coding agents, and a live Atkinson-dithered 3D bust of Socrates.

> For the complete system design, SQLite schema, FSRS-5 mathematics, turn transaction lifecycle, security boundaries, and verification matrix, see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

---

## Highlights

- **Chat-First Dynamic Exploration + Flagship Blockchain Domain**: Start a Socratic dialogue on *any* topic (Socrates decomposes it into an assessable skill DAG in chat) or dive straight into **Blockchain from First Principles** (*Hash Commitments → Merkle Proofs → Signatures & UTXO → Proof-of-Work & Fork Choice → Build a Block by Hand*) with five interactive cryptographic simulators graded server-side using real SHA-256 and Ed25519 keys.
- **Epistemic Honesty in Code**: LLMs never arbitrarily set mastery levels. Every promotion (`0–5`) requires two independent passing first submissions across distinct episodes and task families within 30 days, at least one unprompted **Cold Recall (`C`)** check, and zero unresolved critical misconceptions.
- **Bounded FSRS-5 Recall & Calibration**: Tracks forgetting per atomic concept version (`agora-fsrs5-day-v1`) and computes live Brier/ECE calibration against a fixed-interval baseline.
- **BYOS Local Agent Runtime**: Uses your locally authenticated **Codex** (`app-server`) or **Claude Code** CLI (plus an offline deterministic `replay` demo provider) behind an OpenCode-inspired **Hono + OpenAPI 3.1 + SSE** loopback daemon.
- **Agorá Stage**: Supports typed native simulators, Tier 2 declarative sandboxed scenes with real SHA-256 HTTP CSP headers and 128-bit `MessageChannel` handshakes, and Tier 3 server-gated checkpoint `<video>` blocks.
- **External MCP Epistemic Firewall (`@agora/brain-mcp`)**: Connect T3 Code, Claude Code, Codex, or Antigravity over a `0600` local Unix socket with per-installation revocable tokens (`read:catalog`, `read:progress`, rate-limited/coalesced `write:signal`)—with zero mastery-mutation RPCs.
- **Athenian Marble & Nocturnal Symposium UI**: Desktop-first React 19 SPA with `66ch` reading measure, progressive disclosure, interactive **Brain Atlas** DAG, and a live Atkinson/Bayer/Stipple-dithered 3D Socrates bust baked in Blender Cycles OptiX.

---

## Quickstart

Requires **Node ≥ 24** (uses built-in `node:sqlite`) and **pnpm 10+**.

```bash
pnpm install
pnpm dev
```

Or run the single-process production server on `http://127.0.0.1:4190` (prints a single-use pairing secret in your terminal):

```bash
pnpm build
pnpm --filter @agora/daemon start
```

### Verify Everything

```bash
pnpm typecheck
pnpm test
```

---

## Repository Map

| Path | Description |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Complete system architecture, schema, FSRS-5 math, security model & test matrix |
| [`packages/contracts`](packages/contracts) | Strict Zod schemas & shared wire types |
| [`packages/brain-core`](packages/brain-core) | 21-table SQLite WAL store, pure FSRS-5, mastery projector, ontology & frontier planner |
| [`packages/tutor-engine`](packages/tutor-engine) | Synchronous turn transaction engine, 1,440-token brief compiler & Socratic rules |
| [`packages/provider-runtime`](packages/provider-runtime) | Narrow BYOS `TutorProvider` adapters (`replay`, `codex`, `claude`) |
| [`packages/stage-runtime`](packages/stage-runtime) | Tier 2 declarative CSP compiler, Tier 3 video checkpoint gate & Brier calibration |
| [`packages/brain-mcp`](packages/brain-mcp) | Fail-closed stdio MCP server forwarding scoped calls to the daemon socket |
| [`domains/blockchain-v1`](domains/blockchain-v1) | Flagship Blockchain from First Principles concepts, 10 Stage families & reference graders |
| [`apps/daemon`](apps/daemon) | Hono + OpenAPI 3.1 + SSE local control-plane daemon & `0600` Unix socket MCP bridge |
| [`apps/web`](apps/web) | React 19 SPA (Symposium, Dithered 3D Socrates, Stage simulators, Brain Atlas, MCP Grants) |
| [`docs/`](docs) | Architecture RFC, Astra critique, API contract, design system spec, HTML mocks & Paper exports |
