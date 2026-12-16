import { currentProjection, type BrainProjection, type GraphSnapshot } from '@agora/brain-core'
import type {
  AssessmentContract,
  CheckPayload,
  ConceptProjection,
  Outcome,
  ProbeSpec,
  SkillMapSnapshot,
  StageAnswer,
  StageSpec,
  TurnBlock,
} from '@agora/contracts'
import { isStageFamily, solveScenario } from '@agora/domain-blockchain'
import { clip, firstSentences, levelBar, bar } from './text.ts'

/**
 * Every sentence the tutor says comes from here or from the reviewed contract. Model output is never shown.
 * Feedback names what was right or wrong and stops there.
 */

export const progress = (text: string, outcome: Outcome | null = null): TurnBlock => ({
  type: 'progress',
  text: clip(text, 600),
  outcome,
})

export const explanation = (text: string): TurnBlock => ({ type: 'explanation', text: clip(text, 1200), reveals: true })

export const mapBlock = (snapshot: SkillMapSnapshot): TurnBlock => ({ type: 'skill_map', snapshot })

/** One mount per question, so the Stage can restore its recorded actions after a reload. */
export const mountOf = (probeId: string): string => `stage:${probeId}`.slice(0, 200)

/** The question, always last. Its Stage comes right before it. */
export function question(probe: ProbeSpec, concept: string, templateId: string): TurnBlock[] {
  return [
    ...(probe.stage
      ? [{ type: 'stage' as const, mount: mountOf(probe.probeId), artifact: probe.stage, readOnly: false }]
      : []),
    {
      type: 'ask',
      templateId,
      slots: { concept: clip(concept, 400) },
      text: probe.prompt,
      responseKind: probe.responseKind,
      probeId: probe.probeId,
    },
  ]
}

const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six']

/** What the learner did, quoting their own words where the grader pointed at them. */
export function feedback(check: CheckPayload, contract: AssessmentContract, answer: string | null): string {
  const mandatory = check.criteria.filter((c) => c.role === 'mandatory')
  const met = mandatory.filter((c) => c.finding === 'met')
  const quote = (c: CheckPayload['criteria'][number] | undefined) => {
    if (!c?.evidence || !('startByte' in c.evidence) || answer === null) return null
    const words = Buffer.from(answer).subarray(c.evidence.startByte, c.evidence.endByte).toString()
    return `"${clip(words.replace(/\s+/g, ' ').trim(), 160)}"`
  }
  const isStage = check.receiptDigest !== null
  if (met.length === mandatory.length && !check.error) {
    if (isStage) return 'Your answer matches what the server worked out for itself.'
    const words = quote(met.findLast((c) => c.evidence !== null))
    return words ? `That holds. The step that carries it: ${words}` : 'That holds.'
  }
  if (answer === null && !isStage) return 'Noted as not recalled.'
  const belief = contract.misconceptions.find((m) => m.code === check.error?.code)
  if (belief) {
    const words = quote(check.criteria.find((c) => c.finding === 'contradicted'))
    return words ? `You wrote ${words}. Hold that against what follows.` : `Your answer fits this idea: "${belief.statement}" It leads to a contradiction.`
  }
  const contradicted = mandatory.find((c) => c.finding === 'contradicted')
  if (contradicted) {
    const words = quote(contradicted)
    return words ? `This part does not hold: ${words}` : 'Part of this does not hold.'
  }
  if (isStage) {
    const wrong = mandatory.filter((c) => c.finding !== 'met')
    return `${met.length} of ${mandatory.length} parts match. Not yet: ${wrong.map((c) => c.text).join(' ')}`
  }
  if (mandatory.some((c) => c.finding === 'unclear')) return 'I cannot tell which way you mean this, so it has not been counted.'
  if (met.length === 0) return 'This does not answer the question yet.'
  return `${COUNT[met.length] ?? met.length} of ${mandatory.length} parts ${met.length === 1 ? 'is' : 'are'} there. Something is still missing.`
}

/** A smaller question that puts pressure on the mistake without giving the answer. */
export function narrowingLead(check: CheckPayload, contract: AssessmentContract): string {
  const belief = contract.misconceptions.find((m) => m.code === check.error?.code)
  return belief ? `First settle this: ${belief.discriminatingFollowUp}\nThen answer again.` : `Try a smaller case first. ${contract.remediation}\nThen answer again.`
}

export const CLARIFY_LEAD = 'Say the same thing in one or two plain sentences, and name exactly what causes what.'

