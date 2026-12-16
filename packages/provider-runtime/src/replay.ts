import type { AssessmentProposal } from '@agora/contracts'
import { ProviderBrief, type AssessBrief } from './briefs.ts'
import { outlineCourse } from './course-catalog.ts'
import type { BoundRequest, EventBody, ProviderCaps, ProviderEvent, ProviderHandle, ProviderStatus, TutorProvider } from './types.ts'

const CAPS: ProviderCaps = {
  instructions: 'input-only',
  structured: 'schema',
  resume: false,
  cancellation: true,
  toolIsolation: true,
  mcp: 'none',
}

/**
 * A fixed stand-in for a model, for tests, CI and offline demos. The same brief always gives the same result.
 * It compares words with the rubric and its anchors, so it can check that an answer covers a point but does not
 * understand the answer.
 */
export class ReplayProvider implements TutorProvider {
  readonly id = 'replay'
  readonly label = 'Offline demo'

  async probe(): Promise<ProviderStatus> {
    return {
      available: true,
      binaryVersion: null,
      caps: CAPS,
      note: 'Works without a model. Grades open answers by comparing words with the rubric, so it can misjudge a good answer in unusual words.',
    }
  }

  async open(policyHash: string): Promise<ProviderHandle> {
    return { id: 'replay', policyHash }
  }

  async close(): Promise<void> {}

  async *run(_handle: ProviderHandle, request: BoundRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const { attemptId } = request
    const tag = (event: EventBody): ProviderEvent => ({ ...event, attemptId })
    yield tag({ type: 'ready', binaryVersion: null })
    if (signal.aborted) {
      yield tag({ type: 'error', code: 'cancelled', message: 'the attempt was cancelled' })
      return yield tag({ type: 'terminal', status: 'cancelled' })
    }
    const brief = ProviderBrief.safeParse(request.data)
    if (!brief.success) {
      yield tag({ type: 'error', code: 'malformed', message: 'unknown brief' })
      return yield tag({ type: 'terminal', status: 'failed' })
    }
    const { data } = brief
    yield tag({
      type: 'result',
      value: data.task === 'assess' ? assessByKeywords(data) : outlineCourse(data.request, data.size),
    })
    yield tag({ type: 'terminal', status: 'completed' })
  }
}

// --- Keyword grading -------------------------------------------------------

const STOP_WORDS = new Set(
  `a an the and or but if then than that this these those it its he she they them their there here is are was were be been
  being am do does did doing have has had having i me my you your we our us of in on at to from by with for as into onto out
  up down over under about so such can could will would shall should may might must just only also too very more most much
  many some any each every all both either neither one other another same own what which who whom whose when where why how
  say says said state states name names explain explains explained give gives describe describes lists list show shows
  correctly correct rather thing things get gets got let lets like because since while whether`.split(/\s+/),
)

/** Words that mean the same for grading purposes, by stem. */
const SYNONYMS: Record<string, string> = Object.fromEntries(
  [
    ['change', 'alter', 'modify', 'edit', 'tamper', 'differ', 'different', 'difference', 'another'],
    ['store', 'hold', 'contain', 'keep', 'record', 'save'],
    ['break', 'broken', 'fail', 'invalid', 'mismatch', 'wrong'],
    ['rewrite', 'redo', 'recompute', 'rehash', 'redone', 'recalculate', 'rebuild', 'remine'],
    ['next', 'follow', 'later', 'after', 'subsequent', 'successor'],
    ['previous', 'prior', 'before', 'earlier', 'parent'],
    ['example', 'instance', 'suppose', 'imagine', 'concrete', 'specific', 'specifically'],
    ['digest', 'hash', 'fingerprint'],
    ['need', 'require', 'depend', 'rely'],
    ['most', 'greatest', 'heaviest', 'total', 'accumulate', 'cumulative'],
    ['check', 'verify', 'validate', 'compare'],
    ['show', 'prove', 'proof', 'demonstrate'],
    ['true', 'truth', 'false', 'fact'],
    ['sibling', 'neighbour', 'neighbor'],
    ['token', 'word', 'lexeme'],
    ['produce', 'output', 'yield', 'emit'],
  ].flatMap(([head, ...rest]) => rest.map((word) => [stem(word!), stem(head!)])),
)

function stem(word: string): string {
  let w = word
  for (const [suffix, minimum] of [['ies', 5], ['ing', 6], ['ed', 5], ['es', 5], ['s', 4], ['ly', 5]] as const)
    if (w.length >= minimum && w.endsWith(suffix) && !w.endsWith('ss')) {
      w = suffix === 'ies' ? `${w.slice(0, -3)}y` : w.slice(0, -suffix.length)
      break
    }
  // `store`, `stor(ed)` and `stor(ing)` should agree, as should `stopp(ed)` and `stop`.
  return w.replace(/([b-df-hj-km-np-rtv-xz])\1$/, '$1').replace(/(?<=..)e$/, '')
}

