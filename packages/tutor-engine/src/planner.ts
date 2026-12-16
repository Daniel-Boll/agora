import {
  closure,
  conceptKey,
  DAY_MS,
  hardGraph,
  issueProbe,
  MAX_PLACEMENT_PROBES,
  nextPlacement,
  nextTeaching,
  planFrontier,
  topologicalOrder,
  type ProbeRequest,
} from '@agora/brain-core'
import type { Outcome, ProbeSpec } from '@agora/contracts'
import { isStageFamily } from '@agora/domain-blockchain'
import {
  bandIndex,
  contractFor,
  isUseful,
  rankQuestions,
  stageRequest,
  stateOf,
  type Candidate,
  type World,
} from './questions.ts'
import type { EpisodeState, SessionState } from './state.ts'

const CHALLENGE_EVERY = 3
/** A concept outside the goal, or one it needs but does not name. */
const DEFAULT_LEVEL = 3

/** Concepts the goal names, plus everything they depend on. */
export function requiredLevels(w: World): Map<string, number> {
  const { parents } = hardGraph(w.graph.edges)
  const named = new Map(
    w.goal.targets
      .filter((t) => w.graph.concepts[t.conceptId]?.status === 'active')
      .map((t) => [t.conceptId, t.level]),
  )
  return new Map([...closure(named.keys(), parents)].sort().map((id) => [id, named.get(id) ?? DEFAULT_LEVEL]))
}

export const needsPlacement = (w: World): boolean =>
  ![...requiredLevels(w).keys()].some((id) => stateOf(w, id)?.assessed)

type Kind = EpisodeState['kind']

function open(w: World, s: SessionState, kind: Kind, request: ProbeRequest): ProbeSpec {
  const probe = issueProbe(w.graph, w.projection, request)
  s.focus = probe.conceptId
  s.episode = {
    id: probe.episode,
    conceptId: probe.conceptId,
    kind,
    families: [probe.family],
    misses: 0,
    unclear: false,
    revealed: false,
  }
  return probe
}

/** Chooses the next question, moving between phases where one is finished. Null means there is nothing to ask now. */
export function nextQuestion(w: World, s: SessionState): ProbeSpec | null {
  s.episode = null
  if (s.phase === 'placement') {
    const probe = placementQuestion(w, s)
    if (probe) return probe
    s.phase = 'teaching'
    s.placement = null
  }
  if (s.phase === 'complete') s.phase = 'teaching'
  if (s.phase === 'teaching') {
    const chosen = pinnedQuestion(w, s)
    if (chosen) return chosen
    const { targetsMet } = planFrontier(w.graph, w.projection, w.goal)
    const needsFinal = targetsMet && !s.finalPassed && s.mode === 'course'
    // Something due for review may no longer hold, so it comes before a final.
    if (!needsFinal || hasDueReview(w, s)) {
      const probe = teachingQuestion(w, s)
      if (probe || !targetsMet) return probe
    }
    if (!needsFinal) {
      s.finalPassed = true
      s.phase = 'complete'
      return null
    }
    s.phase = 'final'
    s.finalRounds++
    s.final = { round: s.finalRounds, done: [], later: [] }
  }
  const probe = finalQuestion(w, s)
  if (probe) return probe
  s.phase = 'complete'
  s.finalPassed = true
  s.final = null
  return null
}

// --- Placement -------------------------------------------------------------

function placementQuestion(w: World, s: SessionState): ProbeSpec | null {
  const p = s.placement
  if (!p || p.closed) return null
  const { samples } = p
  const choose = (extra: typeof samples = []) => nextPlacement(w.graph, w.projection, w.goal, [...samples, ...extra])
  const choice = p.redirect ? null : choose()
  const sampled = new Set(samples.map((x) => x.conceptId))
  const required = [...requiredLevels(w).keys()]
  const conceptId = p.redirect ?? choice?.conceptId ?? required.find((id) => !sampled.has(id)) ?? required[0]!
  const avoid = samples.filter((x) => x.conceptId === conceptId).map((x) => x.family)
  const ranked = rankQuestions(w, conceptId, { avoid })
  const candidate = ranked.find((c) => c.qualified && c.family.kind !== 'defense') ?? ranked[0] ?? rankQuestions(w, conceptId)[0]!
  const { family } = candidate
  // The batch counts only once its last question is marked, and that has to be known before asking it.
  const closes =
    choice === null ||
    samples.length + 1 >= MAX_PLACEMENT_PROBES ||
    (['pass', 'miss'] as const).every(
      (result) => choose([{ conceptId, family: family.id, band: family.band, result }]) === null,
    )
  return open(w, s, 'placement', { ...candidate.request, phase: 'placement', placement: { batchId: p.batchId, closes } })
}

