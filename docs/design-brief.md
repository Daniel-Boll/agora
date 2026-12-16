# Agorá — Design Brief & Extracted Reference Principles

> Synthesized from the user's requirements and Caleb Wu's design post (`x.com/calebwu_/status/2131796226261557427`), Will Newton's *Prototype Playground* essay, and `agentiquette.dev/designing`.

---

## 1. Extracted Design & Craft Principles (from Caleb Wu + References)

1. **Primitives First, Components at 3x**:
   - Define visual primitives (colors, typography scale, spacing, radii, shadows, motion curves) cleanly in `globals.css` semantic tokens.
   - Promote repeated patterns (used 3+ times) into disciplined, reusable components.
2. **Restraint & Progressive Disclosure (Anti-Slop)**:
   - Clean and minimal by default. No decorative sparkle icons, no badge soup, no extraneous counters, no bloated persistent sidebars.
   - Complexity must be **earned and progressively disclosed** — secondary knobs (Socratic strictness, dithering shader controls, FSRS decay filters, model/provider picker) live in a clean collapsible control drawer (DialKit-inspired).
3. **Typography & Reading Comfort**:
   - Line width strictly `<= 66ch` for Socratic dialogue, explanations, and concept notes.
   - Body copy line-height: `150%` (`1.5`).
   - **Diagrams > Text**: Express epistemic state, prerequisite frontiers, decay, and mental models visually through crisp diagrams and interactive maps rather than walls of explanation.
4. **Image, Framing & Shadow Craft**:
   - Lay out every visual artifact deliberately (inspired by Metalab, Lue Studio / Firecrawl shadows, Studio Dumbar, Kernel UI, Kenneth Kuh).
   - Multi-layered subtle shadows, tactile surfaces, generous breathing room, crisp hairline borders.
5. **Intentional Motion & Prototyped Interactions**:
   - Animations exist to communicate epistemic state and spatial continuity (e.g., a concept node stabilizing from dashed *inferred* to solid *verified*, Socrates's dithered grain shifting from contemplative to skeptical, smooth drawer/panel reveals).
   - Never lose interaction design in static wireframes — prototype real interactive micro-interactions directly in code.
6. **Light & Dark Mode Native**:
   - Built strictly on semantic color tokens so both **Athenian Marble (Light)** and **Nocturnal Symposium (Dark)** feel first-class, never inverted afterthoughts.
7. **Mobile-First Ergonomics**:
   - Real tap targets, fluid layouts, effortless to do a 3-minute spaced-review Socratic drill on a phone or a deep 45-minute study symposium on desktop.

---

## 2. Agorá Brand & Visual Identity

- **Metaphor**: A modern **Greek Agorá** — not tacky clip-art columns or gold gradients, but **architectural Mediterranean minimalism**:
  - **Athenian Marble / Warm Limestone (Light)** paired with **Charcoal Ink / Obsidian Slate (Dark)**, **Terracotta / Attic Ochre** accent (used sparingly for active focus, breakthrough, and misconceptions), and **Aegean Sage / Patina** for verified mastery.
  - Typography pairing: Refined classical editorial serif (e.g., *Instrument Serif* / *Newsreader* / *Cormorant Garamond*) for Stoa titles, Socrates's voice headers, and epistemic headings + crisp geometric/neo-grotesque sans (*Inter* / *Geist* / *Plus Jakarta Sans*) for UI controls + crisp monospace (*JetBrains Mono* / *IBM Plex Mono*) for mastery levels (`4/5`), FSRS stability (`S: 14.2d`), and evidence logs.
- **Signature Visual Element — Dithered Socrates**:
  - A live, algorithmically **dithered** portrait/bust of Socrates (Bayer ordered dithering or Atkinson/Floyd-Steinberg halftone rendered live on `<canvas>`).
  - Never static clipart: subtle animated luminance/grain that responds to conversation state (`Contemplative`, `Listening`, `Probing / Skeptical`, `Elenchus Breakthrough`), with optional DialKit-style tuning controls in the playground mock!

---

## 3. Core Surfaces to Mock & Explore

1. **Mock 1: The Symposium (Socratic Dialogue Workspace)** (`docs/mocks/symposium-dialogue.html`)
   - Left/top atmospheric stage featuring the **live interactive Dithered Socrates canvas** (with state switcher: Contemplative / Probing / Skeptical / Breakthrough + Light/Dark toggle + DialKit-style collapsible tuning drawer).
   - Center reading column (`max-width: 66ch`, `line-height: 1.5`) showing a real, authentic Socratic exchange (e.g., on Distributed Consensus / Raft or Eigenvalues) — one sharp question at a time, featuring **a T3-style inline interactive generative artifact embedded directly inside the chat turn** (e.g., an actually clickable/manipulable mini Raft partition simulator or interactive visual diagram that lets the user test a hypothesis and submit their prediction right in the chat!), plus a live subtle *Brain Diff* pill when evidence is recorded.
   - Collapsible right/bottom Epistemic Lens showing the current concept's 0–5 mastery bar, 4 cognitive facets (Recall / Explain / Apply / Critique), FSRS retrievability, and active misconception alert — tucked away cleanly until opened or subtly surfaced on change.
2. **Mock 2: The Brain Atlas (Epistemic Knowledge Graph & Frontier)** (`docs/mocks/brain-atlas.html`)
   - Interactive visual Knowledge DAG ("Stoas" & "Subjects") — **Diagrams > Text**.
   - Visually distinguishes:
     - **Verified Mastery (0–5)** (solid architectural nodes with segmented mastery rings)
     - **Inferred / Provisional** (dashed/translucent nodes with uncertainty halo)
     - **Decaying / Due for Review** (warm terracotta pulse showing FSRS retrievability drop)
     - **Active Misconception** (subtle fracture marker — click to inspect the shadow claim & counter-example)
     - **ZPD Frontier Path** (highlighted learning trajectory toward a chosen Goal)
   - Clicking any node opens a sleek inspector with Evidence Ledger timeline, Analogies to mastered domains, and "Summon Socrates to Probe" CTA.
3. **Mock 3: Design System & Dithered Socrates Playground** (`docs/mocks/design-system-playground.html`)
   - Inspired directly by Will Newton's *Prototype Playground* + Caleb Wu's DialKit & tokens philosophy.
   - Live Light/Dark semantic token showcase, typography (`66ch` / `150%` measure), mastery level visual grammar (0–5 + facets + FSRS decay), shadow elevation scale, and an **interactive Dithered Socrates Shader/Canvas Lab** with real-time DialKit sliders (dither algorithm: Bayer 4x4 / Atkinson / Stipple, dot scale, contrast, light angle, cognitive mood, randomize button!).
