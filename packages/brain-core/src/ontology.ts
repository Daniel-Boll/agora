import type { DatabaseSync } from 'node:sqlite'
import {
  AssessmentContract,
  CrystallizedTopicProposal,
  type AssessmentContractInput,
  type BrainDiff,
  type ConceptStatus,
  type CrystallizedTopicProposalInput,
  type DraftConcept,
  type Edge,
  type Goal,
  type Topic,
} from '@agora/contracts'
import {
  activeMigrations,
  all,
  editEdges,
  insert,
  loadGoal,
  one,
  recordGraphChange,
  refreshState,
  resolveConceptId,
  run,
  withWrite,
  type GraphDelta,
} from './db/store.ts'
import { diffProjections } from './diff.ts'
import { compileDraft } from './draft.ts'
import { BrainError } from './errors.ts'
import type { Equivalence } from './graph.ts'
import { canonicalJson, digestOf } from './json.ts'
import type { BrainProjection } from './projector.ts'
import { normalizeTerm, slugify } from './terms.ts'

export interface Change {
  now: number
  actor: string
}

// --- Search ----------------------------------------------------------------

const CANDIDATE_LIMIT = 8

/** Reciprocal rank fusion. Orders candidates only: a high score never proves two labels mean the same. */
export function rrfMerge(lists: readonly (readonly string[])[]): { id: string; score: number }[] {
  const scores = new Map<string, number>()
  for (const list of lists)
    for (const [i, id] of [...new Set(list)].entries()) scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + i + 1))
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
}

export interface Candidate {
  conceptId: string
  scope: string
  title: string
  score: number
  /** One of its terms equals the query inside the requested scope. */
  exact: boolean
}

interface ConceptRow {
  id: string
  scope: string
  slug: string
  status: ConceptStatus
  redirect: string | null
}

const loadConcept = (db: DatabaseSync, id: string) =>
  one<ConceptRow>(db, 'SELECT * FROM concept WHERE id = ?', id)

/** The active concepts an id stands for today: itself, its merge survivor, or the children of a split. */
function liveConcepts(db: DatabaseSync, id: string): string[] {
  const resolved = resolveConceptId(db, id)
  const concept = resolved ? loadConcept(db, resolved) : undefined
  if (!concept) return []
  if (concept.status === 'active') return [concept.id]
  if (concept.status !== 'split') return []
  const split = activeMigrations(db).findLast((m) => m.operation === 'split' && m.delta.concepts[0] === concept.id)
  const successors = (split?.delta['equivalences'] as Equivalence[] | undefined)?.flatMap((e) => e.successors) ?? []
  return successors.flatMap((s) => liveConcepts(db, s.conceptId))
}

function latestContract(db: DatabaseSync, conceptId: string): { ver: number; contract: AssessmentContract } {
  const row = one<{ ver: number; contract_json: string }>(
    db,
    'SELECT ver, contract_json FROM assessment WHERE concept_id = ? ORDER BY ver DESC LIMIT 1',
    conceptId,
  )
  if (!row) throw new BrainError('not_found', `no assessment for ${conceptId}`)
  return { ver: row.ver, contract: AssessmentContract.parse(JSON.parse(row.contract_json)) }
}

/** Concepts with a matching term in this scope, including old labels of merged concepts. */
function termMatches(db: DatabaseSync, norm: string, scope: string): string[] {
  return all<{ id: string }>(
    db,
    'SELECT concept_id AS id FROM term WHERE norm = ? AND scope = ? ORDER BY concept_id',
    norm,
    scope,
  ).map((r) => r.id)
}

