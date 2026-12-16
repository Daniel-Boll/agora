import type { Capability, DifficultyBand, TaskFamily } from '@agora/contracts'
import { rubricFamily } from '@agora/brain-core'

export const PACK_VERSION = '1'

export const validatorId = (familyId: string): string => `blockchain-v1/${familyId}`

/** Cold retrieval: name the idea, then say why it works. Scores the recall clock. */
export const recallFamily = (f: {
  title: string
  prompt: string
  identify: string
  mechanism: string
  goodAnswer: string
  nearMiss: string
}): TaskFamily =>
  rubricFamily({
    id: 'recall',
    title: `Recall ${f.title}`,
    kind: 'retrieval',
    band: 'easy',
    targetLevel: 4,
    retrieval: true,
    prompt: f.prompt,
    criteria: [
      { id: 'identify', text: f.identify, role: 'mandatory', facet: 'recall', capability: 'identify', recallCore: true, requires: [] },
      { id: 'mechanism', text: f.mechanism, role: 'mandatory', facet: 'explanation', capability: 'mechanism', recallCore: true, requires: [] },
    ],
    anchors: { positive: [f.goodAnswer], negative: [f.nearMiss] },
  })

export const distinguishFamily = (f: {
  title: string
  prompt: string
  distinguish: string
  explain: string
  goodAnswer: string
  nearMiss: string
}): TaskFamily =>
  rubricFamily({
    id: 'distinguish',
    title: f.title,
    kind: 'distinguish',
    band: 'easy',
    targetLevel: 2,
    retrieval: false,
    prompt: f.prompt,
    criteria: [
      { id: 'tells-apart', text: f.distinguish, role: 'mandatory', facet: 'critique', capability: 'distinguish', recallCore: false, requires: [] },
      { id: 'says-why', text: f.explain, role: 'mandatory', facet: 'explanation', capability: 'explain', recallCore: false, requires: [] },
    ],
    anchors: { positive: [f.goodAnswer], negative: [f.nearMiss] },
  })

/** An interactive task whose answer the server recomputes from the seed. */
export const stageFamily = (f: {
  id: string
  title: string
  stageKind: NonNullable<TaskFamily['stageKind']>
  kind: 'application' | 'transfer'
  band: DifficultyBand
  prompt: string
  /** Criterion id to its rubric text. Ids match the scenario's findings. */
  criteria: Record<string, string>
  requires?: string[]
  discriminates: string[]
  goodAnswer: string
  nearMiss: string
}): TaskFamily => {
  const capability: Capability = f.kind === 'transfer' ? 'transfer' : 'apply'
  return {
    id: f.id,
    title: f.title,
    kind: f.kind,
    band: f.band,
    targetLevel: 4,
    responseKind: 'stage',
    retrieval: false,
    validator: { kind: 'deterministic', id: validatorId(f.id), version: PACK_VERSION },
    stageKind: f.stageKind,
    prompt: f.prompt,
    criteria: Object.entries(f.criteria).map(([id, text]) => ({
      id,
      text,
      role: 'mandatory',
      facet: 'application',
      capability,
      recallCore: false,
      requires: f.requires ?? [],
    })),
    discriminates: f.discriminates,
    anchors: { positive: [f.goodAnswer], negative: [f.nearMiss] },
  }
}
