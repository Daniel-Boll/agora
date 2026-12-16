import type { HashChainAnswer, PredictionAnswer } from '@agora/contracts'
import { seededRandom, sha256 } from '../crypto.ts'
import { buildHashChain, invalidHeights, tamper } from '../hash-chain.ts'
import { lines, met, sameSet, short, type ScenarioFamily } from './scenario.ts'

const NAMES = ['Ana', 'Bruno', 'Chen', 'Dara', 'Eli', 'Farah', 'Goro', 'Hana']

export const tamperTrace: ScenarioFamily<HashChainAnswer> = {
  accepts: (a): a is HashChainAnswer => a.kind === 'hash-chain',
  build(seed) {
    const r = seededRandom(seed)
    const entry = () => {
      const [from, to] = r.shuffle(NAMES)
      return `${from} pays ${to} ${r.int(2, 90)}`
    }
    const first = r.int(10, 900)
    const blocks = buildHashChain(Array.from({ length: r.int(5, 7) }, entry), first)
    const last = blocks.at(-1)!.height
    const height = first + r.int(1, blocks.length - 3)
    // The attacker stops before the tip, so some later link always gives the edit away.
    const rehashThrough = r.int(0, 3) === 0 ? null : r.int(height, last - 1)
    const attack = { height, newData: `${entry()} (edited)`, rehashThrough }

    const invalid = invalidHeights(tamper(blocks, attack))
    const rewrite = blocks.map((b) => b.height).filter((h) => h >= height)
    const later = rewrite.filter((h) => h > height)
    return {
      title: `An edit at block ${height}`,
      alt: lines(
        'Each block stores its data, the hash of the previous block, and its own hash over all three fields.',
        blocks.map((b) => `Block ${b.height}: "${b.data}", prev ${short(b.prevHash)}, hash ${short(b.hash)}`),
        `An attacker changes the data of block ${height} to "${attack.newData}".`,
        rehashThrough === null
          ? 'They change nothing else.'
          : `They then relink and rehash every block from ${height} through ${rehashThrough}, and stop there.`,
      ),
      spec: { kind: 'hash-chain', blocks, attack },
      reference: { kind: 'hash-chain', invalidHeights: invalid, rewriteHeights: rewrite },
      grade(a) {
        const located = sameSet(a.invalidHeights, invalid)
        const suffix = sameSet(a.rewriteHeights, rewrite)
        const errorCode =
          rehashThrough !== null && a.invalidHeights.length === 0
            ? 'HC_REHASH_RESTORES_TRUST'
            : !suffix && sameSet(a.rewriteHeights, [height])
              ? 'HC_LOCAL_EDIT_STAYS_LOCAL'
              : !located && later.length > 1 && (sameSet(a.invalidHeights, rewrite) || sameSet(a.invalidHeights, later))
                ? 'HC_EVERY_LATER_BLOCK_FAILS'
                : null
        return { findings: { 'locate-failures': met(located), 'rewrite-suffix': met(suffix) }, errorCode }
      },
    }
  },
}

const PREFIX = 3

/** Searches for another message whose digest starts the same way. Takes about 4000 hashes. */
function prefixTwin(target: string, message: (n: number) => string): string {
  for (let n = 0; ; n++) if (sha256(message(n)).startsWith(target.slice(0, PREFIX))) return message(n)
}

export const commitmentAudit: ScenarioFamily<PredictionAnswer> = {
  accepts: (a): a is PredictionAnswer => a.kind === 'prediction',
  build(seed) {
    const r = seededRandom(seed)
    const [who, team] = r.shuffle(NAMES)
    const goals = r.int(1, 9)
    const salt = r.hex().slice(0, 8)
    const real = `${salt}: ${who} predicts ${team} wins by ${goals}`
    const commitment = sha256(real)
    const twin = prefixTwin(commitment, (n) => `${salt}${n}: ${who} predicts ${team} wins by ${goals + 1}`)
    const reveals = r.shuffle([real, twin, `${salt}: ${who} predicts ${team} wins by ${goals + 1}`])
    const letters = ['A', 'B', 'C']
    const right = `open-${letters[reveals.indexOf(real)]}`
    const trap = `open-${letters[reveals.indexOf(twin)]}`
    const conclusions = r.shuffle([
      { id: 'means-fixed', label: 'The message was fixed before the commitment was published.' },
      { id: 'means-true', label: 'The prediction in the message is true.' },
      { id: 'means-author', label: `${who} is proven to be the author of the message.` },
    ])
    const stimulus = [
      { label: 'Published commitment', value: commitment },
      ...reveals.flatMap((text, i) => [
        { label: `Reveal ${letters[i]}`, value: text },
        { label: `SHA-256 of reveal ${letters[i]}`, value: sha256(text) },
      ]),
    ]
    const reference = { kind: 'prediction' as const, choiceIds: [right, 'means-fixed'] }
    return {
      title: 'Which reveal opens the commitment?',
      alt: lines(
        stimulus.map((s) => `${s.label}: ${s.value}`),
        'Choose every reveal that opens the commitment, and the one conclusion that a correct opening supports.',
        conclusions.map((c) => `- ${c.label}`),
      ),
      spec: {
        kind: 'prediction',
        stimulus,
        choices: [...letters.map((l) => ({ id: `open-${l}`, label: `Reveal ${l} opens it` })), ...conclusions],
        multiple: true,
      },
      reference,
      grade(a) {
        const opened = a.choiceIds.filter((c) => c.startsWith('open-'))
        const concluded = a.choiceIds.filter((c) => c.startsWith('means-'))
        return {
          findings: {
            'full-digest': met(sameSet(opened, [right])),
            'commitment-scope': met(sameSet(concluded, ['means-fixed'])),
          },
          errorCode: concluded.includes('means-true')
            ? 'HC_HASH_PROVES_TRUTH'
            : opened.includes(trap)
              ? 'HC_PREFIX_IS_ENOUGH'
              : null,
        }
      },
    }
  },
}