export function searchConcepts(
  db: DatabaseSync,
  query: string,
  options: { scope?: string; limit?: number } = {},
): Candidate[] {
  const norm = normalizeTerm(query)
  if (norm === '') return []
  const inScope = options.scope ? termMatches(db, norm, options.scope).flatMap((id) => liveConcepts(db, id)) : []
  const anywhere = all<{ id: string }>(
    db,
    'SELECT DISTINCT concept_id AS id FROM term WHERE norm = ? ORDER BY concept_id LIMIT ?',
    norm,
    CANDIDATE_LIMIT,
  ).flatMap((r) => liveConcepts(db, r.id))
  const exact = [...new Set([...inScope, ...anywhere])].slice(0, CANDIDATE_LIMIT)

  // Quoting every token keeps FTS5 operators in a learner's text inert.
  const tokens = norm.match(/[\p{L}\p{N}]+/gu) ?? []
  const lexical =
    tokens.length === 0
      ? []
      : all<{ id: string }>(
          db,
          'SELECT concept_id AS id FROM concept_search WHERE concept_search MATCH ? ORDER BY bm25(concept_search, 0, 8, 6, 1), concept_id LIMIT ?',
          tokens.map((t) => `"${t}"`).join(' OR '),
          CANDIDATE_LIMIT,
        ).map((r) => r.id)

  return rrfMerge([exact, lexical])
    .slice(0, options.limit ?? CANDIDATE_LIMIT)
    .map(({ id, score }) => ({
      conceptId: id,
      scope: loadConcept(db, id)!.scope,
      title: latestContract(db, id).contract.title,
      score,
      exact: options.scope === undefined ? anywhere.includes(id) : inScope.includes(id),
    }))
}

export type TermResolution =
  | { kind: 'resolved'; conceptId: string }
  | { kind: 'ambiguous'; candidates: Candidate[] }
  | { kind: 'unbound'; candidates: Candidate[] }

/** Binds a label only when exactly one concept owns it in this scope. Similar names are offered, not chosen. */
export function resolveTerm(
  db: DatabaseSync,
  label: string,
  scope: string,
  qualifiers: Record<string, string> = {},
): TermResolution {
  const matches = matchingConcepts(db, [normalizeTerm(label)], scope, qualifiers)
  if (matches.length === 1) return { kind: 'resolved', conceptId: matches[0]! }
  const candidates = searchConcepts(db, label, { scope })
  return matches.length > 1
    ? { kind: 'ambiguous', candidates: candidates.filter((c) => matches.includes(c.conceptId)) }
    : { kind: 'unbound', candidates }
}

function matchingConcepts(
  db: DatabaseSync,
  norms: readonly string[],
  scope: string,
  qualifiers: Record<string, string>,
): string[] {
  const ids = new Set(norms.flatMap((n) => termMatches(db, n, scope)).flatMap((id) => liveConcepts(db, id)))
  return [...ids].sort().filter((id) => {
    const existing = latestContract(db, id).contract.qualifiers
    return Object.entries(qualifiers).every(([k, v]) => existing[k] === undefined || existing[k] === v)
  })
}

// --- Publishing ------------------------------------------------------------

function indexConcept(db: DatabaseSync, conceptId: string): void {
  run(db, 'DELETE FROM concept_search WHERE concept_id = ?', conceptId)
  if (loadConcept(db, conceptId)?.status !== 'active') return
  const { contract } = latestContract(db, conceptId)
  const labels = all<{ label: string }>(db, 'SELECT label FROM term WHERE concept_id = ? ORDER BY norm', conceptId)
  insert(db, 'concept_search', {
    concept_id: conceptId,
    title: contract.title,
    aliases: labels.map((l) => l.label).join(' · '),
    definition: contract.definition,
  })
}

function addTerms(db: DatabaseSync, conceptId: string, scope: string, labels: readonly string[]): void {
  for (const label of labels) {
    const norm = normalizeTerm(label)
    if (norm !== '')
      run(db, 'INSERT INTO term(scope, norm, concept_id, label) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', scope, norm, conceptId, label)
  }
}

function createConcept(
  db: DatabaseSync,
  c: { id: string; scope: string; slug: string; aliases: readonly string[]; contract: AssessmentContract },
  rev: number,
): void {
  insert(db, 'concept', { id: c.id, scope: c.scope, slug: c.slug, status: 'active', redirect: null })
  insert(db, 'assessment', {
    concept_id: c.id,
    ver: 1,
    since_rev: rev,
    contract_json: canonicalJson(c.contract),
  })
  addTerms(db, c.id, c.scope, [c.contract.title, ...c.aliases])
}

export interface DomainPack {
  scope: string
  topics: Topic[]
  goal: { id: string; title: string; targets: { conceptId: string; level: number }[] }
  concepts: { id: string; slug: string; aliases: string[]; contract: AssessmentContractInput }[]
  edges: Edge[]
  /** Topic that the pack's concepts belong to. */
  topicId: string
}

export interface PublishResult {
  status: 'published' | 'unchanged'
  graphRevision: number
}

/**
 * Publishes a reviewed domain. The same pack is applied once, so a restart never undoes later local edits. A
 * revised pack adds concepts and gives changed contracts a new version, which starts without mastery.
 */
