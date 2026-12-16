import type { DatabaseSync } from 'node:sqlite'
import {
  DAY_MS,
  loadGraph,
  loadSkillMap,
  normalizeTerm,
  planFrontier,
  projectBrain,
  recordSignal,
  resolveConceptId,
  type GraphSnapshot,
} from '@agora/brain-core'
import type { ConceptProgress, DueBand, ErrorReason, ToolInput, ToolName, ToolOutput } from '@agora/brain-mcp/protocol'
import type { ConceptProjection, Edge, SkillMapNode, SkillMapSnapshot, Topic } from '@agora/contracts'
import type { Grant } from './mcp-grants.ts'

/** A refusal an external agent may read. */
export class McpError extends Error {
  readonly reason: ErrorReason

  constructor(reason: ErrorReason, message: string) {
    super(message)
    this.name = 'McpError'
    this.reason = reason
  }
}

interface ToolContext {
  db: DatabaseSync
  asOf: number
  digestKey: string
  grant: Grant
  receiptId: (requestId: string) => string
}

/** The same words whether something does not exist or may not be seen. */
const hidden = (what: 'subject' | 'concept') => new McpError('not_found', `This connection has no such ${what}.`)

// --- The part of the Brain one grant can see --------------------------------

/**
 * The Brain cut down to the allowed subjects before any question is answered. What is outside is missing here rather
 * than marked, so no count, link, plan or error can reveal it.
 */
interface ScopedBrain {
  topics: Topic[]
  /** Visible concepts of a topic and of the visible topics below it. */
  conceptsOf: (topicId: string) => SkillMapNode[]
  nodes: Map<string, SkillMapNode>
  edges: Edge[]
}

function withDescendants(topics: readonly Topic[], roots: readonly string[]): Set<string> {
  const ids = new Set(topics.filter((t) => roots.includes(t.id)).map((t) => t.id))
  // A set also yields what is added while it is being read.
  for (const id of ids) for (const t of topics) if (t.parent === id) ids.add(t.id)
  return ids
}

function scopeMap(map: SkillMapSnapshot, allowed: Grant['allowedSubjects']): ScopedBrain {
  const topicIds = allowed === '*' ? new Set(map.topics.map((t) => t.id)) : withDescendants(map.topics, allowed)
  const memberships = map.memberships.filter((m) => topicIds.has(m.topicId))
  const members = new Set(memberships.map((m) => m.conceptId))
  const nodes = new Map(
    map.nodes.filter((n) => allowed === '*' || members.has(n.concept.id)).map((n) => [n.concept.id, n]),
  )
  const topics = map.topics.filter((t) => topicIds.has(t.id))
  return {
    topics,
    nodes,
    edges: map.edges.filter((e) => nodes.has(e.src) && nodes.has(e.dst)),
    conceptsOf: (topicId) => {
      const within = withDescendants(topics, [topicId])
      const ids = new Set(memberships.filter((m) => within.has(m.topicId)).map((m) => m.conceptId))
      return [...nodes.values()].filter((n) => ids.has(n.concept.id))
    },
  }
}

const look = ({ db, asOf, grant }: ToolContext): ScopedBrain => scopeMap(loadSkillMap(db, { asOf }), grant.allowedSubjects)

function topicOf(brain: ScopedBrain, id: string): Topic {
  const topic = brain.topics.find((t) => t.id === id)
  if (!topic) throw hidden('subject')
  return topic
}

/** The visible concept this id stands for today, after any merge. */
function conceptOf(db: DatabaseSync, brain: ScopedBrain, id: string): SkillMapNode | undefined {
  return brain.nodes.get(resolveConceptId(db, id) ?? '')
}

// --- What may be said about a concept ---------------------------------------

function dueBand(recall: ConceptProjection['recallState'], asOf: number): DueBand {
  if (recall === null) return 'unscheduled'
  if (recall.stale) return 'overdue'
  if (recall.due) return 'due'
  return recall.dueAt - asOf <= 7 * DAY_MS ? 'soon' : 'later'
}

const progressOf = ({ concept, projection: p }: SkillMapNode, asOf: number): ConceptProgress => ({
  conceptId: concept.id,
  title: concept.title,
  level: p.assessed ? p.level : null,
  due: dueBand(p.recallState, asOf),
})

const isDue = (p: ConceptProgress) => p.due === 'due' || p.due === 'overdue'

// --- Tools -----------------------------------------------------------------

type Handlers = { [N in ToolName]: (input: ToolInput<N>, context: ToolContext) => ToolOutput<N> }

