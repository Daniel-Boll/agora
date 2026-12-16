import type { Assistance, Capability } from '@agora/contracts'

/**
 * What a capability also demonstrates. Deliberately one-way and short: applying a rule does not show the
 * learner can explain it, and nothing implies `defend` or `teach_back`.
 */
const IMPLIES: Record<Capability, readonly Capability[]> = {
  identify: [],
  distinguish: [],
  explain: ['identify'],
  mechanism: ['explain', 'identify'],
  apply: [],
  transfer: ['apply'],
  defend: ['explain', 'identify'],
  teach_back: ['mechanism', 'explain', 'identify'],
}

export function expandCapabilities(direct: Iterable<Capability>): Set<Capability> {
  const all = new Set<Capability>()
  for (const c of direct) {
    all.add(c)
    for (const implied of IMPLIES[c]) all.add(implied)
  }
  return all
}

/** A qualifying first submission that can support a promotion. */
export interface Witness {
  eventId: string
  seq: number
  atMs: number
  submissionId: string
  episode: string
  family: string
  assistance: Assistance
  cold: boolean
  strong: boolean
  /** The output was verified by a deterministic validator, with a receipt. */
  checked: boolean
  capabilities: Set<Capability>
  requires: string[]
}

export interface GateContext {
  level: number
  executable: boolean
  blocked: boolean
  /** Sequence of the latest transition into level 4. */
  reachedFourAt: number | null
}

/** Both must be genuinely separate attempts at separate reasoning tasks. */
export function independent(a: Witness, b: Witness): boolean {
  return a.episode !== b.episode && a.family !== b.family && a.submissionId !== b.submissionId
}

const unaided = (w: Witness) => w.assistance === 'none'

/** Tries the pair in both orders, since either witness may fill either role. */
const eitherWay = (a: Witness, b: Witness, test: (x: Witness, y: Witness) => boolean) => test(a, b) || test(b, a)

/** Whether an independent pair supports `target`. The caller has already checked recency and repairs. */
export function gateSatisfied(target: number, a: Witness, b: Witness, ctx: GateContext): boolean {
  if (!a.cold && !b.cold) return false
  const has = (w: Witness, c: Capability) => w.capabilities.has(c)
  switch (target) {
    case 1:
      return eitherWay(a, b, (x, y) => unaided(x) && has(x, 'identify') && has(y, 'distinguish'))
    case 2:
      return eitherWay(a, b, (x, y) => x.cold && has(y, 'explain'))
    case 3:
      return eitherWay(a, b, (x, y) => x.cold && has(y, 'apply'))
    case 4:
      return (
        !ctx.blocked &&
        unaided(a) &&
        unaided(b) &&
        (has(a, 'mechanism') || has(b, 'mechanism')) &&
        eitherWay(a, b, (x, y) => x.cold && has(y, 'apply') && (!ctx.executable || y.checked))
      )
    case 5:
      return (
        ctx.level === 4 &&
        ctx.reachedFourAt !== null &&
        a.seq > ctx.reachedFourAt &&
        b.seq > ctx.reachedFourAt &&
        !ctx.blocked &&
        unaided(a) &&
        unaided(b) &&
        a.strong &&
        b.strong &&
        eitherWay(a, b, (x, y) => has(x, 'defend') && has(y, 'teach_back'))
      )
    default:
      return false
  }
}
