import type { AssessmentContract, ConceptStatus, Edge } from '@agora/contracts'

export type ConceptKey = string

export const conceptKey = (conceptId: string, ver: number): ConceptKey => `${conceptId}@${ver}`

export interface ConceptRef {
  conceptId: string
  ver: number
}

export interface GraphConcept {
  id: string
  scope: string
  slug: string
  status: ConceptStatus
  redirect: string | null
  /** Latest approved assessment version. */
  ver: number
}

/**
 * How historical observations on one concept version are read after a merge or split. Anything not listed
 * stays with the old concept. No observation ever maps to two places.
 */
export interface Equivalence {
  rev: number
  from: ConceptRef
  /** Old family id to the single concept and family that measures the same thing. */
  families: Record<string, ConceptRef & { family: string }>
  /** Set only when the retrieval objective is identical. */
  recall: { objective: string; to: ConceptRef & { objective: string } } | null
  claims: Record<string, ConceptRef & { code: string }>
  /** Every concept that inherits the old subject matter. Used for exposure, never for credit. */
  successors: ConceptRef[]
}

export interface GraphSnapshot {
  revision: number
  concepts: Record<string, GraphConcept>
  contracts: Record<ConceptKey, AssessmentContract>
  edges: Edge[]
  equivalences: Equivalence[]
}

export function activeConcepts(graph: GraphSnapshot): GraphConcept[] {
  return Object.values(graph.concepts)
    .filter((c) => c.status === 'active')
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

export function contractOf(graph: GraphSnapshot, conceptId: string): AssessmentContract | undefined {
  const concept = graph.concepts[conceptId]
  return concept && graph.contracts[conceptKey(conceptId, concept.ver)]
}

export interface HardGraph {
  parents(id: string): string[]
  children(id: string): string[]
}

export function hardGraph(edges: readonly Edge[]): HardGraph {
  const parents = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, k: string, v: string) => {
    const list = m.get(k)
    if (list) list.push(v)
    else m.set(k, [v])
  }
  for (const e of edges) {
    if (e.kind !== 'hard') continue
    push(parents, e.dst, e.src)
    push(children, e.src, e.dst)
  }
  for (const list of [...parents.values(), ...children.values()]) list.sort()
  return { parents: (id) => parents.get(id) ?? [], children: (id) => children.get(id) ?? [] }
}

/** Everything reachable from `starts`, including them. Shared diamonds are counted once. */
export function closure(starts: Iterable<string>, next: (id: string) => string[]): Set<string> {
  const seen = new Set(starts)
  const stack = [...seen]
  for (let id = stack.pop(); id !== undefined; id = stack.pop())
    for (const n of next(id))
      if (!seen.has(n)) {
        seen.add(n)
        stack.push(n)
      }
  return seen
}

/** Shortest path following hard edges, or null. */
export function findPath(from: string, to: string, next: (id: string) => string[]): string[] | null {
  const cameFrom = new Map<string, string | null>([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    if (id === to) {
      const path: string[] = []
      for (let at: string | null = id; at !== null; at = cameFrom.get(at) ?? null) path.unshift(at)
      return path
    }
    for (const n of next(id))
      if (!cameFrom.has(n)) {
        cameFrom.set(n, id)
        queue.push(n)
      }
  }
  return null
}

export type TopologicalResult = { ok: true; order: string[] } | { ok: false; witness: string[] }

/** Kahn's algorithm over the hard subgraph. On failure returns one concrete cycle, first node repeated last. */
export function topologicalOrder(edges: readonly Edge[]): TopologicalResult {
  const g = hardGraph(edges)
  const inDegree = new Map<string, number>()
  for (const e of edges) {
    if (e.kind !== 'hard') continue
    inDegree.set(e.src, inDegree.get(e.src) ?? 0)
    inDegree.set(e.dst, (inDegree.get(e.dst) ?? 0) + 1)
  }
  const queue = [...inDegree].filter(([, n]) => n === 0).map(([id]) => id).sort()
  const order: string[] = []
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    order.push(id)
    for (const child of g.children(id)) {
      const left = inDegree.get(child)! - 1
      inDegree.set(child, left)
      if (left === 0) queue.push(child)
    }
  }
  if (order.length === inDegree.size) return { ok: true, order }
  // Every remaining node has a remaining parent, so walking parents must revisit one.
  const left = new Set([...inDegree.keys()].filter((id) => !order.includes(id)))
  const path: string[] = []
  let at = [...left].sort()[0]!
  while (!path.includes(at)) {
    path.push(at)
    at = g.parents(at).find((p) => left.has(p))!
  }
  return { ok: false, witness: [at, ...path.slice(path.indexOf(at)).reverse()] }
}
