import { CrystallizedTopicProposal, type Goal } from '@agora/contracts'
import { slugify } from '@agora/brain-core'
import { CourseDraft } from '@agora/provider-runtime'
import type { InquiryRequest } from './api.ts'
import { TutorError } from './errors.ts'

const BLOCKCHAIN =
  /\b(?:block ?chains?|bitcoin|merkle|utxos?|proofs?[- ]of[- ]work|double[- ]spend(?:ing|s)?|hash[- ]?chains?|nakamoto|fork[- ]choice|satoshi)\b/iu

export const asksForBlockchain = (message: string): boolean => BLOCKCHAIN.test(message)

const asKey = (text: string): string =>
  slugify(text)
    .normalize('NFKD')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')

/**
 * Turns an outline into a proposal the Brain can check. Only its form is repaired here: keys are normalized and
 * an edge to nowhere is dropped. Content that breaks a rule is rejected, not rewritten.
 */
export function toProposal(value: unknown, request: InquiryRequest): CrystallizedTopicProposal {
  const draft = CourseDraft.safeParse(value)
  if (!draft.success) throw new TutorError('provider_failed', 'the course outline does not have the required shape', draft.error.issues)
  const { scope, topicTitle, goalTitle, concepts, edges } = draft.data
  const keys = new Map<string, string>()
  for (const [i, c] of concepts.entries()) keys.set(c.key, asKey(c.key) || asKey(c.title) || `concept-${i + 1}`)
  const unknown = Object.keys(request.resolutions ?? {}).filter((key) => ![...keys.values()].includes(key))
  if (unknown.length > 0) throw new TutorError('invalid_request', `no concept ${unknown[0]} to resolve`)
  const subject = asKey(scope) || asKey(topicTitle) || 'topic'
  const parsed = CrystallizedTopicProposal.safeParse({
    v: 1,
    scope: subject,
    topic: { key: asKey(topicTitle) || subject, title: topicTitle },
    goal: { title: goalTitle, targetLevel: request.targetLevel },
    concepts: concepts.map((c) => {
      const key = keys.get(c.key)!
      return {
        ...c,
        key,
        // A label repeated as its own alias adds nothing.
        aliases: [...new Set(c.aliases.map((a) => a.trim()))].filter((a) => a !== '' && a.toLowerCase() !== c.title.toLowerCase()).slice(0, 12),
        tasks: c.tasks.map((t) => ({ ...t, key: asKey(t.key) || asKey(t.title) })),
        misconceptions: c.misconceptions,
        resolution: request.resolutions?.[key] ?? null,
      }
    }),
    edges: edges
      .filter((e) => keys.has(e.src) && keys.has(e.dst) && e.src !== e.dst)
      .map((e) => ({ ...e, src: keys.get(e.src)!, dst: keys.get(e.dst)! }))
      // Same meaning either way round, and stored in one order.
      .filter((e, i, all) => all.findIndex((x) => x.src === e.src && x.dst === e.dst && x.kind === e.kind) === i),
  })
  if (!parsed.success)
    throw new TutorError('provider_failed', 'the course outline breaks a content rule', parsed.error.issues)
  return parsed.data
}

/** The opening line. It says what will happen, without teaching anything. */
export function openingText(goal: Goal, titles: string[], placement: boolean): string {
  const shown = titles.slice(0, 10).join(', ')
  return placement
    ? `${goal.title}. The course covers ${shown}. First come three to five questions to find your starting point. You get no feedback until they are done, and "I don't recall" is a useful answer.`
    : `${goal.title}. It covers ${shown}. Your earlier answers already show where to start.`
}