export function publishDomain(db: DatabaseSync, pack: DomainPack, by: Change): PublishResult {
  const concepts = pack.concepts.map((c) => ({ ...c, contract: AssessmentContract.parse(c.contract) }))
  const digest = digestOf({ ...pack, concepts })
  return withWrite<PublishResult>(db, () => {
    const applied = one<{ rev: number }>(
      db,
      "SELECT rev FROM graph_change WHERE operation = 'publish' AND json_extract(delta_json, '$.digest') = ?",
      digest,
    )
    if (applied) return { status: 'unchanged', graphRevision: applied.rev }

    const created = concepts.filter((c) => !loadConcept(db, c.id))
    const revised = concepts.filter((c) => {
      if (created.includes(c) || loadConcept(db, c.id)!.status !== 'active') return false
      return canonicalJson(latestContract(db, c.id).contract) !== canonicalJson(c.contract)
    })
    const rev = recordGraphChange(db, {
      atMs: by.now,
      actor: by.actor,
      operation: 'publish',
      delta: {
        concepts: concepts.map((c) => c.id),
        digest,
        created: created.map((c) => c.id),
        revised: revised.map((c) => c.id),
      },
    })
    for (const t of pack.topics) upsertTopic(db, t)
    for (const c of created) createConcept(db, { ...c, scope: pack.scope }, rev)
    for (const c of revised)
      insert(db, 'assessment', {
        concept_id: c.id,
        ver: latestContract(db, c.id).ver + 1,
        since_rev: rev,
        contract_json: canonicalJson(c.contract),
      })
    const isActive = (id: string) => loadConcept(db, id)?.status === 'active'
    for (const c of concepts.filter((x) => isActive(x.id))) {
      addTerms(db, c.id, pack.scope, [c.contract.title, ...c.aliases])
      addMembership(db, pack.topicId, c.id)
      indexConcept(db, c.id)
    }
    // A concept that was merged or split locally keeps its local wiring.
    editEdges(db, { add: pack.edges.filter((e) => isActive(e.src) && isActive(e.dst)) })
    upsertGoal(db, { ...pack.goal, targets: pack.goal.targets.filter((t) => isActive(t.conceptId)) })
    refreshState(db, { asOf: by.now })
    return { status: 'published', graphRevision: rev }
  })
}

function upsertTopic(db: DatabaseSync, topic: Topic): void {
  run(
    db,
    'INSERT INTO topic(id, parent, title) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING',
    topic.id,
    topic.parent,
    topic.title,
  )
}

function addMembership(db: DatabaseSync, topicId: string, conceptId: string): void {
  run(db, 'INSERT INTO membership(topic_id, concept_id) VALUES (?, ?) ON CONFLICT DO NOTHING', topicId, conceptId)
}

function upsertGoal(
  db: DatabaseSync,
  goal: { id: string; title: string; targets: { conceptId: string; level: number }[] },
): void {
  run(db, 'INSERT INTO goal(id, title) VALUES (?, ?) ON CONFLICT(id) DO NOTHING', goal.id, goal.title)
  for (const t of goal.targets) setTarget(db, goal.id, t.conceptId, t.level)
}

function setTarget(db: DatabaseSync, goalId: string, conceptId: string, level: number): void {
  run(
    db,
    `INSERT INTO target(goal_id, concept_id, ver, level) VALUES (?, ?, ?, ?)
     ON CONFLICT(goal_id, concept_id) DO UPDATE SET ver = excluded.ver, level = max(level, excluded.level)`,
    goalId,
    conceptId,
    latestContract(db, conceptId).ver,
    level,
  )
}

// --- Chat-first crystallization --------------------------------------------

export interface CrystallizedConcept {
  key: string
  conceptId: string
  /** False when an existing concept already covered this and was reused with its history. */
  created: boolean
  /** Similar existing concepts, for review. Nothing is merged on similarity alone. */
  similar: Candidate[]
}

export interface CrystallizedInquiry {
  status: 'created' | 'unchanged'
  graphRevision: number
  topicId: string
  goal: Goal
  concepts: CrystallizedConcept[]
}

/**
 * Turns a topic proposed in conversation into persistent topic, goal, concepts and edges in one transaction.
 * Existing aliases are reused rather than duplicated. New concepts start unassessed and follow the same
 * evidence rules as a curated domain. Throws `ambiguous_term` when a label could mean several concepts.
 */
