# Agorá · Design system and motion

The [Symposium](mocks/symposium-dialogue.html) gives the learner one question. The [Brain Atlas](mocks/brain-atlas.html) shows where it sits among prerequisites. The [portrait lab](mocks/socrates-dither-playground.html) exposes the visual controls that stay out of the conversation.

## Material and type

Each standalone page owns the same semantic properties in `:root` and `[data-theme="dark"]`. In the application, share one stylesheet. Extract a component once a pattern has appeared three times.

| Role | Token | Athenian Marble | Nocturnal Symposium |
| --- | --- | --- | --- |
| Ground | `--bg` | `#f6f4ed` | `#191d1b` |
| Surface | `--card` | `#fffef9` | `#222723` |
| Primary ink | `--fg` | `#292b26` | `#f3eedf` |
| Secondary ink | `--muted` | `#68695f` | `#b7b8ac` |
| Hairline | `--border` | `#d9d7cc` | `#41483f` |
| Diagram line | `--line` | `#afafa1` | `#777e72` |
| Terracotta / wash | `--accent`, `--warm` | `#a74527`, `#f6e8dc` | `#fa9f78`, `#432e24` |
| Patina / wash | `--sage`, `--leaf` | `#396c5a`, `#e3eee5` | `#95ceaf`, `#263d32` |
| Portrait ground | `--theatre` | `#222923` | `#101512` |

- **Editorial.** Newsreader, Iowan Old Style, Georgia and Times. Use regular weight at 35–52px for the Stoa, 28px for a voice, 21px for an artifact title and 21–23px for the closing question.
- **Interface.** Inter or system sans. Dialogue runs at 15–16px, controls at 12–14px. Cap prose at 66ch with 1.5 leading. Diagrams may use the full column.
- **Evidence.** JetBrains Mono or system mono. Use 12px tabular figures for `4/5`, `S: 14.2d` and `R: 84%`. Reserve tracked 10–11px capitals for section labels. All fonts resolve locally.
- **Rhythm.** Use 4, 8, 12, 16, 24 and 32px intervals. Cap the main column at 1120px and the Symposium at 1020px. Below 931px its portrait moves above the dialogue. At 630px the Atlas rotates the reading direction from rightward to downward. Let content determine frame height.

### Elevation

| Plane | Treatment |
| --- | --- |
| Ground | No shadow. Use a 1px rule for changes of context. |
| `--key` | Inset highlight and short contact shadows. Use 7–8px corners on controls. |
| `--stage` | Stack 2, 13 and 32px blurs with negative spread on the wider layers. Use a 16px frame around a single artifact. |
| `--drawer` | Stack 6 and 42px blurs. Keep the selected concept visible beside the inspector when space allows. |

## Sculptural motion

The renderer samples a turned cranium, facial relief, curling locks, neck and folded cloth into a 420 × 450 depth buffer. The visible surface supplies normals and horizon occlusion. A moving key, fill and grazing rim light the stone before quantization. Atkinson diffuses one eighth of the error to each of six neighbors. The lab also offers ordered Bayer matrices and a clustered stipple threshold.

| State | Key offset | Contrast multiplier | Drift rate | Cue |
| --- | ---: | ---: | ---: | --- |
| Contemplative | 0° | 1.00 | 1.00× | Resting portrait |
| Probing | +24° | 1.12 | 1.60× | Partition or election |
| Skeptical | −67° | 1.28 | 1.25× | Reconsider a contradiction |
| Breakthrough | +10° | 0.94 | 2.30× | Lift midtones after the learner resolves it |

Ease light and pointer offsets exponentially with a 165ms time constant. The pointer shifts the key by up to 38° horizontally. Cap active rendering at 25fps and idle drift at 12.5fps. Skip hidden frames. Reduced motion stops drift and pulses and applies state changes immediately. Controls settle in 180ms and drawers enter over 260ms with `cubic-bezier(.2,.75,.22,1)`. Keep labels and focus rings visible without motion.

## Evidence and disclosure

- Five segments show level. Zero is unseen, one exposed, two following, three guided, four independent and five able to teach and defend edge cases. Keep Recall, Explain, Apply and Critique separate.
- A solid ring records verification. A dashed ring and halo mark inferred or provisional levels. Below 75% retrievability, add a terracotta pulse and expose the current value in the inspector. Mark an active misconception with a fractured dot. An arrowed terracotta route connects prerequisites to the goal. The goal label is a target, while its ring shows current mastery.
- Filters dim context and preserve geometry. Selecting a concept opens its evidence, retention curve, analogy and one optional probe. The illustrative curve follows the draft’s `R(t) = 1 / (1 + t / (9S))`. Label estimates explicitly. Escape closes the drawer and returns focus.
- Keep the Lens and portrait tuning closed initially. Show the complete dither controls only in the lab. Pair every color cue with geometry, text or an accessible name.

## Inline artifact contract

Frame the simulator inside Socrates’s turn. Use a title, term and reset in the header, a node diagram in the center and actions with a live event summary below. Reserve the final line of the turn for one question. Reveal prediction controls after the election. On an error, narrow the question before revealing the conflict.

The demo seeds a prior independent explanation and spaced recall. Only a first-pass application earns the simulated Log Matching change from 3/5 to 4/5. The unresolved claim belongs to Leader Election. Reset replays the network and retains attempt history. Reload starts a new fixture.

These pages keep their fixtures in memory. Production should mount generated content in a script-only sandbox, inject theme tokens, measure intrinsic height and validate interaction events in the host. The host records evidence and displays a Brain Diff only after the mastery engine adjudicates the turn.

## Locked visual direction (approved)

- **Primary Symposium & Atlas aesthetic**: **Direction A (Athenian Marble)** for Light mode + **Direction B (Nocturnal Symposium)** for Dark mode ([Paper explorations](https://app.paper.design/file/01M9P88GFKWQ1FYGRNKY5EXBE1), `docs/paper-exports/direction-a-marble.png` and `direction-b-nocturnal.png`).
- **Desktop web layout**: Left sculptural **Socrates astrolabe theatre** + live collapsible **Skill Mastery Spine** (from Direction B) paired with the calm `66ch` Socratic conversation column, inline **Agorá Stage** interactive Blockchain artifacts (SHA-256 bit-flip avalanche matrix, Merkle inclusion proof tree, UTXO double-spend trace, cumulative-work fork-choice simulator, build-by-hand chain verifier), `Brain Diff` pill, and progressive-disclosure **Epistemic Lens** drawer (from Direction A/B).
- **Platform priority**: Desktop web first (`apps/web`); dedicated native mobile app deferred to a future phase consuming the same Hono/OpenAPI/SSE daemon + `@agora/sdk`.
