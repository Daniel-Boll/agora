import type { MerkleStep } from '@agora/contracts'
import { sha256 } from './crypto.ts'

/** Leaves and inner nodes hash under different prefixes, so an inner node can never pass as a leaf. */
export const leafHash = (data: string): string => sha256(Buffer.concat([Buffer.from([0]), Buffer.from(data)]))

export const nodeHash = (left: string, right: string): string =>
  sha256(Buffer.concat([Buffer.from([1]), Buffer.from(left, 'hex'), Buffer.from(right, 'hex')]))

/** Levels from leaf hashes up to the root. A node without a partner moves up unchanged. */
export function merkleLevels(leaves: readonly string[]): string[][] {
  if (leaves.length === 0) throw new Error('a Merkle tree needs at least one leaf')
  const levels = [leaves.map(leafHash)]
  while (levels.at(-1)!.length > 1) {
    const below = levels.at(-1)!
    const level: string[] = []
    for (let i = 0; i < below.length; i += 2) {
      const right = below[i + 1]
      level.push(right === undefined ? below[i]! : nodeHash(below[i]!, right))
    }
    levels.push(level)
  }
  return levels
}

export const merkleRoot = (leaves: readonly string[]): string => merkleLevels(leaves).at(-1)![0]!

/** Sibling hashes from the leaf up. A level where the node has no partner adds no step. */
export function merkleProof(leaves: readonly string[], index: number): MerkleStep[] {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new Error(`no leaf ${index}`)
  const steps: MerkleStep[] = []
  let at = index
  for (const level of merkleLevels(leaves).slice(0, -1)) {
    const sibling = level[at ^ 1]
    if (sibling !== undefined) steps.push({ hash: sibling, side: at % 2 === 0 ? 'right' : 'left' })
    at >>= 1
  }
  return steps
}

export const foldProof = (leaf: string, path: readonly MerkleStep[]): string =>
  path.reduce((at, s) => (s.side === 'left' ? nodeHash(s.hash, at) : nodeHash(at, s.hash)), leafHash(leaf))

export const verifyMerkleProof = (leaf: string, path: readonly MerkleStep[], root: string): boolean =>
  foldProof(leaf, path) === root