export function crystallizeDynamicInquiry(
  db: DatabaseSync,
  proposal: CrystallizedTopicProposalInput,
  options: Partial<Change> = {},
): CrystallizedInquiry {
  const p = CrystallizedTopicProposal.parse(proposal)
  const by: Change = { now: options.now ?? Date.now(), actor: options.actor ?? 'socrates' }
  return withWrite<CrystallizedInquiry>(db, () => {
    const plans = planConcepts(db, p)
    const idOf = new Map(plans.map((x) => [x.draft.key, x.conceptId]))
    const endpoint = (ref: string) => {
      const id = idOf.get(ref) ?? resolveConceptId(db, ref)
      if (!id) throw new BrainError('invalid_graph', `unknown edge endpoint ${ref}`, { ref })
      return id
    }
    // Two drafts can resolve to one concept, which leaves nothing to connect.
    const edges = p.edges
      .map((e) => ({ ...e, src: endpoint(e.src), dst: endpoint(e.dst), wasLoop: e.src === e.dst }))
      .filter((e) => e.wasLoop || e.src !== e.dst)
      .map(({ wasLoop: _, ...e }) => e)

    const topicId = findTopic(db, p) ?? `topic:${p.scope}/${p.topic.key}`
    const goalId = `goal:${p.scope}/${slugify(p.goal.title)}`
    const similar = new Map(
      plans.map((x) => [x.draft.key, searchConcepts(db, x.draft.title, { scope: p.scope }).filter((c) => c.conceptId !== x.conceptId)]),
    )
    const before = fingerprint(db)
    const created = plans.filter((x) => x.created)
    const conceptIds = [...new Set(plans.map((x) => x.conceptId))]
    const rev = recordGraphChange(db, {
      atMs: by.now,
      actor: by.actor,
      operation: 'crystallize',
      delta: {
        concepts: [...new Set([...conceptIds, ...edges.flatMap((e) => [e.src, e.dst])])].sort(),
        created: created.map((x) => x.conceptId),
        topicId,
        goalId,
        proposal: digestOf(p),
      },
    })
    upsertTopic(db, { id: topicId, parent: p.topic.parent, title: p.topic.title })
    for (const x of created) {
      const prerequisites = edges.filter((e) => e.kind === 'hard' && e.dst === x.conceptId).map((e) => e.src)
      createConcept(
        db,
        {
          id: x.conceptId,
          scope: p.scope,
          slug: x.slug,
          aliases: x.draft.aliases,
          contract: compileDraft(x.draft, [...new Set(prerequisites)].sort()),
        },
        rev,
      )
    }
    for (const x of plans) {
      if (!x.created && loadConcept(db, x.conceptId)!.scope === p.scope)
        addTerms(db, x.conceptId, p.scope, [x.draft.title])
      addMembership(db, topicId, x.conceptId)
      indexConcept(db, x.conceptId)
    }
    const known = new Set(all<Edge>(db, 'SELECT * FROM edge').map((e) => canonicalJson([e.src, e.dst, e.kind])))
    editEdges(db, { add: edges.filter((e) => !known.has(canonicalJson([e.src, e.dst, e.kind]))) })
    upsertGoal(db, {
      id: goalId,
      title: p.goal.title,
      targets: conceptIds.map((conceptId) => ({ conceptId, level: p.goal.targetLevel })),
    })

    const changed = fingerprint(db) !== before
    // Repeating a conversation should not add empty revisions to the graph's history.
    if (!changed) run(db, 'DELETE FROM graph_change WHERE rev = ?', rev)
    return {
      status: changed ? 'created' : 'unchanged',
      graphRevision: changed ? rev : rev - 1,
      topicId,
      goal: loadGoal(db, goalId)!,
      concepts: plans.map((x) => ({
        key: x.draft.key,
        conceptId: x.conceptId,
        created: x.created,
        similar: similar.get(x.draft.key)!,
      })),
    }
  })
}

const GRAPH_TABLES = ['topic', 'concept', 'membership', 'term', 'edge', 'goal', 'target'] as const

function fingerprint(db: DatabaseSync): string {
  return digestOf(GRAPH_TABLES.map((t) => all(db, `SELECT * FROM ${t}`).map(canonicalJson).sort()))
}

interface ConceptPlan {
  draft: DraftConcept
  conceptId: string
  slug: string
  created: boolean
}