// --- Teaching --------------------------------------------------------------

const hasDueReview = (w: World, s: SessionState): boolean => {
  const choice = nextTeaching(w.graph, w.projection, w.goal, { episodesSinceReview: s.episodesSinceReview, focus: s.focus })
  return choice?.mode === 'review' || choice?.mode === 'repair'
}

function teachingQuestion(w: World, s: SessionState): ProbeSpec | null {
  const choice = nextTeaching(w.graph, w.projection, w.goal, {
    episodesSinceReview: s.episodesSinceReview,
    focus: s.focus,
  })
  if (choice && choice.mode !== 'teach') {
    const only = choice.mode === 'repair' ? undefined : contractFor(w, choice.conceptId).recall.families
    const best = rankQuestions(w, choice.conceptId, { only })[0]
    const level = stateOf(w, choice.conceptId)?.level ?? 0
    if (best && (choice.mode === 'repair' ? isUseful(best) : best.cold && best.qualified)) {
      if (choice.mode === 'repair') return open(w, s, 'repair', best.request)
      return open(w, s, 'review', { ...best.request, phase: level > 0 ? 'review' : 'teaching' })
    }
  }
  if (s.passes >= CHALLENGE_EVERY && s.lastPassed !== null) {
    const probe = challengeQuestion(w, s, s.lastPassed)
    if (probe) return probe
  }
  const frontier = planFrontier(w.graph, w.projection, w.goal)
  // A prerequisite shown once today may only be waiting for tomorrow's recall. That should not stop the day's work.
  const shown = (id: string) => (stateOf(w, id)?.support.qualifiedPasses ?? 0) > 0
  const order = [
    ...(choice?.mode === 'teach' ? [choice.conceptId] : []),
    ...frontier.teach.map((x) => x.conceptId),
    ...frontier.blocked.filter((x) => x.waitingFor.every(shown)).map((x) => x.conceptId),
  ]
  const concepts = [...new Set(order)].sort((a, b) => Number(a === s.setAside) - Number(b === s.setAside))
  for (const conceptId of concepts) {
    // Coming back to what was just missed starts from an easier task.
    const best = rankQuestions(w, conceptId, { shift: conceptId === s.setAside ? 'easier' : s.shift })[0]
    if (best && isUseful(best)) return open(w, s, 'teach', { ...best.request, stretch: isStretch(w, best) })
  }
  return null
}

/** A defense before level 4 asks for more than the learner has claimed, so missing it costs nothing. */
const isStretch = (w: World, c: Candidate): boolean =>
  c.family.targetLevel === 5 && (stateOf(w, c.request.conceptId)?.level ?? 0) < 4

/** The learner's own choice comes before any schedule, until it is done or can teach nothing more today. */
function pinnedQuestion(w: World, s: SessionState): ProbeSpec | null {
  if (s.pinned === null) return null
  const conceptId = s.pinned
  const level = requiredLevels(w).get(conceptId) ?? 4
  const state = stateOf(w, conceptId)
  const unsettled = state?.repairs.some((r) => r.remaining.length > 0) || state?.claims.some((c) => c.blocking)
  const ranked = rankQuestions(w, conceptId, { shift: s.shift })
  const best = ranked[0]!
  const isFirst = s.focus !== conceptId
  if (((state?.level ?? 0) < level || unsettled) && isUseful(best))
    return open(w, s, 'teach', { ...best.request, stretch: isStretch(w, best) })
  // Nothing here can count right now, but the learner asked for it. Say so by making it practice.
  if (isFirst) return open(w, s, 'practice', { ...best.request, phase: 'practice' })
  s.pinned = null
  return null
}

function challengeQuestion(w: World, s: SessionState, conceptId: string): ProbeSpec | null {
  const defenses = contractFor(w, conceptId).families.filter((f) => f.kind === 'defense').map((f) => f.id)
  const fresh = rankQuestions(w, conceptId, { only: defenses }).find((c) => c.qualified)
  if (!fresh) return null
  s.passes = 0
  return open(w, s, 'challenge', { ...fresh.request, phase: 'challenge', stretch: isStretch(w, fresh) })
}

// --- Final -----------------------------------------------------------------

