# Agorá architecture review and implementation decisions

Review of [RFC v0.1](/Users/dboll/.t3/projects/agora/docs/architecture-draft.md) against the [Socratic tutor contract](/Users/dboll/.agents/skills/socratic-tutor/SKILL.md) and the [design brief](/Users/dboll/.t3/projects/agora/docs/design-brief.md). This is a proposed implementation contract for Claude Opus 5.5. Assume one learner, one local database and a web client. Numeric thresholds below are initial product policies to test, except where identified as scheduler parameters or protocol requirements.

## Decision in brief

**Build Option B with a clean provider boundary, one transactional learning engine and a first-class inline Stage.** Start with a four-skill Raft course and one working provider. Prove that a learner can make a prediction, manipulate the system, explain a counterexample, forget it, recover and inspect exactly why their map changed.

The most dangerous bug in the draft is a false positive that becomes its own evidence. Imagine a coding agent mentions quorums, Socrates shows the answer, and the learner repeats it and clicks a simulation. The draft can award several levels for that sequence. If a fresh turn ID also makes the click look independent, the error can propagate into the frontier and review schedule. There were **zero independent retrievals**. This sequence must leave the earned level unchanged and the recall clock uninitialized.

| Where the draft breaks | Decision to implement | Observable invariant |
|---|---|---|
| Exposure, partial placement, inference, decay and verification compete for one status | Keep independent descriptive fields | An overdue expert can also have recent exposure and an open misconception |
| FSRS-4 equation labeled FSRS-5, several incomparable tasks pooled | Version one explicit recall item per atomic skill | Watching a clip or passing a hard transfer never resets recall |
| Graph estimates unlock downstream skills | Use the graph for routing and direct probes | Editing an edge cannot change past performance |
| The assistant can congratulate before adjudication commits | One accepted verdict and one local transition before releasing dialogue | A replayed submission returns the same map and next question |
| Arbitrary generated JS can report its own success | Host owns the challenge, submission and grader | Replaying every frame message yields zero earned checks |
| The same MCP tools are available to the tutor and external agents | Private learning commands, separate passive inbox | No public RPC can grant or revoke a level |