function planConcepts(db: DatabaseSync, p: CrystallizedTopicProposal): ConceptPlan[] {
  const plans: ConceptPlan[] = []
  const plannedTerms = new Map<string, string>()
  for (const draft of p.concepts) {
    const { resolution } = draft
    const norms = [draft.title, ...draft.aliases].map(normalizeTerm)
    const reuse = (conceptId: string) =>
      plans.push({ draft, conceptId, slug: loadConcept(db, conceptId)?.slug ?? draft.key, created: false })

    if (resolution !== null && resolution !== 'new') {
      const live = liveConcepts(db, resolution.use)
      if (live.length !== 1) throw new BrainError('not_found', `${resolution.use} is not one active concept`)
      reuse(live[0]!)
      continue
    }
    if (resolution === null) {
      const matches = new Set(matchingConcepts(db, norms, p.scope, draft.qualifiers))
      if (matches.size > 1)
        throw new BrainError('ambiguous_term', `"${draft.title}" could mean several existing concepts`, {
          key: draft.key,
          candidates: [...matches].map((id) => ({ conceptId: id, title: latestContract(db, id).contract.title })),
        })
      const [match] = matches
      const planned = norms.map((n) => plannedTerms.get(n)).find((id) => id !== undefined)
      if (match ?? planned) {
        reuse((match ?? planned)!)
        continue
      }
    }
    let slug = draft.key
    for (let n = 2; isTaken(db, p.scope, slug, plans); n++) slug = `${draft.key}-${n}`
    const conceptId = `${p.scope}/${slug}`
    for (const norm of norms) plannedTerms.set(norm, conceptId)
    plans.push({ draft, conceptId, slug, created: true })
  }
  return plans
}

const isTaken = (db: DatabaseSync, scope: string, slug: string, plans: readonly ConceptPlan[]) =>
  plans.some((x) => x.created && x.slug === slug) ||
  one(db, 'SELECT 1 FROM concept WHERE (scope = ? AND slug = ?) OR id = ?', scope, slug, `${scope}/${slug}`) !== undefined

function findTopic(db: DatabaseSync, p: CrystallizedTopicProposal): string | undefined {
  const norm = normalizeTerm(p.topic.title)
  return all<{ id: string; title: string }>(db, 'SELECT id, title FROM topic WHERE id LIKE ? ORDER BY id', `topic:${p.scope}/%`).find(
    (t) => normalizeTerm(t.title) === norm,
  )?.id
}

// --- Migrations ------------------------------------------------------------

interface SavedRows {
  concept: { id: string; status: string; redirect: string | null; slug: string }[]
  term: { scope: string; norm: string; concept_id: string; label: string }[]
  membership: { topic_id: string; concept_id: string }[]
  target: { goal_id: string; concept_id: string; ver: number; level: number }[]
  edge: Edge[]
}

const inList = (ids: readonly string[]) => ids.map(() => '?').join(',')

function saveRows(db: DatabaseSync, ids: readonly string[]): SavedRows {
  const list = inList(ids)
  const owned = <T>(table: string) => all<T>(db, `SELECT * FROM ${table} WHERE concept_id IN (${list})`, ...ids)
  return {
    concept: all(db, `SELECT id, status, redirect, slug FROM concept WHERE id IN (${list})`, ...ids),
    term: owned('term'),
    membership: owned('membership'),
    target: owned('target'),
    edge: all(db, `SELECT * FROM edge WHERE src IN (${list}) OR dst IN (${list})`, ...ids, ...ids),
  }
}

function clearRows(db: DatabaseSync, ids: readonly string[]): void {
  const list = inList(ids)
  for (const table of ['term', 'membership', 'target'])
    run(db, `DELETE FROM ${table} WHERE concept_id IN (${list})`, ...ids)
  run(db, `DELETE FROM edge WHERE src IN (${list}) OR dst IN (${list})`, ...ids, ...ids)
}

/** Open questions on a retired concept can no longer be graded, so they close and any pending answer cancels. */
function closeProbes(db: DatabaseSync, conceptIds: readonly string[], now: number): void {
  const list = inList(conceptIds)
  run(
    db,
    `UPDATE submission SET status = 'cancelled' WHERE status = 'pending'
     AND probe_id IN (SELECT id FROM probe WHERE concept_id IN (${list}))`,
    ...conceptIds,
  )
  run(db, `UPDATE probe SET closed_ms = ? WHERE closed_ms IS NULL AND concept_id IN (${list})`, now, ...conceptIds)
}

