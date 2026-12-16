import { BrainError, digestOf } from '@agora/brain-core'
import { StageAnswer, StageArtifact, type GradeReceipt } from '@agora/contracts'
import { CONCEPTS } from './concepts.ts'
import { PACK_VERSION, validatorId } from './families.ts'
import { blockAssembly, blockAudit } from './scenarios/blocks.ts'
import { privateForkRace, reorgTrace } from './scenarios/forks.ts'
import { commitmentAudit, tamperTrace } from './scenarios/hashing.ts'
import { pathAssembly, tamperLocalization } from './scenarios/merkle.ts'
import type { Scenario, ScenarioFamily } from './scenarios/scenario.ts'
import { doubleSpendOrdering, utxoVerdicts } from './scenarios/transactions.ts'

const FAMILIES = {
  'hash-chain-tamper-trace': tamperTrace,
  'commitment-audit': commitmentAudit,
  'merkle-path-assembly': pathAssembly,
  'merkle-tamper-localization': tamperLocalization,
  'utxo-verdicts': utxoVerdicts,
  'double-spend-ordering': doubleSpendOrdering,
  'fork-choice-reorg': reorgTrace,
  'private-fork-race': privateForkRace,
  'minimal-block-assembly': blockAssembly,
  'block-audit': blockAudit,
} as const

export type StageFamilyId = keyof typeof FAMILIES
export const STAGE_FAMILY_IDS = Object.keys(FAMILIES) as StageFamilyId[]
export const isStageFamily = (id: string): id is StageFamilyId => Object.hasOwn(FAMILIES, id)

/** Families differ in their answer type. `accepts` checks it before `grade` ever sees an answer. */
const familyOf = (id: StageFamilyId) => FAMILIES[id] as unknown as ScenarioFamily

const promptOf = (id: StageFamilyId) =>
  CONCEPTS.flatMap((c) => c.contract.families).find((f) => f.id === id)!.prompt

const instanceOf = (family: StageFamilyId, scenario: Scenario) =>
  `${family}:${digestOf(scenario.spec).slice(0, 32)}`

export interface PublicScenario {
  /** Pass as the probe's `instance`, so a repeated scenario cannot earn credit twice. */
  instance: string
  prompt: string
  artifact: StageArtifact
}

/**
 * Builds one interactive task. Use a fresh random seed and keep it on the server, in the probe's `seed`.
 * Nothing returned here contains the seed, the answer or a verdict.
 */
export function generateScenario(family: StageFamilyId, seed: string): PublicScenario {
  const scenario = familyOf(family).build(seed)
  const instance = instanceOf(family, scenario)
  return {
    instance,
    prompt: promptOf(family),
    artifact: StageArtifact.parse({
      hash: digestOf(scenario.spec),
      kind: scenario.spec.kind,
      rendererVersion: PACK_VERSION,
      scenarioId: instance,
      title: scenario.title,
      alt: scenario.alt,
      spec: scenario.spec,
    }),
  }
}

/** The answer, for use after the learner's own answer is locked. */
export const solveScenario = (family: StageFamilyId, seed: string): StageAnswer =>
  familyOf(family).build(seed).reference

/**
 * Rebuilds the scenario from its seed and grades the answer against an independent computation. Nothing the
 * client says about correctness is read.
 */
export function gradeScenario(family: StageFamilyId, seed: string, answer: unknown): GradeReceipt {
  const parsed = StageAnswer.safeParse(answer)
  const { build, accepts } = familyOf(family)
  if (!parsed.success || !accepts(parsed.data))
    throw new BrainError('invalid_assessment', `the answer does not fit ${family}`)
  const scenario = build(seed)
  const { findings, errorCode } = scenario.grade(parsed.data)
  const digest = digestOf({
    validator: validatorId(family),
    version: PACK_VERSION,
    instance: instanceOf(family, scenario),
    answer: parsed.data,
  })
  return {
    receiptId: `receipt:${digest.slice(0, 32)}`,
    validator: { kind: 'deterministic', id: validatorId(family), version: PACK_VERSION },
    digest,
    observations: Object.entries(findings).map(([criterionId, finding]) => ({ criterionId, finding })),
    errorCode,
  }
}
