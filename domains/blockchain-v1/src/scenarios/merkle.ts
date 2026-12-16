import type { MerkleProofAnswer } from '@agora/contracts'
import { seededRandom } from '../crypto.ts'
import { foldProof, merkleLevels, merkleProof, verifyMerkleProof } from '../merkle.ts'
import { lines, met, sameList, sameSet, short, type ScenarioFamily } from './scenario.ts'

type Assemble = Extract<MerkleProofAnswer, { mode: 'assemble' }>
type Localize = Extract<MerkleProofAnswer, { mode: 'localize' }>

export const pathAssembly: ScenarioFamily<Assemble> = {
  accepts: (a): a is Assemble => a.kind === 'merkle-proof' && a.mode === 'assemble',
  build(seed) {
    const r = seededRandom(seed)
    const leaves = Array.from({ length: r.int(5, 8) }, (_, i) => `receipt ${i}: ${r.hex().slice(0, 12)}`)
    const levels = merkleLevels(leaves)
    const root = levels.at(-1)![0]!
    const index = r.int(1, leaves.length - 2)
    const leaf = leaves[index]!
    const path = merkleProof(leaves, index)
    const others = levels[0]!.filter((_, i) => i !== index)
    const pool = [...new Set([...path.map((s) => s.hash), ...others])].sort()
    return {
      title: `Prove that leaf ${index} is in the tree`,
      alt: lines(
        `A Merkle tree has ${leaves.length} leaves. A node without a partner moves up unchanged.`,
        `Leaf ${index} is "${leaf}". The trusted root is ${short(root)}.`,
        'Pick the sibling hashes that rebuild the root from this leaf, in order, and say on which side each one goes.',
        'Available hashes:',
        levels.slice(0, -1).flatMap((level, depth) =>
          level.flatMap((hash, i) => (pool.includes(hash) ? [`- level ${depth}, node ${i}: ${short(hash)}`] : [])),
        ),
      ),
      spec: {
        kind: 'merkle-proof',
        mode: 'assemble',
        leafCount: leaves.length,
        leafIndex: index,
        leafData: leaf,
        root,
        pool,
      },
      reference: { kind: 'merkle-proof', mode: 'assemble', path },
      grade(a) {
        const verified = verifyMerkleProof(leaf, a.path, root)
        const siblings = sameList(a.path.map((s) => s.hash), path.map((s) => s.hash))
        // Same hashes in the same order, yet the wrong root: only the sides can be wrong.
        const sidesIgnored = siblings && foldProof(leaf, a.path) !== root
        return {
          findings: {
            'sibling-selection': met(verified || siblings),
            'concatenation-side': met(verified),
          },
          errorCode: verified
            ? null
            : sidesIgnored
              ? 'MP_ORDER_IRRELEVANT'
              : sameSet(a.path.map((s) => s.hash), others)
                ? 'MP_NEEDS_EVERY_LEAF'
                : null,
        }
      },
    }
  },
}

export const tamperLocalization: ScenarioFamily<Localize> = {
  accepts: (a): a is Localize => a.kind === 'merkle-proof' && a.mode === 'localize',
  build(seed) {
    const r = seededRandom(seed)
    const leaves = Array.from({ length: r.pick([8, 16]) }, (_, i) => `chunk ${i}: ${r.hex().slice(0, 12)}`)
    const index = r.int(0, leaves.length - 1)
    const trusted = merkleLevels(leaves)
    const replica = merkleLevels(leaves.map((l, i) => (i === index ? `${l} (altered)` : l)))
    const top = trusted.length - 1
    const key = (n: { level: number; index: number }) => `${n.level}:${n.index}`
    const differs = (n: { level: number; index: number }) => trusted[n.level]![n.index] !== replica[n.level]![n.index]

    const compared = [{ level: top, index: 0 }]
    for (let level = top - 1; level >= 0; level--) compared.push({ level, index: index >> level })
    return {
      title: 'Find the altered chunk',
      alt: lines(
        `Two machines hold a file of ${leaves.length} chunks and a Merkle tree over it. Exactly one chunk differs.`,
        'Find it by comparing as few nodes as you can. List the nodes you compared, in order.',
        ['Trusted', 'Replica'].flatMap((name, t) => [
          `${name} tree, root first:`,
          ...(t === 0 ? trusted : replica).map((level) => level.map((h) => h.slice(0, 6)).join(' ')).reverse(),
        ]),
      ),
      spec: { kind: 'merkle-proof', mode: 'localize', trusted, replica },
      reference: { kind: 'merkle-proof', mode: 'localize', leafIndex: index, compared },
      grade(a) {
        const seen = new Set(a.compared.map(key))
        // A node is worth comparing only after its parent was compared and found different.
        const descends = a.compared.every((n, i) => {
          if (trusted[n.level]?.[n.index] === undefined) return false
          if (n.level === top) return true
          const parent = { level: n.level + 1, index: n.index >> 1 }
          return differs(parent) && a.compared.slice(0, i).some((m) => key(m) === key(parent))
        })
        // At each level, one of the two children settles which half holds the difference.
        const settled = Array.from({ length: top }, (_, level) => index >> level).every(
          (i, level) => seen.has(key({ level, index: i })) || seen.has(key({ level, index: i ^ 1 })),
        )
        const everyLeaf = leaves.every((_, i) => seen.has(key({ level: 0, index: i })))
        return {
          findings: {
            'locates-leaf': met(a.leafIndex === index),
            'prunes-equal-subtrees': met(descends && settled && seen.has(key({ level: top, index: 0 }))),
          },
          errorCode: everyLeaf ? 'MP_NEEDS_EVERY_LEAF' : null,
        }
      },
    }
  },
}