function requireActive(db: DatabaseSync, id: string) {
  const concept = loadConcept(db, id)
  if (concept?.status !== 'active') throw new BrainError('invalid_migration', `${id} is not an active concept`)
  return { ...concept, ...latestContract(db, id) }
}

export interface MigrationResult {
  graphRevision: number
  before: BrainProjection
  after: BrainProjection
  /** Every level, clock and claim that moved, with witnesses. Show this before accepting the migration. */
  diff: BrainDiff
}

/** Applies a migration body between two replays. Wrap the caller in `previewWrite` to inspect it first. */
function migrate(
  db: DatabaseSync,
  by: Change,
  change: { operation: string; delta: GraphDelta },
  body: (rev: number) => void,
): MigrationResult {
  const before = refreshState(db, { asOf: by.now })
  const graphRevision = recordGraphChange(db, { atMs: by.now, actor: by.actor, ...change })
  body(graphRevision)
  const after = refreshState(db, { asOf: by.now })
  return { graphRevision, before, after, diff: diffProjections(before, after) }
}

export interface MergeRequest {
  /** Concept to retire. Its id redirects to the survivor. */
  retire: string
  survivor: string
  /**
   * Families that measure the same reasoning, old id to surviving id. Checks from any other family stay
   * historical and need direct reassessment.
   */
  families: Record<string, string>
  /** True only when both recall prompts retrieve the same objective. */
  sameRecallObjective: boolean
  /** Misconception codes that name the same belief. Equal codes map by default. */
  misconceptions?: Record<string, string>
}

/**
 * Merges two names for one skill. The combined history is replayed in order under the surviving contract, so
 * spacing, family and episode rules apply across both. No level or stability is added, averaged or copied.
 */
export function mergeConcepts(db: DatabaseSync, request: MergeRequest, by: Change): MigrationResult {
  return withWrite<MigrationResult>(db, () => {
    if (request.retire === request.survivor)
      throw new BrainError('invalid_migration', 'a concept cannot merge into itself')
    const retired = requireActive(db, request.retire)
    const survivor = requireActive(db, request.survivor)
    const to = { conceptId: survivor.id, ver: survivor.ver }
    const familyIds = (c: AssessmentContract) => new Set(c.families.map((f) => f.id))
    const [oldFamilies, newFamilies] = [familyIds(retired.contract), familyIds(survivor.contract)]
    for (const [from, target] of Object.entries(request.families))
      if (!oldFamilies.has(from) || !newFamilies.has(target))
        throw new BrainError('invalid_migration', `family mapping ${from} → ${target} names an unknown family`)
    const codes = new Set(survivor.contract.misconceptions.map((m) => m.code))
    const claims = Object.fromEntries(
      retired.contract.misconceptions.map((m) => {
        const code = request.misconceptions?.[m.code] ?? m.code
        if (request.misconceptions?.[m.code] !== undefined && !codes.has(code))
          throw new BrainError('invalid_migration', `unknown misconception ${code}`)
        return [m.code, { ...to, code }]
      }),
    )
    const equivalence: Omit<Equivalence, 'rev'> = {
      from: { conceptId: retired.id, ver: retired.ver },
      families: Object.fromEntries(Object.entries(request.families).map(([f, g]) => [f, { ...to, family: g }])),
      recall: request.sameRecallObjective
        ? {
            objective: retired.contract.recall.objectiveId,
            to: { ...to, objective: survivor.contract.recall.objectiveId },
          }
        : null,
      claims,
      successors: [to],
    }
    const redirected = all<{ id: string }>(db, 'SELECT id FROM concept WHERE redirect = ?', retired.id).map((r) => r.id)
    const involved = [retired.id, survivor.id, ...redirected]
    const saved = saveRows(db, involved)

    return migrate(
      db,
      by,
      { operation: 'merge', delta: { concepts: involved, created: [], saved, equivalences: [equivalence] } },
      () => {
        closeProbes(db, [retired.id], by.now)
        run(db, "UPDATE concept SET status = 'merged', redirect = ? WHERE id = ?", survivor.id, retired.id)
        run(db, 'UPDATE concept SET redirect = ? WHERE redirect = ?', survivor.id, retired.id)
        const mine = { concept_id: retired.id }
        for (const t of saved.term.filter((x) => x.concept_id === mine.concept_id))
          run(db, 'INSERT INTO term(scope, norm, concept_id, label) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', t.scope, t.norm, survivor.id, t.label)
        for (const m of saved.membership.filter((x) => x.concept_id === retired.id))
          addMembership(db, m.topic_id, survivor.id)
        for (const t of saved.target.filter((x) => x.concept_id === retired.id))
          setTarget(db, t.goal_id, survivor.id, t.level)
        clearRows(db, [retired.id])
        const key = (e: Edge) => [e.src, e.dst, e.kind].join('\n')
        const symmetric = (e: Edge): Edge =>
          (e.kind === 'analogy' || e.kind === 'contrast') && e.src > e.dst ? { ...e, src: e.dst, dst: e.src } : e
        const existing = new Set(all<Edge>(db, 'SELECT * FROM edge').map(key))
        const swap = (id: string) => (id === retired.id ? survivor.id : id)
        editEdges(db, {
          add: saved.edge
            .filter((e) => e.src === retired.id || e.dst === retired.id)
            .map((e) => symmetric({ ...e, src: swap(e.src), dst: swap(e.dst) }))
            .filter((e) => e.src !== e.dst && !existing.has(key(e))),
        })
        indexConcept(db, retired.id)
        indexConcept(db, survivor.id)
      },
    )
  })
}