/** At most three short sentences that give the answer away. */
export function revealText(probe: ProbeSpec, contract: AssessmentContract): string {
  if (isStageFamily(probe.family) && probe.seed !== null && probe.stage)
    return `${describeSolution(solveScenario(probe.family, probe.seed), probe.stage.spec)} ${firstSentences(contract.definition, 1)}`
  const family = contract.families.find((f) => f.id === probe.family)
  if (family?.kind === 'defense') {
    const belief = contract.misconceptions.find((m) => m.code === probe.claimTests[0])
    const verdict = belief ? `"${belief.statement}" is false.` : family.anchors.positive[0]!
    return firstSentences(belief ? `${verdict} ${contract.objective.boundary}` : verdict, 3)
  }
  if (family && family.kind !== 'teach_back') return firstSentences(family.anchors.positive[0]!, 3)
  return firstSentences(`${firstSentences(contract.definition, 2)} ${contract.objective.boundary}`, 3)
}

const list = (items: readonly (string | number)[]): string =>
  items.length === 0 ? 'none' : items.length === 1 ? `${items[0]}` : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
const short = (hash: string) => hash.slice(0, 8)

/** One sentence per scenario, ending in a full stop. */
function describeSolution(answer: StageAnswer, spec: StageSpec): string {
  const labelOf = (id: string) =>
    (spec.kind === 'fork-choice' && spec.mode === 'reorg' && spec.blocks.find((b) => b.id === id)?.label) || short(id)
  switch (answer.kind) {
    case 'hash-chain':
      return `Local checks fail at ${list(answer.invalidHeights)}, and blocks ${list(answer.rewriteHeights)} would have to be rewritten.`
    case 'merkle-proof':
      return answer.mode === 'assemble'
        ? `The path from leaf to root is ${list(answer.path.map((s) => `${short(s.hash)} on the ${s.side}`))}.`
        : `The changed leaf is number ${answer.leafIndex}, counting from 0, found by comparing only ${answer.compared.length} nodes.`
    case 'utxo-ledger':
      return answer.mode === 'verdicts'
        ? `In order, the verdicts are ${list(answer.verdicts.map((v) => v.verdict.replaceAll('-', ' ')))}.`
        : `Whichever of the two comes first in the agreed order wins, so the winners are ${list(answer.winners.map(short))}.`
    case 'fork-choice':
      return answer.mode === 'reorg'
        ? `The best tip is ${labelOf(answer.tip)}, so ${list(answer.disconnected.map(labelOf))} leave and ${list(answer.connected.map(labelOf))} join.`
        : answer.publishAfter === null
          ? 'The private branch never has more work, so publishing it changes nothing.'
          : `Publishing first works after event ${answer.publishAfter + 1}, when the private branch has more work.`
    case 'block-builder':
      return answer.mode === 'build'
        ? `A valid block takes ${answer.txids.length} transactions on parent ${short(answer.header.prevHash)} with nonce ${answer.header.nonce}.`
        : `The verdicts are ${list(answer.verdicts.map((v) => `${v.label} ${v.verdict.replaceAll('-', ' ')}`))}.`
    case 'prediction': {
      const choices = spec.kind === 'prediction' ? spec.choices : []
      const labels = answer.choiceIds.map((id) => choices.find((c) => c.id === id)?.label ?? id)
      return `The right choice is ${list(labels.map((l) => `"${clip(l.replace(/[.\s]+$/, ''), 160)}"`))}.`
    }
  }
}

/** Level changes in this turn, as one line each. */
export function levelChanges(graph: GraphSnapshot, before: BrainProjection, after: BrainProjection): { text: string; up: boolean }[] {
  return Object.values(graph.concepts).flatMap((c) => {
    const [was, is] = [currentProjection(before, graph, c.id), currentProjection(after, graph, c.id)]
    if (!is || (was?.level ?? 0) === is.level) return []
    const title = graph.contracts[`${c.id}@${c.ver}`]?.title ?? c.id
    return [{ text: `${title}: ${levelBar(is.level)}, was ${was?.level ?? 0}.`, up: is.level > (was?.level ?? 0) }]
  })
}

/** The whole goal in a few lines. Unsampled skills are named as such, never shown as zero. */
export function progressReport(map: SkillMapSnapshot): string {
  const targets = new Set(map.goal?.targets.map((t) => t.conceptId))
  const nodes = map.nodes.filter((n) => targets.has(n.concept.id))
  const head = `${bar(Math.round(map.scaleProgress / 10))} ${map.scaleProgress}% of the scale across ${nodes.length} skills, ${map.unsampledCount} not sampled yet.`
  const lines = nodes.map((n) => `${statusOf(n.projection)}  ${clip(n.concept.title, 34)}`)
  let text = head
  for (const [i, line] of lines.entries()) {
    const more = `\n…and ${lines.length - i} more.`
    if (text.length + line.length + more.length + 1 > 600) return text + more
    text += `\n${line}`
  }
  return text
}

const statusOf = (p: ConceptProjection): string => (p.assessed ? levelBar(p.level) : 'not sampled     ')
