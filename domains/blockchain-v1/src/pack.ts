import type { DatabaseSync } from 'node:sqlite'
import { publishDomain, type Change, type DomainPack, type PublishResult } from '@agora/brain-core'
import { CONCEPT_IDS as C, CONCEPTS } from './concepts.ts'

export const BLOCKCHAIN_TOPIC_ID = 'topic:blockchain'
export const BLOCKCHAIN_GOAL_ID = 'goal:blockchain-v1'

export const BLOCKCHAIN_PACK: DomainPack = {
  scope: 'blockchain',
  topicId: BLOCKCHAIN_TOPIC_ID,
  topics: [{ id: BLOCKCHAIN_TOPIC_ID, parent: null, title: 'Blockchain from First Principles' }],
  concepts: CONCEPTS.map((c) => ({ ...c })),
  edges: [
    { src: C.hash, dst: C.merkle, kind: 'hard', rationale: 'Rebuilding a root only proves something if any change to an input changes the hash.' },
    { src: C.hash, dst: C.transactions, kind: 'hard', rationale: 'Inputs name earlier transactions by hash, and the signature covers that hash.' },
    { src: C.hash, dst: C.forkChoice, kind: 'hard', rationale: 'Work is the search for a low hash, and buried work counts only because blocks link by hash.' },
    { src: C.merkle, dst: C.build, kind: 'hard', rationale: 'The header commits to the body through a Merkle root.' },
    { src: C.transactions, dst: C.build, kind: 'hard', rationale: 'Choosing a valid body means judging transactions in order.' },
    { src: C.forkChoice, dst: C.build, kind: 'hard', rationale: 'The builder must pick the best tip and meet the target.' },
    { src: C.transactions, dst: C.forkChoice, kind: 'soft', rationale: 'Double spending is the reason an agreed order matters.' },
  ],
  goal: {
    id: BLOCKCHAIN_GOAL_ID,
    title: 'Build and defend a minimal blockchain from first principles',
    targets: CONCEPTS.map((c) => ({ conceptId: c.id, level: 5 })),
  },
}

/** Safe to call on every start. Applies the pack once, and again only when its content changes. */
export const seedBlockchainDomain = (db: DatabaseSync, by: Partial<Change> = {}): PublishResult =>
  publishDomain(db, BLOCKCHAIN_PACK, { now: by.now ?? Date.now(), actor: by.actor ?? 'domain:blockchain-v1' })