/** An undone split leaves its children behind as retired history, so a repeated split needs new ids. */
function freeId(db: DatabaseSync, base: string): string {
  let id = base
  for (let n = 2; loadConcept(db, id); n++) id = `${base}-${n}`
  return id
}

export interface SplitChild {
  slug: string
  aliases?: string[]
  contract: AssessmentContractInput
  /** Old families whose rubric measured exactly this child, old id to new id. */
  families: Record<string, string>
  /** True for at most one child, when it keeps the identical retrieval objective. */
  sameRecallObjective?: boolean
}

export interface SplitRequest {
  conceptId: string
  children: SplitChild[]
  /** Edges for the children. Endpoints are a child slug or an existing concept id. */
  edges: Edge[]
  /** Hard neighbors of the old concept that deliberately get no edge to a child. */
  releasedNeighbors?: string[]
  /** For every goal that targeted the old concept: which children it now needs. */
  targets: Record<string, { slug: string; level: number }[]>
}

/**
 * Replaces one concept with narrower ones. A past check moves only when its family measured exactly one child.
 * Everything else stays with the old concept as history, and no check is ever counted twice.
 */
export function splitConcept(db: DatabaseSync, request: SplitRequest, by: Change): MigrationResult {
  return withWrite<MigrationResult>(db, () => {
    const old = requireActive(db, request.conceptId)
    const children = request.children.map((c) => ({
      ...c,
      id: freeId(db, `${old.scope}/${c.slug}`),
      contract: AssessmentContract.parse(c.contract),
    }))
    if (children.length < 2) throw new BrainError('invalid_migration', 'a split needs at least two children')
    if (children.filter((c) => c.sameRecallObjective).length > 1)
      throw new BrainError('invalid_migration', 'only one child can keep the recall clock')

    const families: Equivalence['families'] = {}
    for (const c of children)
      for (const [from, family] of Object.entries(c.families)) {
        if (!old.contract.families.some((f) => f.id === from) || !c.contract.families.some((f) => f.id === family))
          throw new BrainError('invalid_migration', `family mapping ${from} → ${family} names an unknown family`)
        if (families[from]) throw new BrainError('invalid_migration', `family ${from} cannot count for two children`)
        families[from] = { conceptId: c.id, ver: 1, family }
      }
    const claims: Equivalence['claims'] = {}
    for (const { code } of old.contract.misconceptions) {
      const owners = children.filter((c) => c.contract.misconceptions.some((m) => m.code === code))
      if (owners.length === 1) claims[code] = { conceptId: owners[0]!.id, ver: 1, code }
    }
    const heir = children.find((c) => c.sameRecallObjective)
    const equivalence: Omit<Equivalence, 'rev'> = {
      from: { conceptId: old.id, ver: old.ver },
      families,
      recall: heir
        ? {
            objective: old.contract.recall.objectiveId,
            to: { conceptId: heir.id, ver: 1, objective: heir.contract.recall.objectiveId },
          }
        : null,
      claims,
      successors: children.map((c) => ({ conceptId: c.id, ver: 1 })),
    }

    const saved = saveRows(db, [old.id])
    const bySlug = new Map(children.map((c) => [c.slug, c.id]))
    const edges = request.edges.map((e) => ({ ...e, src: bySlug.get(e.src) ?? e.src, dst: bySlug.get(e.dst) ?? e.dst }))
    const childIds = new Set(children.map((c) => c.id))
    for (const e of saved.edge.filter((x) => x.kind === 'hard')) {
      const neighbor = e.src === old.id ? e.dst : e.src
      const rebound = edges.some((x) =>
        e.src === old.id ? childIds.has(x.src) && x.dst === neighbor : x.src === neighbor && childIds.has(x.dst),
      )
      if (!rebound && !request.releasedNeighbors?.includes(neighbor))
        throw new BrainError('invalid_migration', `say what happens to the hard edge with ${neighbor}`, { edge: e })
    }
    for (const t of saved.target)
      if (!request.targets[t.goal_id]?.length)
        throw new BrainError('invalid_migration', `say which children ${t.goal_id} now targets`)

    const involved = [old.id, ...childIds]
    return migrate(
      db,
      by,
      {
        operation: 'split',
        delta: { concepts: involved, created: [...childIds], saved, equivalences: [equivalence] },
      },
      (rev) => {
        closeProbes(db, [old.id], by.now)
        run(db, "UPDATE concept SET status = 'split' WHERE id = ?", old.id)
        for (const c of children) createConcept(db, { ...c, scope: old.scope, aliases: c.aliases ?? [] }, rev)
        run(db, 'DELETE FROM membership WHERE concept_id = ?', old.id)
        for (const m of saved.membership) for (const id of childIds) addMembership(db, m.topic_id, id)
        run(db, 'DELETE FROM target WHERE concept_id = ?', old.id)
        for (const [goalId, targets] of Object.entries(request.targets))
          for (const t of targets) {
            const id = bySlug.get(t.slug)
            if (!id) throw new BrainError('invalid_migration', `unknown child ${t.slug}`)
            setTarget(db, goalId, id, t.level)
          }
        // The old terms stay, so the old name still leads to the children.
        editEdges(db, { remove: saved.edge, add: edges })
        for (const id of involved) indexConcept(db, id)
      },
    )
  })
}