export const HANDLERS: Handlers = {
  brain_search({ query, limit = 10 }, context) {
    const { nodes } = look(context)
    const aliases = new Map<string, string[]>()
    const terms = context.db.prepare('SELECT concept_id AS id, label FROM term ORDER BY norm').all() as { id: string; label: string }[]
    for (const { id, label } of terms) aliases.set(id, [...(aliases.get(id) ?? []), label])

    const wanted = normalizeTerm(query)
    const matches = [...nodes.values()]
      .map(({ concept: { id, title } }) => {
        const others = [...new Set(aliases.get(id) ?? [])].filter((label) => label !== title)
        return { conceptId: id, title, aliases: others, score: scoreOf(wanted, [title, ...others]) }
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || (a.conceptId < b.conceptId ? -1 : 1))
    return { matches: matches.slice(0, limit).map(({ score: _, ...m }) => m) }
  },

  brain_get_overview(_, context) {
    const brain = look(context)
    return {
      subjects: brain.topics.map(({ id, title }) => {
        const concepts = brain.conceptsOf(id).map((n) => progressOf(n, context.asOf))
        const levels = [0, 0, 0, 0, 0, 0]
        for (const { level } of concepts) if (level !== null) levels[level]!++
        return {
          subjectId: id,
          title,
          concepts: concepts.length,
          assessed: concepts.filter((c) => c.level !== null).length,
          levels,
          due: concepts.filter(isDue).length,
        }
      }),
    }
  },

  brain_get_subject_map({ subjectId }, context) {
    const brain = look(context)
    const { title } = topicOf(brain, subjectId)
    const concepts = brain.conceptsOf(subjectId)
    const ids = new Set(concepts.map((n) => n.concept.id))
    return {
      subjectId,
      title,
      concepts: concepts.map((n) => progressOf(n, context.asOf)),
      links: brain.edges.filter((e) => ids.has(e.src) && ids.has(e.dst)).map((e) => ({ from: e.src, to: e.dst, kind: e.kind })),
    }
  },

  brain_plan_frontier({ subjectId }, context) {
    const { db, asOf } = context
    const brain = look(context)
    const asked = subjectId === undefined ? [...brain.nodes.values()] : brain.conceptsOf(topicOf(brain, subjectId).id)
    const shown = new Map(asked.map((n) => [n.concept.id, progressOf(n, asOf)]))
    const graph = loadGraph(db)
    const visible: GraphSnapshot = {
      ...graph,
      concepts: Object.fromEntries(Object.entries(graph.concepts).filter(([id]) => brain.nodes.has(id))),
      edges: brain.edges,
    }
    const plan = planFrontier(visible, projectBrain(db, { asOf }), null)
    const only = <T extends { conceptId: string }>(items: T[]) =>
      items.flatMap((item) => {
        const progress = shown.get(item.conceptId)
        return progress ? [{ item, progress }] : []
      })
    return {
      ready: only(plan.teach).map(({ progress }) => ({ ...progress, reason: 'prerequisites_ready' })),
      blocked: only(plan.blocked).map(({ item, progress }) => ({
        ...progress,
        reason: 'prerequisite_needed',
        waitingFor: item.waitingFor,
      })),
      review: only(plan.review).map(({ item, progress }) => ({
        ...progress,
        // Whether a lapse or a misconception is behind it is the learner's business.
        reasons: [...new Set(item.reasons.map((r) => (r === 'repair' || r === 'contested' ? 'recheck' : r)))],
      })),
    }
  },

  brain_find_analogies({ conceptId }, context) {
    const brain = look(context)
    const id = conceptOf(context.db, brain, conceptId)?.concept.id
    if (id === undefined) throw hidden('concept')
    return {
      conceptId: id,
      analogies: brain.edges
        .filter((e) => e.kind === 'analogy' && (e.src === id || e.dst === id))
        .map((e) => ({
          ...progressOf(brain.nodes.get(e.src === id ? e.dst : e.src)!, context.asOf),
          reason: 'approved_analogy',
        })),
    }
  },

  brain_log_external_exposure({ conceptId, topicLabel, ...signal }, context) {
    const { db, asOf: now, digestKey, grant } = context
    const receiptId = context.receiptId(signal.requestId)
    const brain = look(context)
    let target: { conceptId: string } | { topicLabel: string }
    if (conceptId === undefined) {
      // A label that names one visible concept counts as that concept, so both spellings share one daily signal.
      const named = conceptsNamed(db, brain, topicLabel!)
      target = named.length === 1 ? { conceptId: named[0]! } : { topicLabel: topicLabel! }
    } else {
      const concept = conceptOf(db, brain, conceptId)
      if (!concept) return { receiptId, status: 'ignored' }
      target = { conceptId: concept.concept.id }
    }
    const { status } = recordSignal(db, { ...signal, ...target }, { principal: grant.id, now, digestKey })
    return { receiptId, status }
  },
}

function conceptsNamed(db: DatabaseSync, brain: ScopedBrain, label: string): string[] {
  const rows = db.prepare('SELECT DISTINCT concept_id AS id FROM term WHERE norm = ?').all(normalizeTerm(label)) as { id: string }[]
  return rows.map((r) => r.id).filter((id) => brain.nodes.has(id))
}

/** 2 for the exact name, up to 1.5 when a name contains the query, else the share of its words that begin a word of one name. */
function scoreOf(wanted: string, labels: readonly string[]): number {
  if (wanted === '') return 0
  const words = wanted.split(' ')
  return Math.max(
    ...labels.map((label) => {
      const norm = normalizeTerm(label)
      if (norm === wanted) return 2
      if (wanted.length > 2 && ` ${norm}`.includes(` ${wanted}`)) return 1 + wanted.length / norm.length / 2
      const known = norm.split(' ')
      const hits = words.filter((w) => known.some((k) => (w.length < 3 ? k === w : k.startsWith(w))))
      return hits.length / words.length
    }),
  )
}