function finalQuestion(w: World, s: SessionState): ProbeSpec | null {
  const final = s.final!
  const inGoal = new Set(w.goal.targets.map((t) => t.conceptId).filter((id) => w.graph.concepts[id]?.status === 'active'))
  const sorted = topologicalOrder(w.graph.edges)
  const position = (id: string) => (sorted.ok ? sorted.order.indexOf(id) : -1)
  const targets = [...inGoal].sort((a, b) => position(a) - position(b) || (a < b ? -1 : 1))
  const waiting = targets.filter((id) => !final.done.includes(id))
  const conceptId = waiting.find((id) => !final.later.includes(id)) ?? waiting[0]
  if (conceptId !== undefined) {
    // Alternate between doing and teaching, so the final is not one kind of task repeated.
    const wantsTeaching = targets.indexOf(conceptId) % 2 === 1
    const suits = (c: Candidate) =>
      wantsTeaching ? c.family.kind === 'teach_back' : c.family.kind === 'application' || c.family.kind === 'transfer'
    const ranked = rankQuestions(w, conceptId)
    const best = ranked.find((c) => suits(c) && c.qualified) ?? ranked.find((c) => c.qualified) ?? ranked[0]!
    return open(w, s, 'final', { ...best.request, phase: 'final' })
  }
  if (final.done.includes(INTEGRATIVE)) return null
  return open(w, s, 'integrative', integrativeRequest(w, targets))
}

export const INTEGRATIVE = 'integrative'

/** One problem that needs the whole course. It belongs to the course result and never moves a concept. */
function integrativeRequest(w: World, targets: string[]): ProbeRequest {
  const { parents } = hardGraph(w.graph.edges)
  const last = targets
    .map((id) => ({ id, reach: closure([id], parents).size }))
    .sort((a, b) => b.reach - a.reach || targets.indexOf(b.id) - targets.indexOf(a.id))[0]!.id
  const contract = contractFor(w, last)
  const base = {
    probeId: w.newId('probe'),
    sessionId: w.sessionId,
    conceptId: last,
    episode: w.newId('episode'),
    phase: 'final' as const,
    courseOnly: true,
    now: w.now,
  }
  const stage = contract.families.find((f) => f.kind === 'application' && isStageFamily(f.id))
  if (stage && isStageFamily(stage.id)) return { ...base, ...stageRequest(w, { ...base, family: stage.id }, stage.id) }
  const teachBack = contract.families.find((f) => f.kind === 'teach_back')!
  const titles = targets.map((id) => contractFor(w, id).title)
  return {
    ...base,
    family: teachBack.id,
    instance: `integrative:${base.episode}`,
    prompt: `Build one example by hand that uses every skill in this course: ${titles.join('; ')}. Teach it step by step, and finish with where ${contract.title} stops applying.`,
  }
}

// --- After an answer -------------------------------------------------------

export type Move =
  /** This episode is over. Choose what comes next. */
  | 'advance'
  /** First miss: the same task, narrowed to the contradiction. */
  | 'narrow'
  /** The grader could not tell. Ask for the same point more clearly. */
  | 'clarify'
  /** Second miss: explain in three sentences at most, then test it from another angle. */
  | 'reveal'

/** What an outcome leads to. It reads only the session, so the help it implies can be recorded with the answer. */
export function judgeMove(s: SessionState, probe: ProbeSpec, outcome: Outcome): Move {
  const { episode } = s
  if (probe.phase === 'placement' || !episode) return 'advance'
  if (outcome === 'pass' || outcome === 'strong_pass') return 'advance'
  if (outcome === 'abstain' && !episode.unclear) return 'clarify'
  if (episode.revealed) return 'advance'
  return episode.misses === 0 ? 'narrow' : 'reveal'
}

/** Records the outcome in the session. Evidence goes to the ledger, not here. */
export function settle(s: SessionState, probe: ProbeSpec, outcome: Outcome, move: Move, unaided: boolean): void {
  const passed = outcome === 'pass' || outcome === 'strong_pass'
  const { episode } = s
  if (probe.phase === 'placement' && s.placement) {
    s.placement.samples.push({
      conceptId: probe.conceptId,
      family: probe.family,
      band: probe.band,
      result: passed ? 'pass' : outcome === 'abstain' ? 'ungraded' : 'miss',
    })
    if (probe.placement?.closes) s.placement.closed = true
    s.placement.redirect = null
    return
  }
  if (!episode) return
  if (move === 'clarify') {
    episode.unclear = true
    return
  }
  const isFirstTry = episode.misses === 0 && !episode.revealed
  if (s.phase === 'final') {
    if (passed && unaided) {
      s.final!.done.push(probe.courseOnly ? INTEGRATIVE : probe.conceptId)
      return
    }
    if (passed) {
      s.final!.later.push(probe.conceptId)
      return
    }
    // Any miss ends this final. The next one is new from the start.
    s.phase = 'teaching'
    s.final = null
  }
  if (passed && unaided && isFirstTry && episode.kind !== 'practice' && episode.kind !== 'challenge') s.passes++
  if (passed) {
    s.lastPassed = probe.conceptId
    if (s.setAside === probe.conceptId) s.setAside = null
  } else {
    episode.misses++
    if (move === 'reveal') {
      episode.revealed = true
      episode.misses = 0
    }
  }
  if (move !== 'advance') return
  if (!passed) s.setAside = probe.conceptId
  if (episode.kind === 'review') s.episodesSinceReview = 0
  else s.episodesSinceReview++
}

