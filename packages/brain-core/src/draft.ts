import {
  AssessmentContract,
  type Capability,
  type DraftConcept,
  type DraftTask,
  type Facet,
  type TaskFamily,
} from '@agora/contracts'

const TASKS: Record<DraftTask['kind'], { facet: Facet; capability: Capability; targetLevel: number }> = {
  distinguish: { facet: 'critique', capability: 'distinguish', targetLevel: 1 },
  trace: { facet: 'explanation', capability: 'explain', targetLevel: 2 },
  application: { facet: 'application', capability: 'apply', targetLevel: 4 },
  transfer: { facet: 'application', capability: 'transfer', targetLevel: 4 },
}

const RUBRIC_GRADER = { kind: 'model_rubric', id: 'agora-rubric-grader', version: '1' } as const

type RubricFamilyInput = Pick<
  TaskFamily,
  'id' | 'title' | 'kind' | 'band' | 'targetLevel' | 'retrieval' | 'prompt' | 'criteria' | 'anchors'
>

/** A task answered in the learner's own words and graded clause by clause. */
export const rubricFamily = (f: RubricFamilyInput): TaskFamily => ({
  ...f,
  responseKind: 'constructed',
  validator: RUBRIC_GRADER,
  stageKind: null,
  discriminates: [],
})

const clause = (
  id: string,
  text: string,
  capability: Capability,
  facet: Facet,
  role: 'mandatory' | 'extension' = 'mandatory',
) => ({ id, text, role, facet, capability, recallCore: false, requires: [] })

/** The same clauses for every concept, curated or minted in chat, so level 5 always means the same thing. */
export function defenseFamily(d: {
  title: string
  objection: string
  goodAnswer: string
  nearMiss: string
}): TaskFamily {
  return rubricFamily({
    id: 'defense',
    title: `Defend ${d.title} against an objection`,
    kind: 'defense',
    band: 'difficult',
    targetLevel: 5,
    retrieval: false,
    prompt: `Someone claims: "${d.objection}" How do you respond?`,
    criteria: [
      clause('addresses-objection', 'Addresses the actual objection rather than restating the rule.', 'defend', 'critique'),
      clause('corrects-or-qualifies', 'Correctly rejects or qualifies the claim and says why.', 'defend', 'critique'),
      clause('counterexample', 'Gives a valid counterexample and names the boundary it exposes.', 'defend', 'critique', 'extension'),
    ],
    anchors: { positive: [d.goodAnswer], negative: [d.nearMiss] },
  })
}

export function teachBackFamily(t: {
  title: string
  rule: string
  why: string
  boundary: string
  goodAnswer: string
  nearMiss: string
}): TaskFamily {
  return rubricFamily({
    id: 'teach-back',
    title: `Teach ${t.title}`,
    kind: 'teach_back',
    band: 'difficult',
    targetLevel: 5,
    retrieval: true,
    prompt: `Teach ${t.title} to someone who has never seen it.`,
    criteria: [
      clause('names-rule', t.rule, 'teach_back', 'recall'),
      clause('explains-why', t.why, 'teach_back', 'explanation'),
      clause('original-example', 'Works through an original example correctly.', 'teach_back', 'application'),
      clause('delimits', `States where it stops applying: ${t.boundary}`, 'teach_back', 'critique', 'extension'),
    ],
    anchors: { positive: [t.goodAnswer], negative: [t.nearMiss] },
  })
}

/**
 * Compiles a chat-minted draft into a full contract.
 *
 * Application clauses are marked as depending on the concept's hard prerequisites, since that is what a hard
 * edge asserts. A miss then suggests checking the prerequisite.
 */
export function compileDraft(draft: DraftConcept, hardPrerequisites: readonly string[]): AssessmentContract {
  const recall = rubricFamily({
    id: 'recall',
    title: `Recall ${draft.title}`,
    kind: 'retrieval',
    band: 'easy',
    targetLevel: 4,
    retrieval: true,
    prompt: draft.recall.prompt,
    criteria: [
      {
        id: 'identify',
        text: draft.recall.identify,
        role: 'mandatory',
        facet: 'recall',
        capability: 'identify',
        recallCore: true,
        requires: [],
      },
      {
        id: 'mechanism',
        text: draft.recall.mechanism,
        role: 'mandatory',
        facet: 'explanation',
        capability: 'mechanism',
        recallCore: true,
        requires: [],
      },
    ],
    anchors: { positive: [draft.recall.goodAnswer], negative: [draft.recall.nearMiss] },
  })

  const tasks = draft.tasks.map((t) => {
    const { facet, capability, targetLevel } = TASKS[t.kind]
    const applies = t.kind === 'application' || t.kind === 'transfer'
    return rubricFamily({
      id: `task-${t.key}`,
      title: t.title,
      kind: t.kind,
      band: t.band,
      targetLevel,
      retrieval: false,
      prompt: t.prompt,
      criteria: t.criteria.map((text, i) => ({
        id: `c${i + 1}`,
        text,
        role: 'mandatory',
        facet,
        capability,
        recallCore: false,
        requires: applies ? [...hardPrerequisites] : [],
      })),
      anchors: { positive: [t.goodAnswer], negative: [t.nearMiss] },
    })
  })

  const belief = draft.misconceptions[0]!
  const defense = defenseFamily({
    title: draft.title,
    objection: belief.statement,
    goodAnswer: belief.discriminatingFollowUp,
    nearMiss: belief.temptingAnswer,
  })
  const teachBack = teachBackFamily({
    title: draft.title,
    rule: draft.recall.identify,
    why: draft.recall.mechanism,
    boundary: draft.objective.boundary,
    goodAnswer: draft.recall.goodAnswer,
    nearMiss: draft.recall.nearMiss,
  })

  return AssessmentContract.parse({
    v: 1,
    title: draft.title,
    definition: draft.definition,
    objective: draft.objective,
    exclusions: draft.exclusions,
    qualifiers: draft.qualifiers,
    band: draft.band,
    // No trusted validator exists for a topic invented in chat.
    executable: false,
    recall: { objectiveId: `${draft.key}:recall`, prompt: draft.recall.prompt, families: ['recall'] },
    families: [recall, ...tasks, defense, teachBack],
    misconceptions: draft.misconceptions,
    remediation: draft.remediation,
  })
}