/**
 * Reverses a merge or split with a compensating revision and a replay. Refuses while a later change to the same
 * concepts is still in force, because restoring old rows would silently discard it.
 */
export function undoMigration(db: DatabaseSync, rev: number, by: Change): MigrationResult {
  return withWrite<MigrationResult>(db, () => {
    const migration = activeMigrations(db).find((m) => m.rev === rev)
    if (!migration) throw new BrainError('invalid_migration', `revision ${rev} is not a migration in force`)
    const delta = migration.delta as GraphDelta & { created: string[]; saved: SavedRows }
    const later = all<{ rev: number; operation: string; delta_json: string }>(
      db,
      'SELECT rev, operation, delta_json FROM graph_change WHERE rev > ? ORDER BY rev',
      rev,
    ).map((r) => ({ ...r, delta: JSON.parse(r.delta_json) as GraphDelta }))
    const undone = new Set(later.filter((r) => r.operation === 'undo').map((r) => r.delta['undoes']))
    const conflict = later.find(
      (r) => r.operation !== 'undo' && !undone.has(r.rev) && r.delta.concepts.some((id) => delta.concepts.includes(id)),
    )
    if (conflict)
      throw new BrainError('invalid_migration', `revision ${conflict.rev} changed these concepts later, undo it first`, {
        rev: conflict.rev,
      })

    return migrate(
      db,
      by,
      { operation: 'undo', delta: { concepts: delta.concepts, undoes: rev, equivalences: [] } },
      (undoRev) => {
        closeProbes(db, delta.created.length > 0 ? delta.created : ['\0'], by.now)
        clearRows(db, delta.concepts)
        // Children may already have evidence, so they retire rather than disappear, and free their slug.
        for (const id of delta.created)
          run(db, "UPDATE concept SET status = 'retired', slug = slug || '~' || ? WHERE id = ?", undoRev, id)
        const { saved } = delta
        for (const c of saved.concept)
          run(db, 'UPDATE concept SET status = ?, redirect = ?, slug = ? WHERE id = ?', c.status, c.redirect, c.slug, c.id)
        for (const t of saved.term) insert(db, 'term', { ...t })
        for (const m of saved.membership) insert(db, 'membership', { ...m })
        for (const t of saved.target) insert(db, 'target', { ...t })
        editEdges(db, { add: saved.edge })
        for (const id of delta.concepts) indexConcept(db, id)
      },
    )
  })
}