/** Another try at the same task inside the same episode, so it cannot count as a fresh attempt. */
export function followUpQuestion(w: World, s: SessionState, probe: ProbeSpec, lead: string): ProbeSpec {
  const request: ProbeRequest = {
    probeId: w.newId('probe'),
    sessionId: w.sessionId,
    conceptId: probe.conceptId,
    family: probe.family,
    episode: probe.episode,
    instance: probe.instance,
    phase: probe.phase === 'practice' ? 'practice' : s.phase === 'final' ? 'final' : 'teaching',
    courseOnly: probe.courseOnly && s.phase === 'final',
    claimTests: probe.claimTests,
    stretch: probe.stretch,
    now: w.now,
  }
  const fresh = isStageFamily(probe.family) ? stageRequest(w, request, probe.family) : request
  const base = fresh.prompt ?? basePrompt(w, probe)
  const prompt = `${lead}\n\n${base}`
  s.focus = probe.conceptId
  return issueProbe(w.graph, w.projection, { ...fresh, prompt: prompt.length <= 2000 ? prompt : base })
}

/** The wording before any follow-up was added in front of it. */
function basePrompt(w: World, probe: ProbeSpec): string {
  const contract = w.graph.contracts[conceptKey(probe.conceptId, probe.ver)]!
  const code = probe.family === 'defense' ? probe.claimTests[0] : undefined
  const belief = contract.misconceptions.find((m) => m.code === code)
  if (belief) return `Someone claims: "${belief.statement}" How do you respond?`
  if (probe.courseOnly) return probe.prompt
  return contract.families.find((f) => f.id === probe.family)!.prompt
}

/** A different task on the same idea, straight after the answer was shown. It stays in the tainted episode. */
export function retestQuestion(w: World, s: SessionState, probe: ProbeSpec): ProbeSpec | null {
  const used = s.episode?.families ?? [probe.family]
  const others = rankQuestions(w, probe.conceptId, { avoid: used })
  const best = others.sort(
    (a, b) =>
      Number(a.family.kind === 'defense' || a.family.kind === 'teach_back') -
        Number(b.family.kind === 'defense' || b.family.kind === 'teach_back') ||
      bandIndex(a.family.band) - bandIndex(b.family.band),
  )[0]
  if (!best || !s.episode) return null
  s.episode.families.push(best.family.id)
  s.focus = probe.conceptId
  return issueProbe(w.graph, w.projection, {
    ...best.request,
    episode: probe.episode,
    phase: probe.phase === 'practice' ? 'practice' : 'teaching',
    stretch: isStretch(w, best),
  })
}

/** An easier or harder question in place of the open one, on the same concept where possible. */
export function shiftedQuestion(w: World, s: SessionState, probe: ProbeSpec, shift: 'easier' | 'harder'): ProbeSpec | null {
  const beyond = (c: Candidate) =>
    shift === 'easier' ? bandIndex(c.family.band) < bandIndex(probe.band) : bandIndex(c.family.band) > bandIndex(probe.band)
  const pick = (conceptId: string) => {
    const options = rankQuestions(w, conceptId, { avoid: [probe.family], shift }).filter((c) => beyond(c) && c.qualified)
    return options.find(isUseful) ?? options[0]
  }
  const candidate = pick(probe.conceptId)
  if (!candidate) return null
  return open(w, s, 'teach', { ...candidate.request, stretch: shift === 'harder' && isStretch(w, candidate) })
}

/** When an answer about something unfinished could next count as memory, or null when nothing is waiting. */
export function nextUsefulAt(w: World): number | null {
  const times = [...requiredLevels(w)].flatMap(([id, level]) => {
    const p = stateOf(w, id)
    if (!p) return []
    const review = p.recallState && p.level > 0 ? [p.recallState.dueAt] : []
    const touched = p.support.latestCheckAt
    return p.level < level && touched !== null ? [touched + DAY_MS, ...review] : review
  })
  const ahead = times.filter((t) => t > w.now)
  return ahead.length === 0 ? null : Math.min(...ahead)
}