/** Content words as stems, without merging synonyms. */
function stems(text: string): Set<string> {
  const words = text.toLowerCase().normalize('NFKC').replaceAll('’', "'").match(/[\p{L}\p{N}]+(?:'\p{L}+)?|[<>=+*/%^&|!;-]+/gu) ?? []
  return new Set(words.filter((w) => !STOP_WORDS.has(w) && !/n't$/.test(w)).map(stem))
}

/** Content words with synonyms merged. Words in `except` do not count. */
const terms = (text: string, except: ReadonlySet<string> = new Set()): Set<string> =>
  new Set([...stems(text)].filter((w) => !except.has(w)).map((w) => SYNONYMS[w] ?? w))

const NEGATION = /\b(?:no|not|never|cannot|nobody|nothing|none|neither|without|isn't|doesn't|don't|can't|won't)\b|n't\b/i
const common = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter((x) => b.has(x)).length
/** Share of `reference` that `answer` repeats. */
const containment = (reference: ReadonlySet<string>, answer: ReadonlySet<string>) =>
  reference.size === 0 ? 0 : common(reference, answer) / reference.size

interface Sentence {
  text: string
  start: number
  terms: Set<string>
}

/** Sentences with their position in the original string, which is never altered. */
function sentences(text: string): Sentence[] {
  return [...text.matchAll(/\S[^.!?;\n]*(?:[.!?;](?!\s|$)[^.!?;\n]*)*[.!?;]?/gu)]
    .map((m) => ({ text: m[0].trimEnd(), start: m.index, terms: terms(m[0]) }))
    .filter((s) => s.text !== '')
}

const byteSpan = (answer: string, s: Sentence) => {
  const startByte = Buffer.byteLength(answer.slice(0, s.start))
  return { startByte, endByte: startByte + Buffer.byteLength(s.text) }
}

export function assessByKeywords(brief: AssessBrief): AssessmentProposal {
  const { answer } = brief
  const parts = sentences(answer)
  const said = terms(answer)
  // Repeating the question proves nothing, but saying the same thing in new words does.
  const asked = stems(brief.question)
  const fresh = terms(answer, asked)
  const good = sentences(brief.anchors?.good ?? '')
  const goodTerms = terms(brief.anchors?.good ?? '')
  const badTerms = terms(brief.anchors?.nearMiss ?? '')
  const negated = NEGATION.test(answer)

  const nearGood = containment(goodTerms, said) >= 0.6
  // The accepted answer can share most of its words with a false belief it argues against.
  const repeatsGood = containment(goodTerms, said) >= 0.85
  const asserted = brief.misconceptions.find((m) => {
    if (repeatsGood) return false
    const claim = terms(m.statement)
    return parts.some(
      (s) => claim.size >= 3 && containment(claim, s.terms) >= 0.75 && NEGATION.test(s.text) === NEGATION.test(m.statement),
    )
  })
  const nearMiss =
    !nearGood &&
    badTerms.size >= 2 &&
    containment(badTerms, said) >= 0.75 &&
    containment(said, badTerms) >= 0.5 &&
    negated === NEGATION.test(brief.anchors!.nearMiss)
  const agrees = /^\s*(?:yes|right|true|correct|agreed|exactly|sure)\b/i.test(answer)

  // Each sentence of the good answer speaks for the clause it overlaps most.
  const clauses = brief.criteria.map((c) => terms(c.text))
  const owner = good.map((s) => {
    const scores = clauses.map((clause) => common(clause, s.terms))
    const best = Math.max(...scores)
    return best === 0 ? -1 : scores.indexOf(best)
  })

  const contradiction = asserted || nearMiss
  const observations = brief.criteria.map((criterion, i) => {
    const own = clauses[i]!
    const others = new Set(clauses.flatMap((clause, j) => (j === i ? [] : [...clause])))
    // Some clauses fit any topic ("gives a valid counterexample"). The whole good answer stands in for them.
    const isGeneric = common(own, goodTerms) < 2
    const supporting = isGeneric
      ? [...goodTerms]
      : good.flatMap((s, j) => (owner[j] === i ? [...s.terms].filter((t) => !others.has(t)) : []))
    const vocabulary = new Set([...own, ...supporting])
    // A word that several clauses share says little about which one was met.
    const weigh = (words: ReadonlySet<string>) =>
      [...vocabulary].reduce((sum, t) => sum + (words.has(t) ? (others.has(t) && !isGeneric ? 0.5 : 1) : 0), 0)
    const reachable = weigh(new Set([...vocabulary].filter((t) => !terms(brief.question).has(t))))
    const counted = reachable >= 2 ? fresh : said
    const needed = Math.min(criterion.extension ? 4 : isGeneric ? 3 : 2, weigh(vocabulary))
    const best = parts
      .map((s) => ({ s, score: weigh(reachable >= 2 ? terms(s.text, asked) : s.terms) }))
      .sort((a, b) => b.score - a.score || a.s.start - b.s.start)[0]
    const meets = nearGood || (weigh(counted) >= needed && !(agrees && isGeneric))
    if (contradiction && i === 0 && parts[0])
      return { criterionId: criterion.id, finding: 'contradicted' as const, evidence: byteSpan(answer, best?.s ?? parts[0]) }
    if (meets && !contradiction && best)
      return { criterionId: criterion.id, finding: 'met' as const, evidence: byteSpan(answer, best.s) }
    return { criterionId: criterion.id, finding: 'missing' as const, evidence: null }
  })
  return { probeId: brief.probeId, observations, errorCode: asserted?.code ?? null, candidates: [] }
}