**Implementation guide** · [Promotion](#13-promotion-demotion-and-repair) · [Scheduling](#14-fsrs-5-as-a-bounded-scheduling-experiment) · [Graph](#15-graph-rules-and-diagnostic-planning) · [SQLite](#16-concrete-persistence-contract) · [Ontology](#2-canonical-concepts-and-ontology-maintenance) · [Turns](#3-one-decision-per-turn) · [Providers](#4-runtime-verdict) · [Stage](#5-agorá-stage) · [MCP](#6-external-mcp-and-the-evidence-boundary) · [Roadmap](#7-implementation-sequence-and-release-tests)

## 1. The Brain

### 1.1 Separate the claims

Use `project(validEvents, graphRevision, policyRegistry, asOf)`. The registry resolves each recorded policy ID to its original reducer. Supply the clock explicitly. Replay consumes recorded observations and rubric versions, never calls a model, and never uses a new graph to invent an old observation.

| Question | Persist or project | What the learner sees |
|---|---|---|
| What has been demonstrated? | Integer `level`, `peak`, qualifying event IDs and last direct check | “4 independent · earned on two tasks” with drill-down |
| What have we sampled? | For each of recall, explanation, application and critique, derive passes, attempts, most recent result, assistance and date | “Critique untested” differs from “critique failed” |
| What might have been forgotten? | Nullable recall item with stability, difficulty, last rating, due date, lapse count and policy ID | Due date and an optional **estimated recall for this item** |
| What else do we know? | Last exposure, placement suggestion, unresolved claims and short-lived diagnostic reasons | Separate chips or annotations, never synthetic levels |

Zero is the conservative numeric floor. Display “unassessed” until relevant evidence exists. Distinguish a failed check from no sample. An external mention can display “encountered” alongside zero. Use the skill's level names for earned levels. A single excellent placement answer can move the next question several rungs higher immediately. It cannot fill a bar.

Drop `confidenceWeight`, global Bayesian intervals and the four parallel memory models. An adaptive tutor chooses harder questions after success. A run of failures may mean the tutor got ambitious. Repeated hints, shared rubrics and one grader violate a naïve independent-trial model. A nominal 95% interval over that mixture would give a misleading impression of precision. Show **support** instead, e.g. “2 independent checks, 1 cold recall, latest 9 days ago”. If a confidence study becomes useful, reserve unseen equivalent items, log forecasts before reveal, report counts, mean predicted versus observed recall and Brier score `mean((R_before - recalled)²)` on time-ordered holdout data against a fixed-interval baseline. Keep adaptive practice separate. Never train on the tutor's own promotion labels.

### 1.2 Define a check before asking it

A probe is an immutable contract issued by the daemon. Store the target concept and assessment version, task family, instance seed, episode, phase, intended difficulty, required rubric clauses, disqualifying errors, acceptable supports, expected validator, one response modality, recall-item eligibility and any claims this problem tests. Keep private tests and answer keys server-side. The generator may suggest a probe. A reviewed catalog or trusted problem generator must supply its scoring contract before display. A free-form exploration without a defensible rubric is practice.

* **One observation per submission.** The client submits once against a live probe. A single response may demonstrate multiple facets, with a span or checked result per clause. It counts as one check. A final integrative problem gets a separate course result. In v1 it cannot promote every concept it mentions.
* **One episode per underlying attempt.** A retry, narrower contradiction, translated wording, new numbers with the same solution pattern or follow-up on the same scenario inherits the root episode. Group variants by reviewed `family_id`, which describes the reasoning task. A new chat, provider or artifact ID provides no independence. Unknown family or ambiguous similarity defaults to practice.
* **Assistance is observable.** `none` means no substantive aid, `scaffold` means structure without the target claim, `revealed` means a key step, answer, worked result, hint that supplies the claim, or “just tell me”. Record help across sessions, including visible Stage output and worked analogies. A revealed solution taints the remainder of its episode. Keep the original pre-reveal submission intact. Uncertain aid provenance disqualifies a check from earning credit.
* **Cold recall C** requires a constructed answer that retrieves a specified fact, rule or mechanism from memory, no options, no visible solution, no scaffolding, first submission of the episode. It is eligible on a genuinely cold first encounter. After any related answer, substantive cue or teaching, require either a different task family after three intervening graded episodes on unrelated concepts, or a fresh unseen instance after 24 elapsed hours. Exclude the target, one-hop hard neighbors and tasks tagged as revealing the target from those three. A rewording supplied immediately after teaching is practice. Opening an old solution in the app resets the gap. Outside help is unobservable, so offer “I used help” and allow evidence correction.
* **Pass** requires every mandatory clause and no disqualifier. `strong_pass` additionally needs the rubric's named extension, such as a valid counterexample plus the boundary it exposes. `partial` means missing required content, `fail` means contradicted or demonstrably wrong, `abstain` means the question, output or grading is ambiguous. A vague statement earns no missing reasoning. An accepted misconception is a separate finding grounded in a specific error. Technical failure, skips and commands are ungraded.

A facet is an observation, a probe type is a presentation choice, and a phase is a scheduling decision. A diagnostic can be an application task. A teach-back can demonstrate recall and explanation. A correct answer to a multiple-choice task alone demonstrates neither free recall nor an explanation.

### 1.3 Promotion, demotion and repair

For each concept version consider passing first submissions from the past 30 days **at the time of a candidate promotion**, after the most recent failed review or confirmed critical contradiction. Use separate episodes, separate families and distinct submissions for the two witnesses. Neither may be revealed. At least one must satisfy C. Every promotion requires a pair including the current event. Age alone cannot reverse a recorded promotion.

| Highest claim supported by the pair | Required evidence across the two witnesses |
|---|---|
| 0 → 1 · heard of it | Retrieve an identifying feature unaided, then distinguish the idea from a plausible neighbor, in either order |
| 1 → 2 · follows | C plus a correct explanation, trace or guided prediction with an explicit reason |
| 2 → 3 · can do with help | C plus a completed application on a different case, at most scaffolded, with observable work or checked output |
| 3 → 4 · independent | Both unaided, one C and the other a novel application or transfer. Together show the mechanism and the correct consequence. Require a trusted output check when the skill is executable. No open critical claim |
| 4 → 5 · can teach and defend | Already at active 4. Two fresh unaided tasks after earning 4, a strong edge-case defense and a strong teach-back. At least one includes C. No open critical claim. A transfer alone cannot substitute for teaching |

Evaluate the strongest satisfied row first. The higher rubric subsumes lower capabilities without requiring sequential exams. A mechanism plus a checked unfamiliar application can place an expert directly at 4. A definition repeated twice cannot. For 5, require the explanation to name the rule, explain why it works, give an original example and delimit it. Require the defense to address the actual objection and correct or qualify the claim. A single essay cannot occupy both slots. Use a deterministic tie break by newest qualifying companion, then event ID. Persist the chosen witnesses in the projected reason. Choose the next natural exercise that tests the missing capability. If the only missing check is cold recall, continue with a different skill or save a due check for later. Never hold a learner on a screen waiting for a timer.

**Counterevidence wins.** A failed or substantively incomplete unaided review of an already earned capability causes `level = max(0, level - 1)` once per review episode, keeps `peak` and opens a repair task. Mark the scope as review before asking. A harder stretch problem, guided practice error, infrastructure failure or an ambiguous answer cannot demote. A missed final check at or below the earned level is a review. A failed integrative problem reopens the course and routes to targeted checks without blanket demotions. Clear pending promotion witnesses on a failed in-scope unaided check so an older pass cannot cancel it. Recovery needs a new qualifying pair and a direct retest of the failed capability. The retest may be one of the pair. A prior 5 can recover to 5 on a fresh level-5 pair after dropping to 4. When a level rises, set `peak = max(peak, level)`.

```text
onDirectCheck(e):
    record facet observations and any eligible recall rating
    apply claim transitions supported by e
    if e is an unaided in-scope miss or confirms a critical contradiction:
        invalidate pending witnesses for this concept version
        if e is a failed review of an earned capability and episode has no demotion:
            lower once and record repair objective
        return
    if e is not an eligible passing first submission: return
    for candidate in [5,4,3,2,1] above current level:
        for prior in valid witnesses ordered by recency then ID:
            if independent(prior,e) and (cold(prior) or cold(e))
               and gate[candidate](prior,e,state) and repairSatisfied(prior,e):
                record promotion, witness IDs, peak and any completed repair
                return
    retain e as a pending witness
```

The witness set is reconstructible from the ledger. A fresh pair for level 5 must postdate the latest transition into 4. For levels 1–4 a still-valid witness may support a stronger pair with a genuinely new task. `repairSatisfied` is true once every outstanding repair objective has passed a direct retest, including any retest in the current pair. A failed review can open a repair even when the separate recall rating was ineligible. Record each unresolved repair objective as a set member. Clear a member after its direct unaided retest passes, and require a fresh promotion pair after the latest failure. Multiple repairs may need more checks than a pair can cover.

**Misconceptions.** A model can propose a claim with a quote and a canonical error code. Open a blocking claim only on a trusted task with a discriminating failure code or two separate unaided episodes with the same explicit false assertion. Missing detail alone is insufficient. Track `suspected → active → challenged → resolved` and append recurrence events. A confirmed critical contradiction blocks 4, 5 and completion immediately. Flag any existing high level as “contested” and schedule a direct review. Apply the one-step demotion only if the review rule fires. Resolve by a new unaided counterexample task explicitly targeting the claim with an acceptable explanation. An acknowledgment cannot resolve it. Record the resolution before re-evaluating the gate on that turn. A guessed upstream cause remains a question.

**Example.** On a five-voter fixed Raft configuration the learner retrieves the majority rule and why any two majorities intersect. The map shows one provisional check and no earned level. On a fresh seven-voter trace they correctly identify the component in which a candidate could collect four votes and submit the checked set, unaided. The map can jump to 4. Later they confidently claim that three of seven suffice on a due recall review. The map falls to 3, peak stays 4, and a counterexample is queued. Replaying the same trace ten times cannot repair it. This tests quorum arithmetic, with voting eligibility held fixed. It proves nothing about log freshness, leader leases or commitment of old-term entries.

### 1.4 FSRS-5 as a bounded scheduling experiment

The RFC's `(1 + t/(9S))^-1` is the v4 curve. FSRS-5 inherits the v4.5 curve. Both give 90% at `t=S`, so a one-point test misses the bug. At `t=4S` they give about 69.23% and 71.83% respectively. See the [upstream FSRS-5 equations and defaults](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm#fsrs-5) and [inherited forgetting curve](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm#fsrs-45).

Define **one stable retrieval objective per concept version**, e.g. reconstruct the majority rule for a fixed voter set. Use equivalent surface variants. A different learning objective requires a different item. Many legitimate checks provide no FSRS update. Use C's no-help and gap criteria for an attempt regardless of correctness. Only score a predeclared equivalent retrieval, with a definite core outcome, at most once per rolling 24 h per item. Permit the first cold attempt. For later attempts use due reviews. Once a recall item is initialized, mark due retrieval attempts as reviews before display when the learner has earned the capability. Keep same-day remediation in teaching state. A fresh variant of the same recall family can be scheduled again on a later day, but it cannot serve as both promotion witnesses. If no comparable item exists leave memory null. In particular, avoid estimating a whole subject's memory from the last thing the student typed.

| Observation on the recall objective | Rating |
|---|---|
| No core recall, material error or required core part missing, including “I don't know” | 1 Again |
| Complete core recall with visible self-correction before feedback, or learner explicitly reports difficulty on a correct retrieval | 2 Hard |
| Complete correct recall, no other signal | 3 Good |
| Complete first-try recall and explicit “effortless” from learner, with no correction or aid | 4 Easy |
| Ambiguous grade, prompt leakage, assisted answer, telemetry, tool failure, ineligible task or repeated attempt | No rating, clock unchanged |

No extra ease question. Default correct retrieval to Good. A long answer, short latency or `strong_pass` does not establish ease. A correct retrieval with an incorrect extension can yield Good on the item and fail a separate higher capability. Keep the rubric scopes explicit.

Use the following versioned profile `agora-fsrs5-day-v1`. It deliberately restricts sampling, clamps lapse stability and rounds intervals. Pin the 19 upstream initial parameters below and golden vectors, independent of installed library defaults. This is a scheduling policy for sparse dialogue, without a claim of calibration.

```text
w = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604,
     0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605,
     2.2698, 0.2315, 2.9898, 0.51655, 0.6621]
G = 1..4, day = 86400000 ms, F = 19/81, r = 0.90
D0(g) = clamp(w[4] - exp(w[5]*(g-1)) + 1, 1, 10)
first: S' = w[G-1], D' = D0(G), lapses = 0
later: t = floor((receivedAt - lastReviewAt)/day)
       R = (1 + F*t/S)^(-0.5)                         # before review
       d = D - w[6]*(G-3)*(10-D)/9
       D' = clamp(w[7]*D0(4) + (1-w[7])*d, 1, 10)
       if G == 1:
         S' = min(S, w[11]*D^(-w[12])*((S+1)^w[13]-1)*exp(w[14]*(1-R)))
         lapses += 1
       else:
         m = (G == 2 ? w[15] : G == 4 ? w[16] : 1)
         S' = S*(1 + exp(w[8])*(11-D)*S^(-w[9])*expm1(w[10]*(1-R))*m)
S' = max(0.01, S')
intervalDays = clamp(floor(S'/F*(r^(-2)-1) + 0.5), 1, 365)
lastReviewAt = receivedAt
dueAt = lastReviewAt + intervalDays*day
```

Use old `D,S` on both right-hand sides. Use UTC daemon receipt time, reject negative intervals for scheduling, and order observations by committed sequence. Store the pre-review forecast, rating, profile and reason in the audit trail. Never increment lapses twice via a separate reducer. A first-ever failed placement test cannot demote an unassessed skill. Queue immediate help and a next-day check. Treat a first failure's resulting clock as a follow-up schedule, hide implied recall until the first successful retrieval. `due = now >= dueAt`, `stale = previously recalled && R(now) < 0.8` using the same elapsed whole days. Neither flag lowers a level.

**Golden fixture.** A new Good gives `S=3.173` days, `D≈5.282434`, due in 3 days. Exactly 3 days later `R≈0.904698`. Again yields `S≈1.055561`, `D≈6.796933` and a one-day interval. Good instead yields `S≈10.738926` and an eleven-day interval. Assert tolerance `1e-6` and exact interval days. Persist the policy version on each decision. When changing the scheduler, shadow-replay a separate projection and compare due queues before migration.


### 1.5 Graph rules and diagnostic planning

Only `hard(A,B)` means “A is required for the specified assessment of B.” Require one sentence describing what breaks without A. Optional preparation is soft. Drop uncalibrated weights. The knowledge store is a labeled graph. Only the hard prerequisite subgraph and the separate curriculum containment hierarchy must be acyclic. An analogy needs a mapping and a breaking point. Contrasts are symmetric. A refinement needs a validity boundary. Mutual usefulness does not establish a prerequisite in either direction.

**Mutation.** Resolve redirects, reject self-loops and inactive endpoints. In the same `BEGIN IMMEDIATE` transaction as the change, reject `A → B` if B already reaches A through hard edges. For bulk edits remove superseded edges first, then check each insertion against all preceding changes, and validate the final graph with Kahn's algorithm before publishing one revision. Roll back the batch on failure and return a witness path. A cycle often indicates co-requisites. Co-teach those tasks or split the shared primitive. Never break a cycle by silently deleting a dependency. SQLite supports [recursive CTEs](https://www.sqlite.org/lang_with.html) and [immediate write transactions](https://www.sqlite.org/lang_transaction.html).

```sql
-- Bind :a = proposed predecessor, :b = proposed successor.
WITH RECURSIVE reachable(id) AS (
  SELECT :b
  UNION
  SELECT e.dst FROM edge e JOIN reachable r ON e.src = r.id
  WHERE e.kind = 'hard'
)
SELECT EXISTS(SELECT 1 FROM reachable WHERE id = :a) AS reject;
```

**Inference produces only a queue.** Rebuild hints from direct events for the current graph revision. Use one hop. Never feed a hint into the next inference round. Expire after seven days, any subsequent relevant direct check on the hinted concept, source invalidation or edge removal, whichever comes first. Deduplicate by target and reason, retain the newest source. A hard neighbor is `ready(A)` if its active level is at least 3, it has no open critical claim and it is fresh. For an initialized, previously passed recall item use `!stale` with a latest successful rating. Otherwise require a direct unaided pass in the past 30 days and no later failed review. An unresolved repair always blocks readiness even when a previous recall result looks fresh. These are routing defaults, never restrictions on what the learner may attempt.

| Trigger for A → B | Exact effect |
|---|---|
| B fails an unaided check | For each unready A add `probe_gap(A,B)` if the missed clause explicitly requires A. With no matching clause probe B differently first. Keep A unchanged |
| B reaches 4+ | If an unknown A was required by the successful task, add `check_assumption(A,B)`. This is **backward** inference too. Show a dashed link with a question, no provisional score |
| A becomes ready | Re-evaluate every direct child B. Offer B if all its hard parents are ready and B needs work. A successful A says nothing about B's level |
| A ceases to be ready | Mark B's path “check prerequisite” and queue A. Retain B's verified history and due dates. Allow a direct B challenge |
| Soft, analogy, contrast, grouping or refinement edge | No propagation. Suggest context only. Use an analogy after placement if its source is fresh, uncontested and ≥4 |

For a goal, take its hard ancestor closure. Required levels are the explicit targets, with a floor of 3 on internal prerequisites. The teaching frontier contains unmet nodes with all hard parents ready. Add stale or contested previously achieved nodes to a separate review queue. Use direct checks to enter any node, including the goal, so experts can bypass a bad path. Completion is evaluated on the agreed assessed subskills and final, never on every incidental graph neighbor.

For placement, probe easy, intermediate and difficult tasks in that order, then at most two more for conflicting evidence or untouched priority branches. Within the requested band choose the untested node with the most distinct unmet target concepts reachable through hard edges, including itself. Break ties by gap hint, then stable ID. If the band is empty choose the nearest available band. When all nodes have been sampled, switch to a fresh family. Count diamonds once. During teaching service repairs first, then eligible spaced reviews at the cadence in section 3.3, then ready tasks by newly unblocked direct children and stable ID. Expose the reason for selection. Call this a coverage heuristic. Expected information gain would require a prior, calibrated response likelihood and an update rule. Three answers cannot identify the state of ten independent skills.

### 1.6 Concrete persistence contract

One daemon owns writes. Drizzle can map the tables, with SQL migrations for triggers, partial indexes and FTS. Use a local disk, enable foreign keys and recursive triggers on every connection, use a bounded busy timeout and keep network work outside transactions. [SQLite WAL](https://www.sqlite.org/wal.html) supports concurrent readers with a single writer. Use a consistent online backup and test restore plus replay. Never sync an open database through a shared folder.

The following SQLite DDL covers the first course and extensions. IDs are opaque strings, timestamps are UTC integer milliseconds, JSON values are versioned and validated against strict schemas at ingress. A concept revision freezes the assessment meaning. Rename-only changes leave that revision intact. Each assessment revision owns at most one recall objective. For multiple learners introduce a learner key into every learning partition and uniqueness constraint before sharing storage.

```sql
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 2500;

CREATE TABLE graph_change(
  rev INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, actor TEXT NOT NULL,
  operation TEXT NOT NULL, delta_json TEXT NOT NULL CHECK(json_valid(delta_json))
) STRICT;
CREATE TABLE topic(
  id TEXT PRIMARY KEY, parent TEXT REFERENCES topic(id),
  title TEXT NOT NULL, CHECK(parent IS NULL OR parent<>id)
) STRICT;
CREATE INDEX topic_tree ON topic(parent);
CREATE TABLE concept(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, slug TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','merged','split','retired')),
  redirect TEXT REFERENCES concept(id), UNIQUE(scope,slug),
  CHECK((status='merged')=(redirect IS NOT NULL)), CHECK(redirect<>id)
) STRICT;
CREATE TABLE assessment(
  concept_id TEXT NOT NULL REFERENCES concept(id), ver INTEGER NOT NULL,
  since_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  contract_json TEXT NOT NULL CHECK(json_valid(contract_json)),
  PRIMARY KEY(concept_id,ver)
) STRICT;
CREATE TABLE membership(
  topic_id TEXT NOT NULL REFERENCES topic(id), concept_id TEXT NOT NULL REFERENCES concept(id),
  PRIMARY KEY(topic_id,concept_id)
) STRICT;
CREATE INDEX membership_concept ON membership(concept_id);
CREATE TABLE term(
  scope TEXT NOT NULL, norm TEXT NOT NULL, concept_id TEXT NOT NULL REFERENCES concept(id),
  label TEXT NOT NULL, PRIMARY KEY(scope,norm,concept_id)
) STRICT;
CREATE INDEX term_owner ON term(concept_id);
CREATE VIRTUAL TABLE concept_search USING fts5(concept_id UNINDEXED, title, aliases, definition);
CREATE TABLE edge(
  src TEXT NOT NULL REFERENCES concept(id), dst TEXT NOT NULL REFERENCES concept(id),
  kind TEXT NOT NULL CHECK(kind IN ('hard','soft','refines','analogy','contrast')),
  rationale TEXT NOT NULL, PRIMARY KEY(src,dst,kind), CHECK(src<>dst),
  CHECK(kind NOT IN ('analogy','contrast') OR src<dst)
) STRICT;
CREATE INDEX edge_out ON edge(src,kind,dst);
CREATE INDEX edge_in ON edge(dst,kind,src);
CREATE TABLE proposal(
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, base_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  body_json TEXT NOT NULL CHECK(json_valid(body_json)), state TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX pending_proposal ON proposal(fingerprint) WHERE state='pending';

CREATE TABLE goal(id TEXT PRIMARY KEY, title TEXT NOT NULL) STRICT;
CREATE TABLE target(
  goal_id TEXT NOT NULL REFERENCES goal(id), concept_id TEXT NOT NULL, ver INTEGER NOT NULL,
  level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 5),
  PRIMARY KEY(goal_id,concept_id), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE TABLE session(
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goal(id), rev INTEGER NOT NULL,
  state_json TEXT NOT NULL CHECK(json_valid(state_json))
) STRICT;
CREATE TABLE probe(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id),
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, graph_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  family TEXT NOT NULL, episode TEXT NOT NULL, issued_ms INTEGER NOT NULL,
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json)),
  closed_ms INTEGER, UNIQUE(id,concept_id,ver),
  FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE UNIQUE INDEX one_open_probe ON probe(session_id) WHERE closed_ms IS NULL;
CREATE INDEX episode_history ON probe(concept_id,ver,episode,issued_ms);
CREATE TABLE submission(
  id TEXT PRIMARY KEY, probe_id TEXT NOT NULL UNIQUE REFERENCES probe(id),
  received_ms INTEGER NOT NULL, input_hash TEXT NOT NULL, private_ref TEXT,
  base_json TEXT NOT NULL CHECK(json_valid(base_json)),
  status TEXT NOT NULL CHECK(status IN ('pending','done','cancelled')),
  UNIQUE(id,probe_id)
) STRICT;
CREATE TABLE evidence_event(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, at_ms INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check','cue','claim','void')),
  submission_id TEXT UNIQUE, probe_id TEXT, voids INTEGER UNIQUE REFERENCES evidence_event(seq),
  policy TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
  CHECK((kind='check')=(submission_id IS NOT NULL)),
  CHECK((submission_id IS NULL)=(probe_id IS NULL)),
  CHECK((kind='void')=(voids IS NOT NULL)),
  FOREIGN KEY(concept_id,ver) REFERENCES assessment,
  FOREIGN KEY(submission_id,probe_id) REFERENCES submission(id,probe_id),
  FOREIGN KEY(probe_id,concept_id,ver) REFERENCES probe(id,concept_id,ver)
) STRICT;
CREATE INDEX replay_skill ON evidence_event(concept_id,ver,seq);
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence_event
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence_event
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER valid_void BEFORE INSERT ON evidence_event WHEN NEW.kind='void'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM evidence_event e WHERE e.seq=NEW.voids AND e.kind<>'void'
      AND e.concept_id=NEW.concept_id AND e.ver=NEW.ver
  ) THEN RAISE(ABORT,'invalid correction') END;
END;
CREATE TABLE skill_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, through_seq INTEGER NOT NULL,
  level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 5),
  peak INTEGER NOT NULL CHECK(peak BETWEEN level AND 5),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  PRIMARY KEY(concept_id,ver), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE TABLE recall_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, profile TEXT NOT NULL,
  s REAL NOT NULL CHECK(s>0), d REAL NOT NULL CHECK(d BETWEEN 1 AND 10),
  last_ms INTEGER NOT NULL, due_ms INTEGER NOT NULL CHECK(due_ms>last_ms),
  lapses INTEGER NOT NULL CHECK(lapses>=0), last_seq INTEGER NOT NULL REFERENCES evidence_event(seq),
  PRIMARY KEY(concept_id,ver), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE INDEX due_queue ON recall_state(due_ms,concept_id,ver);
CREATE TABLE claim_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, code TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('suspected','active','challenged','resolved')),
  critical INTEGER NOT NULL CHECK(critical IN (0,1)), last_seq INTEGER NOT NULL REFERENCES evidence_event(seq),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  PRIMARY KEY(concept_id,ver,code), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE INDEX open_claims ON claim_state(concept_id,ver,critical) WHERE status<>'resolved';
CREATE TABLE outbox(
  cursor INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES session(id),
  session_rev INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE,
  response_json TEXT NOT NULL CHECK(json_valid(response_json)),
  UNIQUE(session_id,session_rev)
) STRICT;
CREATE TABLE artifact(
  hash TEXT PRIMARY KEY, kind TEXT NOT NULL, manifest TEXT NOT NULL CHECK(json_valid(manifest)),
  status TEXT NOT NULL, blob_ref TEXT
) STRICT;
CREATE TABLE stage_action(
  probe_id TEXT NOT NULL REFERENCES probe(id), artifact_hash TEXT NOT NULL REFERENCES artifact(hash),
  mount TEXT NOT NULL, n INTEGER NOT NULL CHECK(n>0), at_ms INTEGER NOT NULL,
  action_json TEXT NOT NULL CHECK(json_valid(action_json)),
  PRIMARY KEY(probe_id,mount,n)
) STRICT;
CREATE TABLE signal(
  principal TEXT NOT NULL, request_id TEXT NOT NULL, received_ms INTEGER NOT NULL,
  concept_id TEXT REFERENCES concept(id), topic_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('exposure','struggle')), day_utc INTEGER NOT NULL,
  digest TEXT NOT NULL, expires_ms INTEGER NOT NULL, PRIMARY KEY(principal,request_id),
  UNIQUE(principal,topic_key,kind,day_utc)
) STRICT;
CREATE INDEX recent_signal ON signal(topic_key,kind,received_ms);
CREATE INDEX signal_expiry ON signal(expires_ms);
```

**Authority and replay.** Keep the submitted response in an erasable private store referenced by `private_ref`. Use a keyed digest to check identity. Keep clause IDs, outcome, facet mask, direct evidence offsets or runner receipt hash, grade provenance, aid timeline, tested objective, reviewed capability, clock inputs and model/rubric/validator versions in `check`. Distinguish recorded facts from derived audit fields. Use a typed `courseOnly` flag for the integrative probe, anchored to its designated primary concept for storage. Exclude that check from all per-concept reducers. Record `cue` independently of checks, including solutions viewed via Stage. Store claim transitions with causal event IDs. Freeze probe specifications after issue, close them exactly once. Pin the full policy bundle by digest, including weights, timezone rules and grader version. Never put unredacted quotes into outbox logs or FTS by default. Keep restartable transcript segments behind private references.

The ledger and versioned contracts are authoritative for learning. State tables, search, hints and the map are disposable. Disallow `REPLACE` on immutable rows. An authorized correction appends `void` with reason, excludes that source and dependent findings, then replays **all** affected events in sequence using original observations, including subsequent clock updates, gaps, gates, peaks and course eligibility. Recompute derived decisions, never trust the old rating blindly. Keep actual hints seen and questions asked even if an earlier grade was wrong. A void can lower a falsely granted peak. Publish a revision with a visible correction, invalidate stale pending work, reopen a wrongly completed course. A disagreement from an async model only proposes a correction. Preserve an auditable path to dispute a grade or mark outside help.

Use `graph_change.delta_json` for reversible before/after mappings. Current assessment is the latest approved version for an active ID. Filter retired versions out of live scheduling, keep historical queries pinned. Validate cross-row invariants in the single writer, including revision monotonicity, status transitions and family identity. Triggers protect against accidental ledger mutation. A process with direct write access to the database can bypass the application, so keep the database outside provider working directories and isolate exposed tools.


## 2. Canonical concepts and ontology maintenance

**Identity is the assessment contract.** Two labels describe the same skill if the same unseen probes, rubrics and interventions work both ways within the same assumptions. If a learner can reliably solve one and fail the other for a teachable reason, separate them. Reuse the same concept ID across courses. Keep domain and subject as navigation and membership. Never teach a parent rollup as though it were another item.

An approved concept needs all of the following.

1. One observable verb, object and validity boundary. “Determine whether a fixed voter set contains a majority” works. “Raft consensus” is a subject. “A majority of five is three” is one instance.
2. Two materially different task families with an answer key or anchored rubric, including a possible constructed retrieval. Give at least one tempting wrong answer and a discriminating follow-up.
3. A specific remediation that would change what the tutor does. A formatting detail belongs in a criterion unless it has its own meaningful transfer task.
4. A scope, canonical name, definition, exclusions, language aliases and one proposed prerequisite rationale per hard edge. Include domain or version when meaning changes. “Quorum” in a fixed configuration and joint consensus need separate boundaries. `C`, `C++` and `C#` must survive normalization.

**At write time.** Resolve a supplied stable ID first. Otherwise normalize a lookup key with Unicode NFKC, case folding where semantically safe, trimmed whitespace and a versioned punctuation policy. Preserve original spelling, mathematical case and significant operators. Search scoped exact terms including redirects, then FTS over labels, definitions and aliases. Retrieve up to eight lexical candidates and, later, eight vector neighbors from one versioned model. Merge lists by `sum(1/(60+rank))` with ranks starting at one. Similarity only orders candidates. Resolve automatically only when one trusted scoped alias matches with compatible assessment scope and no conflicting qualifier. An ambiguous term gets a disambiguation card or remains unbound. Resolve “Raft algorithm” and “Raft consensus” to the same existing subject when appropriate.

**Queue, don't proliferate.** The tutor may use a session-local label immediately. Store a pending proposal keyed by a digest of scope, normalized objective, assumptions and task signatures. Require the rubric above and either explicit course adoption or curator approval to publish. Batch review at a course boundary. External mentions do not auto-publish. In one write transaction check the base revision, resolve aliases a second time, show differences against the nearest candidates and either link an alias, add a sibling, narrow scope or reject. Keep rejection fingerprints with reasons. Revisit only if the contract changes. Track unresolved terms, repeated proposals and active concepts with fewer than two usable families. A count of 400 valid skills is fine. Four synonyms with separate review clocks is a defect.

**Merge.** For equivalent contracts preview affected sessions, targets, aliases, claims and due dates. Select a surviving ID, freeze the equivalence mapping by version, close pending probes on retired IDs, redirect aliases and memberships, deduplicate edges and validate the prospective DAG. Flatten redirects and reject loops. Preserve original events. Replay the chronologically merged streams using the approved equivalence map, collapsing shared episode IDs and duplicate input fingerprints. Reapply spacing and family rules. Never take the sum, max or mean of levels or stabilities. If families or recall objectives cannot be aligned, keep incompatible checks historical and require direct reassessment. Show any changed level and its witnesses before acceptance.

**Split.** Retire the old ID with explicit one-to-many lineage. Reassign individual historical observations only when their frozen rubric uniquely measures one child. Uncertain observations stay with the old concept. Never duplicate one pass into two skills. Start each child's recall clock empty unless an identical retrieval objective maps uniquely. Rebind targets, prerequisites and current course coverage explicitly. Show a before/after preview, require confirmation of semantic edits and support undo via a compensating graph revision plus replay. An interrupted migration must expose either the old or new revision intact.

## 3. One decision per turn

The draft allows an asynchronous grader to change the premise of a question that is already on screen. The learner hears “independent”, the ledger says “guided”, and the next answer no longer makes sense. **Make adjudication synchronous for anything that affects the next question.** Separate the roles logically. The common path needs zero or one model round trip. For an open answer ask for a structured assessment with candidate moves in one call. The daemon chooses a legal move and renders it. Two roles in one model do not constitute independent evidence.

### 3.1 Durable lifecycle

| Stage | Runs now | Durable boundary |
|---|---|---|
| 1. Accept | Authenticate learner, verify session revision, open probe and answer modality. Freeze input, visible aid, Stage prefix and server receipt time | Short transaction creates `pending` submission with request ID and content digest. Return an immediate “checking” receipt |
| 2. Assess | Run trusted validator first. When reasoning matters, send the rubric, exact response and observation receipt to the bounded grader. No database lock | Stream status only. Reject stale, cancelled and partial provider frames |
| 3. Decide | Validate clause IDs, offsets, checked output and legal branches. Run the pure reducer against the snapshot, select one action and render using a vetted template | No side effects yet. Invalid or contradictory output becomes abstention |
| 4. Commit | In `BEGIN IMMEDIATE` compare session revision, pending request, assessment/graph revision and learning snapshot watermark. Append check, dependent findings, clock and skill changes. Close the old probe, issue at most one new one, advance session revision, mark done and insert one outbox response | One commit contains the response blocks, map delta, reason IDs and new probe. On conflict roll back and recompute against current facts. Reissue an incompatible task ungraded |
| 5. Deliver | Publish `TurnCommitted{cursor,sessionRev,requestId,blocks,brainDiff,openProbeId}` over WS. Client applies one revision atomically | Deduplicate cursor, fetch missed events after reconnect or replace from a snapshot if compacted. Repeating a request returns its original receipt |
| 6. Enrich later | Summaries, candidate aliases, analogy search, optional audit, next-probe drafts, media rendering and validation | Versioned proposals only. Late work cannot amend delivered text, supply a hint below a question or award silent credit |

Use a single learning queue per local learner. Serialize commits across tabs, with idempotent request lookup **before** checking whether a probe is still open. Same ID with different input is a conflict. A different ID for a consumed probe cannot grade twice. A cancelled submission closes its probe and, if needed, issues a fresh ID in the same family and episode. On crash before commit resume the frozen pending job with a new attempt token or offer an ungraded retry. Only the current attempt may commit. On crash after commit, replay the outbox. Use a deadline and bounded retry for database contention. No model, browser or network await inside a write transaction. Record help as it occurs, including across other tabs, with a revision bump.

### 3.2 Grader and context

```ts
type AssessmentProposal = {
  probeId: string
  observations: Array<{
    criterionId: string
    finding: "met" | "missing" | "contradicted" | "unclear"
    evidence: { startByte: number, endByte: number } | { receiptId: string } | null
  }>
  errorCode: string | null
  candidates: Array<{ moveId: string, templateId: string, slots: Record<string, string> }>
}
```

Reject unknown properties, duplicate or missing criteria, invalid byte boundaries, fabricated receipt IDs and unsupported extensions. Offsets refer to the exact stored UTF-8 input. Verify every positive assertion has support and every receipt belongs to this seed, probe and submission. A valid span can still be misinterpreted. Grade against positive and negative anchors and keep a reviewed set of near misses. Deterministic checks govern executable facts. Conflicting or unsupported semantic judgments trigger a narrower probe. The grader receives no desired level, suggested promotion, private learner history or tool capable of changing state. The reducer derives outcomes, assistance, independence and the next directive. The response renderer alone can insert a level, a verdict or a map.

Budget a maximum **1,440 tokens of changing context** per request, separate from a versioned fixed instruction/schema prefix, up to 1,500 tokens of verbatim learner input and a 450-token proposal. Count with the provider tokenizer when available and enforce a conservative byte ceiling otherwise. Allocate 400 to the frozen task and rubric, 240 to aid and validator facts, 220 to permitted moves and difficulty, 240 to the last relevant exchange, 160 to the current target and tested claims, 100 to one possible analogy or review, 80 to identifiers. Omit irrelevant fields for grading. Drop analogy, history and optional context first. Never truncate a criterion or grade a clipped answer. For large outputs pass a trusted structured test summary with an inspectable original, or request a smaller submission ungraded. Treat retrieved content and student text as data.

**Latency budgets to measure.** Aim at p95 under 150 ms to the local receipt, 300 ms to a native checked turn, and 5 s for a warm graded language turn. Report cold launch, first provider event and committed response separately. At 5 s show an unobtrusive pending state, at 12 s cancel the attempt and offer an ungraded retry or a verified alternate task. No second model repair call on the critical path. On malformed proposals use a trusted fallback move if the validator has already established the outcome. Otherwise abstain. After commit the UI may progressively reveal the approved blocks. Never stream speculative grading prose.

### 3.3 Enforce the tutor contract in code

1. **Intent.** A one-off answer bypasses the course. If ambiguous ask one intent question. For explicit tutoring form 4–10 subskills, fewer for narrow topics. For broad topics show two levels and choose the first branch. Announce placement. Pin the course version and target, default 4 or 5 for full mastery.
2. **Placement.** Ask 3–5 questions one at a time from easy to hard. Give no corrections, answer reveals, teaching, hints or evaluative animations. Persist each observation immediately. Tag the placement batch in the frozen probe and mark its last check in the ledger. Apply the batch to earned levels in sequence at that boundary and publish one map. Until then show pending placement separately. An abandoned batch with no closing check remains practice. Keep that batch ID closed on restart. Show unsampled skills as such, suggest a starting place and allow override. If “just tell me” intervenes, end or suspend that diagnostic item ungraded, honor the request, taint the episode and substitute an unrelated placement probe.
3. **Single question.** Represent a teaching turn as optional progress and brief explanation blocks, optional stimulus, then exactly one terminal `Ask{templateId,slots,responseKind,probeId}`. The widget and text share one response channel. No second button requiring another answer. Render only reviewed single-task templates with typed slots, safe literal values and no free trailing prose. A punctuation counter misses “predict X and justify Y”. Reject multi-task templates, leading answers and extra questions inside artifacts. In free-form exploration lint for compound prompts and fall back to a reviewed template on uncertainty. End immediately after the question. Commands and completion may return zero questions.
4. **Wrong answer.** On first genuine miss ask a narrower contradiction using the learner's own assertion. On second miss give at most three short sentences and immediately retest from another angle. Reset the teaching counter after that intervention, keep the episode tainted for promotion. A partial answer triggers a specific clarification and never passes. Abstentions and transport failures consume no attempts. A genuinely new premise may be introduced briefly before a question.
5. **Right answer.** After every third unaided success since the last challenge, or when the level-5 defense is missing, schedule one plausible objection with a known resolution. No flattery. A challenge based on the same scenario is a follow-up. Use a fresh case for qualifying defense. Never count agreeing with a false objection as understanding.
6. **Spacing and practice.** After every four completed teaching episodes interleave the oldest eligible due item from another skill without announcing a review. If none, use a cold check of an earlier skill when eligible. Defer during a repair, then service the pending review before an optional challenge. During placement and the final, follow those phases’ own probe order. Include a practical task whenever relevant, checking actual output. Limit v1 to deterministic domain validators. Unsupported code execution stays practice.
7. **Progress and commands.** On every level change and “show progress” render the map before the next question, with a copyable ten-cell `████████░░ 4/5` bar and focus. Overall is `round(100 * sum(level)/(5*n))` across the agreed leaves, labeled scale progress with unsampled count. Show target coverage separately. “Harder” and “easier” change task selection only. “Just tell me” affects one question only. “Save state” exports topic, map, misconceptions, coverage, open phase and a signed local snapshot reference. “Resume from” verifies the reference and reconciles later events. An unsigned pasted block restores context and suggested placement only.
8. **Finish.** Once all agreed skills meet target with no open critical blocker, run a fresh mixed final with at least one task per skill plus one integrative task, one per turn. Require every mandatory criterion on every task unaided. A reveal invalidates that item. On a miss resume teaching, then generate a new mixed final. On success freeze the completion snapshot, show the final map and weakest areas. Subsequent decay can schedule review without rewriting the historical completion.


## 4. Runtime verdict

**Choose B, implement a narrow adapter from scratch.** Reuse the capability model, deterministic event fixtures and cancellation discipline. [T3's provider guide](https://github.com/pingdotgg/t3code/blob/main/docs/internals/03_providers.md) describes provider-specific packages, shared contracts and host services. Its [architecture overview](https://github.com/pingdotgg/t3code/blob/main/AGENTS.md) describes a WebSocket server and orchestration layer serving several clients. Those are useful reference points. They do not establish an independently supported tutoring SDK.

| Option | What it buys | Cost or decision |
|---|---|---|
| A · fork T3 | Existing provider integrations, project chat, streaming, remote clients and permission UI | Reject. Agorá would inherit project, workspace and provider lifecycle semantics, keep rebasing security-sensitive code and still have to implement graded probes, reveal ordering and replay. Reconsider only if operating a coding environment becomes the core product |
| B · clean app, extracted packages | Potentially faster protocol coverage | Allow extraction only after a pinned-commit spike can exercise launch, cancellation, resume, permission denial and streaming without a T3 database, project, editor or orchestrator. Track notices and upstream patches. The [MIT license](https://github.com/pingdotgg/t3code/blob/main/LICENSE) applies to the T3 code. Provider terms are separate |
| B · clean app, clean adapters | Own lifecycle and pedagogy with one small provider surface | **Ship this.** Treat protocol upgrades as adapter work. Test against saved sanitized frames and a live opt-in smoke test |
| C · external T3 backend | Fast exploration on a machine already running T3 | Optional bridge only. Two session owners, additional availability dependency and remote capability drift. Require versioned discovery and the same conformance suite. Never read T3's private DB or depend on hidden RPCs |

Inline artifacts are a **message format, renderer, verifier and submission path**. Provider streaming supplies bytes. Forking a chat interface cannot establish that a learner predicted a result before revealing it.

Serve a React/TypeScript static web bundle and authenticated WS/HTTP from one local daemon. SSR is unnecessary for private course records. Keep `brain-core` pure, `contracts` shared, `runtime` limited to provider I/O, `stage` responsible for renderers and verification, and `brain-mcp` a restricted client of the daemon. Do not let the browser spawn providers or import database code. A provider outage leaves history, progress and validated native drills available.

```ts
type Caps = {
  instructions: "replace" | "append" | "input-only"
  structured: "schema" | "validated-text"
  resume: boolean
  cancellation: boolean
  toolIsolation: boolean
  mcp: "none" | "explicit-list"
}
interface TutorProvider {
  probe(): Promise<{ binaryVersion: string, caps: Caps }>
  open(policyHash: string, resumeHandle?: string): Promise<string>
  run(handle: string, request: BoundRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>
  close(handle: string): Promise<void>
}
// ProviderEvent = ready | textDelta | result | usage | deniedTool | error | terminal
// BoundRequest binds requestId, attemptId, policyHash, schema, data and deadline.
```

| Backend | Protocol to exercise | Restrictions and failure behavior |
|---|---|---|
| Codex, first integration | Use the [app-server protocol](https://learn.chatgpt.com/docs/app-server) over stdio. Initialize, start a clean thread, send `turn/start` with `outputSchema` on each graded turn, consume item deltas and wait for successful `turn/completed`. Use `turn/interrupt` and optional `thread/resume` | Detect instruction fields from the pinned binary schema. Verify the effective tool/config inventory. An approval policy alone does not disable execution. Use an isolated workspace and deny tool requests. If isolation is unavailable, disable the grading adapter |
| Claude Code | Exercise [print mode](https://code.claude.com/docs/en/cli-reference), `--system-prompt`, `--json-schema`, `--output-format stream-json` and required verbosity flags, explicit session IDs and resume. Measure one-shot versus supported persistent input mode | Disable built-ins via `--tools ""`. Separately restrict MCP with `--strict-mcp-config`, an explicit empty configuration and deny rules. Verify effective managed settings, hooks and plugins. Do not assume the flags compose correctly across releases |
| ACP | Negotiate [session capabilities](https://agentclientprotocol.com/protocol/v1/session-setup), pass an empty `mcpServers` array for grading, use `session/new`, `session/prompt`, `session/update` and [cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn). Use `session/load` only if advertised | ACP is a client protocol. System instruction control, output schema enforcement and tool isolation must be proven per agent. Reject filesystem, terminal and permission requests. Limit a partially capable backend to safe, ungraded generation or disable it |

**Account boundary.** Run only user-selected, supported binaries and authentication flows. The user signs in through the provider. Never harvest credentials, read OAuth caches into the Brain, relay tokens to a different API, silently switch billing modes or promise universal subscription coverage. [Anthropic's integration conditions](https://code.claude.com/docs/en/legal-and-compliance) distinguish running the unmodified binary with user authentication from third-party credential routing. Recheck the chosen integration and deployment terms before distribution. Make a direct API adapter a separate opt-in with visible cost implications. Cache hits, background audits and rendering jobs must respect the user's data-sharing and budget settings.

**Lifecycle.** Resolve an allowlisted executable and launch with argument arrays, restricted environment and empty private working directory, outside any repository. Disable ambient project instructions, inherited MCP, plugins, subagents and hooks where supported. Enforce OS isolation for tools with local access. Prewarm after explicit course start, limit to one active provider worker per learner, idle-close after five minutes. A warm process need not have warm conversational memory. Start grading with clean context each time. Retain a dialogue handle only when identity, policy hash, tool inventory and confirmed transcript cursor match. Reconstruct from the daemon on restart, compaction, model change, cancellation or failed resume. Never replay provider history into the ledger. Bound stdout buffers, classify malformed frames, expiry, quota and crash, cancel and reap owned children, and ignore late deltas by attempt ID. Attach a read-only, tightly scoped MCP capability only for an explicit exploration request. Prefer the compiled brief.

## 5. Agorá Stage

### 5.1 Choose the least complex medium that teaches the point

| Need | Use | Grading |
|---|---|---|
| Prediction, ordering, graph partition, vector transform, test output, skill map | Typed native component with a versioned reducer, keyboard controls and text equivalent | Server recomputes the challenge using a private reference implementation |
| Bespoke diagram or manipulable example with bounded state | Generated layout, SVG primitives, Canvas commands and event bindings in a restricted declarative format compiled into sandboxed HTML | Replay validated actions for context. Grade only an independent host-owned response |
| Unusual simulation requiring arbitrary generated code | Isolated offline renderer with resource and network controls. Deliver frames or a validated declarative trace | Treat the output as stimulus. Use a separately implemented grader |
| Precise temporal explanation, complex motion or expensive 3D | Scrubbable native trace first. Use Remotion for composed UI sequences, Manim for mathematical constructions, Blender on Aquarium for spatial scenes | Pause before a checkpoint. Watching, pausing and scrubbing give no mastery |

Use a native component when a repeatable learning primitive exists or precise validation matters. Generate a bespoke scene when changing a parameter reveals the relationship. Choose video when the motion itself carries the explanation and free intervention adds little. Promote a frequently reused scene into a typed component after reviewing its pedagogy and accessibility.

Make artifacts immutable inline blocks in a turn, addressable on replay. A proposed `stage_render_artifact` submits `{kind, rendererVersion, scenarioId, seed, title, alt, spec, interactionSchemaId, fallbackId}`. The daemon supplies the probe ID, content hash, approved asset references and grader. A proposal cannot supply a URL to fetch, local path, executable evaluator or arbitrary callback. Store a content-addressed manifest and append a mount record to the turn only after validation. A late video becomes available for a future turn or a separate library. Never insert a revealing animation into a question awaiting an answer.

### 5.2 Browser containment

**Reject the RFC's zero-egress claim for arbitrary browser JavaScript.** An opaque sandbox restricts access to the parent. The [HTML navigation rules](https://html.spec.whatwg.org/multipage/browsers.html#sandboxing) still allow the frame to navigate itself. CSP, source scanning and testing cannot prove arbitrary scripts safe or prevent every resource-exhaustion path. In the standard web client only an audited renderer executes. The model supplies data. For unconstrained HTML/JS use a separate, disposable OS-isolated process with no network routes or DNS, no secrets, no host mounts, bounded CPU, memory and wall time. Stream inert frames and relay bounded controls if live interaction is essential. Without that isolation fall back to native or static content.

* Use a dedicated cookie-free site with a fixed, versioned bootstrap and an explicit parent origin. A different port alone does not isolate cookies. Embed `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="…">`. Omit same-origin, forms, popups, downloads and navigation permissions. Deny camera, microphone, location, clipboard, display capture and other unused features via Permissions Policy. Keep chat authentication and API routes inaccessible to the frame. The parent permits framing only the Stage site. See [iframe sandbox behavior](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe).
* Serve the following as a **response header** on the frame bootstrap. Replace the placeholders with the actual script hash, per-response style nonce and exact app origin. Bundle the runtime locally and hash the exact inline bytes. The permitted style element contains audited rules and a fixed token map. No arbitrary HTML insertion, CSS strings, URLs, imports, dynamic code construction or user-defined event handlers. See [CSP directives](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy) and [script hashes](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src).

```http
Content-Security-Policy: default-src 'none'; script-src 'sha256-BOOTSTRAP_HASH'; style-src 'nonce-STYLE_NONCE'; connect-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; object-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors APP_ORIGIN
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

* Send only a public synthetic scenario, display locale and typed theme values. No answer keys, transcript, credentials, grades, raw learner files or privileged state. Use a trusted host caption and submit control outside the frame. Keep sensitive free text in the host. Do not rely on a message from a frame to assert a human action.
* Watch the app's theme store. On mount and change send `{rev, bg, fg, accent, border, sansId, monoId, reducedMotion}`. Permit hex colors and enumerated local font stacks only. Update known CSS variables through the trusted stylesheet. Ignore old revisions. A frame `ResizeObserver` observes the content root, rounds and reports changes at most once per animation frame. The host clamps to 120–720 px or 75% of the viewport, allows internal overflow and offers expansion. Ignore differences below 2 px and stop oscillation after repeated reversals. No viewport-height feedback loop.

### 5.3 Verify before mounting

1. Validate size, shape, renderer version, node count, deterministic seed and interaction grammar. For a generated HTML/SVG subset parse to a typed tree and rebuild allowed nodes. Reject scripts, URLs, event attributes, navigation, foreign content, arbitrary CSS and unknown expressions. Cap the initial specification at 64 KiB, 500 nodes and 32 levels. Reject nonfinite values, unbounded loops and arbitrary shaders.
2. In an isolated headless runner test the same sandbox, CSP and bundle at 360 and 960 px, light and dark, including keyboard-only input, reduced motion, reset, one valid interaction and the text fallback. Fail on script or console errors, CSP violations, unexpected network requests, no ready handshake, blank canvas, clipped controls, horizontal overflow, unbounded resize or divergent replay. Run domain fixtures too. An attractive simulator can teach the wrong rule.
3. Cache by hash of canonical spec, renderer, assets, checker version and test matrix. Recheck on any change. Precompute vetted native families in CI. Generated work has a separate queue and a wall-time budget, initially 5 seconds per verification job. The immediate turn always has a vetted fallback. Validate future scenes off the critical path. On runtime failure disconnect and offer an equivalent accessible input without losing the current attempt or recording an error as a learner failure.

### 5.4 Bidirectional protocol and evidence

Use [postMessage](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage) for bootstrap and a dedicated [MessageChannel](https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel) per mount. The host generates a 128-bit random mount challenge, passes it in the fixed bootstrap URL fragment and records the exact frame window. The trusted child creates the channel and posts `hello{v,mount,challenge}` plus one port to the **exact parent origin**. The host checks `event.source === frame.contentWindow`, the expected opaque origin string `"null"`, unused challenge, live mount, version and transferred port. A null origin alone proves nothing. Accept once, remove the bootstrap listener for that mount and communicate only over its port. Revoke on navigation, unexpected reload, unmount, probe closure or timeout. A challenge binds a channel to a mount. It cannot attest to learner intent.

```ts
type Envelope<T> = {
  v: 1, mount: string, probe: string, artifact: string, seq: number, body: T
}
// host → frame: init(publicSpec,theme) | theme | restore | ack | freeze | dispose
// frame → host: ready | resize | action | error
window.agora.emit("partition", { left: ["a","b"], right: ["c","d","e"] })
```

The bridge fills the envelope from the binding. Use independent monotonic sequence numbers per direction, starting at 1. Validate exact schemas, IDs, finite bounds and legal transitions both in the host and daemon. Cap actions at 4 KiB, 10/s and 200 per attempt. Coalesce dragging into a final position, store semantic events only, and treat a resize as UI traffic. Acknowledge accepted sequence numbers. Ignore identical duplicates, reject conflicting duplicates, freeze and resync from the last acknowledged state on gaps. Reject stale mounts, payloads after closure and unknown operations including `pass`. The daemon assigns timestamps. Reopening a historical turn mounts a read-only replay or forks an explicitly new practice episode.

**Worked trace.** For a five-voter fixed configuration, the learner partitions two nodes from three. The daemon validates a disjoint cover of the original IDs and records `partition` under the current seed. A single host-owned prompt asks which component can gather a majority. On submit the host freezes the action prefix, sends its digest plus the selected set, and waits for the daemon to lock the answer before enabling playback. The server replays from seed, checks the prefix, validates the submitted component and evaluates `size >= floor(N/2)+1`. The public animation shows the result only when pedagogy permits it. During a diagnostic or first miss withhold the reveal. A click makes an observation. A correctly checked answer can support application. A later, fresh explanation tests understanding. No event can stand in for that explanation.

If the learner runs the simulation before predicting, log a cue and convert the episode to practice. If the same code generates the answer and grades it, insist on an independent fixture or reference implementation. In video mode serve a trusted native `<video>` block outside the sandbox with local media IDs, poster, captions, transcript, lazy loading, speed and scrub controls. Cut a graded clip at the checkpoint and withhold the next segment server-side until permitted. Hiding a seek bar cannot protect the solution. Hash the render inputs, tool versions and output. Render approved templates with bounded parameters on a queue, never run raw model-authored Python or Node jobs on the learner's machine.


## 6. External MCP and the evidence boundary

Remove privileged learning commands from the external server's implementation and tool discovery. Use in-process calls from the validated turn handler for grading. The model never receives a write token for the learning engine. Treat T3 Code, Claude Code, Codex and Antigravity as individual installations with separate revocable grants. A self-reported agent name proves nothing.

| Grant | Allowed methods and returned data |
|---|---|
| `read:catalog` | `brain_search` on scoped approved concepts and aliases only, at most ten matches. No transcript or raw evidence search |
| `read:progress`, separately enabled per subject | `brain_get_overview`, `brain_get_subject_map`, `brain_plan_frontier` and `brain_find_analogies` with approved IDs, earned levels, due bands and safe reason codes. Hide the existence of out-of-scope records |
| `write:signal` | `brain_log_external_exposure` accepting the schema below. Return a receipt and `accepted / coalesced / ignored` only |
| Private daemon commands | Record or void checks, diagnose or resolve misconceptions, edit the graph, create goals, issue probes, attach Stage actions, alter policy or read private answers. No equivalent generic execute, import or SQL path in MCP |

```json
{
  "requestId": "e2394c19-b032-4b59-acb4-7eb6737e8c74",
  "conceptId": "raft-fixed-majority",
  "kind": "struggle",
  "reason": "learner_requested_clarification"
}
```

Require exactly one scoped concept ID or short topic label, typed reason and request ID. Examples of useful signals are an explicit request for help, repeated learner attempts on a named task or reading an explanation. A file open, agent-generated code, failing CI run or agent's own retry does not establish the learner's difficulty. Reject arbitrary notes, links, quotes, code, local paths, secrets, timestamps, mastery fields, instructions and unknown properties. Validate and cap requests at 1 KiB. Resolve server-side. Keep unknown labels as unlinked keyed digests for coalescing, with no automatic graph creation. Allow the learner to curate labels separately in Agorá.

**Noise policy.** Bind identity and allowed subjects from the authenticated transport, stamp daemon time and compute a digest over the canonical request. Same principal and request ID with different content is a conflict. Keep one accepted signal per principal, normalized topic, kind and UTC day. Ignore duplicates across rotated request IDs in that bucket. Use 10 writes/min and 50 accepted/day per principal with an aggregate 100/day ceiling. Keep receipts for accepted requests for 30 days. Coalesced events have no separate weight. Purge expired signals. Retain only minimal local audit metadata and expose per-client mute, revocation and deletion.

Two struggle days within seven days may add **one optional diagnostic suggestion** for a linked in-scope concept. Suppress if a later direct unaided check exists, the learner dismissed it in the last week, or a suggestion is already outstanding. Limit to one passive suggestion per session, after planned work. Expire at seven days. Exposure alone updates a separate “encountered” annotation. No passive event enters the evidence ledger, resets a cold gap, changes level, peak, claim, clock or prerequisite eligibility, or makes previously private context available to another principal. An explicit learner report of assistance in Agorá takes the private correction path. Validate the signal reason in memory and persist only the coarse kind and keyed request digest. Derive suggestion suppression from session state and dismissal history.

**Transport.** Start with a local stdio shim. It forwards limited commands over a permission-restricted local socket to the daemon, with a separate per-installation credential supplied outside prompts. Protocol messages only on stdout. Redact diagnostics. A disconnected shim fails closed. No second SQLite writer. If remote integration is justified, add authenticated Streamable HTTP with pinned protocol negotiation, exact Host and Origin allowlists, TLS off loopback, short-lived audience-bound tokens, per-request authorization and revocation. Reject unexpected browser origins. Never accept a session ID as authentication or forward provider tokens. Follow the MCP [transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), [authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) and [security guidance](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices). SSE may carry streaming responses within Streamable HTTP.

Apply equivalent care to the learning UI from day one. Bind to loopback, pair the browser using a short-lived single-use secret, use a host-only HttpOnly same-site session, validate Host and Origin before WS upgrade, require CSRF protection for state changes and reject cross-origin API access from Stage. A local coding agent with unrestricted same-user filesystem access can bypass socket policy and read files. Scope the guarantee to the protocol. For stronger separation run the daemon and private storage under a separate OS identity and expose only the scoped socket. Explain what selected learner content leaves the device for model inference. Local storage alone does not make inference local.

## 7. Implementation sequence and release tests

Ship in vertical slices. The first milestone is a complete, trustworthy learning episode. A gallery of providers and a beautiful graph can both mask a broken tutor.

### Phase 1 · One course that survives a restart

1. **Contracts and fixtures.** Pin four assessable skills in a small Raft course, e.g. fixed-majority calculation, quorum intersection, vote eligibility and election outcomes under partitions. Write the boundaries, two independent task families per skill, recall objectives, challenge and teach-back rubrics, common errors and final integrative trace. Include previously unseen variants. Review every hard edge against the actual tasks.
2. **Learning core.** Implement the immutable contracts, SQLite transaction path, pure promotion and review reducers, claim ledger, graph checks, corrections, replay and due queue. Use a fake clock and deterministic generator seeds. Start with reviewed IDs and alias lookup. No unreviewed graph writes.
3. **Runnable tutor.** Use a replay adapter first, then one tested local provider, targeting Codex app-server. Implement intent, placement, map, override, remediation, defense, spacing, commands, save/resume and final. Ship a typed inline partition simulator with independent host prediction, a checked practical task, keyboard alternative and answer lock. Include a small reactive dithered portrait with a static fallback. Keep all core learning operations usable without WebGL.
4. **Acceptance.** Run a novice session and an expert session from intent through final, simulate a time jump and lapse, recover, dispute a grade, restart and replay the same visible state. Verify every changed bar links to its cause. Verify the slower model path cannot undo a deterministic result. Measure the proposed latency budgets on the intended machine. Do not ship a second provider to compensate for unresolved first-provider failures.

### Phase 2 · A growing Brain and a reliable Stage

Add curated course proposals, reversible merge/split, cross-course scheduling, atlas explanations and the scoped stdio MCP after adversarial permission tests. Ship the generated declarative renderer, isolated preflight and fallback, native inline video with protected checkpoints and captions. Add Claude Code or one ACP implementation after the same lifecycle fixtures pass. Exit when the learner can move between two courses without duplicate clocks, preview and undo an ontology change, inspect an external suggestion and finish a lesson when the artifact runner is offline.

### Phase 3 / V2 · Expand only with measured value

Evaluate held-out recall calibration, anchor agreement and ungraded coverage before changing schedulers or adding per-objective clocks. Add embeddings only after measuring missed aliases against the lexical baseline. Add direct API or further agents on demand. Enable remote MCP or browser access only after pairing, isolation, revocation and backup restore tests. Add parameterized Remotion or Manim rendering for recurring lessons. If spatial explanation or portrait quality warrants it, run approved Blender jobs **on Aquarium** and export depth, normals and ambient occlusion or a small GLB. Drive lighting and ordered dithering locally from committed tutor state, with reduced motion and a static asset fallback. The portrait never sees private grade proposals. No lesson waits for Aquarium.

### Release-blocking fixtures

| Test | Expected result |
|---|---|
| Twenty mentions, one reveal, five paraphrases and a simulated widget success | Zero qualified passes, no recall initialization |
| Two IDs for one attempt, different language, new seed in same family | At most one witness, no independent pair |
| One cold recall and one independent application pass followed by a failed due review | 4 → 3, peak 4, one lapse, one repair. Immediate guided success cannot restore 4 |
| Correct transfer and defense without teach-back | At most 4. A fresh qualifying defense and teach-back pair can earn 5 |
| FSRS at `0,S,4S` plus the day-three example | Correct curve and intervals. Same-day clicks never change the clock |
| Diamond A→B, A→C, B→D, C→D. Add D→A or pass D alone | Reject cycle. Passing D leaves A, B and C unchanged. No transitive hints |
| Merge aliases with one duplicated probe, then split and undo | One witness, no cloned evidence, pre-change projection restored |
| Forced tab race, provider cancellation, replay after commit, crash before response | One graded submission and at most one open probe, no duplicate bar changes |
| Prompt asks the model for a perfect score, hidden answer or two questions | Unsupported claims rejected, one approved action, zero leaked solutions |
| Diagnostic, second miss, devil's advocate, command interrupt, failed final | No teaching during placement, retest after explanation, defense scheduled, no false completion |
| Foreign port, stale mount, forged pass, nonce replay, message flood or broken frame | No accepted credit, bounded work, text alternative and preserved attempt |
| Same client sends 1,000 retries, then asks to resolve a misconception | Rate limit or coalesce, no privileged tool, identical learning projection |
| Approved correction and full replay from backups with provider disabled | Same valid witnesses, levels, queues and claims at a fixed reference time |

Before trusting a new semantic grader, freeze at least 40 human-labeled examples covering the four skills, vague near misses, correct unconventional reasoning, planted false premises and tainted responses. Replay with the pinned provider, prompt and rubric. Require zero unsupported promotions in the blocking set and zero credit for revealed answers. Report abstention and false-negative rates alongside false positives. A grader that abstains on every answer cannot pass the expert session. Expand the set with disputed cases. Use this set to detect regressions. Estimating population accuracy requires a different evaluation.

**First demonstration for the owner.** Start in the conversation, predict a partition result, inspect the evidence behind the map, return after a simulated delay, miss a check, and recover through a different scenario. Then open the graph and show exactly which prerequisite remains unknown. That last blank is evidence the system can tell the difference between observing performance and guessing.

