import type { HashChainAction, HashChainBlock } from '@agora/contracts'
import { sha256 } from './crypto.ts'

export const ZERO_HASH = '0'.repeat(64)

/** JSON keeps field boundaries, so no two different blocks share a preimage. */
export const hashBlock = (b: Omit<HashChainBlock, 'hash'>): string =>
  sha256(JSON.stringify([b.height, b.prevHash, b.data]))

export function buildHashChain(entries: readonly string[], firstHeight = 0): HashChainBlock[] {
  const blocks: HashChainBlock[] = []
  for (const [i, data] of entries.entries()) {
    const block = { height: firstHeight + i, data, prevHash: blocks.at(-1)?.hash ?? ZERO_HASH }
    blocks.push({ ...block, hash: hashBlock(block) })
  }
  return blocks
}

/** Heights that fail a local check: a stored hash that no longer matches, or a link to a different predecessor. */
export function invalidHeights(blocks: readonly HashChainBlock[]): number[] {
  return blocks
    .filter((b, i) => hashBlock(b) !== b.hash || b.prevHash !== (i === 0 ? ZERO_HASH : blocks[i - 1]!.hash))
    .map((b) => b.height)
}

/** Edits one block. With `rehashThrough`, also relinks and rehashes every block from there to that height. */
export function tamper(
  blocks: readonly HashChainBlock[],
  edit: { height: number; newData: string; rehashThrough: number | null },
): HashChainBlock[] {
  const out = blocks.map((b) => (b.height === edit.height ? { ...b, data: edit.newData } : { ...b }))
  if (edit.rehashThrough === null) return out
  for (const [i, b] of out.entries()) {
    if (b.height < edit.height || b.height > edit.rehashThrough) continue
    if (i > 0) b.prevHash = out[i - 1]!.hash
    b.hash = hashBlock(b)
  }
  return out
}

/** Replays what a learner did in the simulator. An action on a block that does not exist has no effect. */
export function replayHashChain(
  initial: readonly HashChainBlock[],
  actions: readonly HashChainAction[],
): HashChainBlock[] {
  let blocks = initial.map((b) => ({ ...b }))
  for (const a of actions) {
    if (a.op === 'reset') {
      blocks = initial.map((b) => ({ ...b }))
      continue
    }
    const i = blocks.findIndex((b) => b.height === a.data.height)
    const block = blocks[i]
    if (!block) continue
    if (a.op === 'edit-data') block.data = a.data.data
    else if (a.op === 'rehash') block.hash = hashBlock(block)
    else block.prevHash = blocks[i - 1]?.hash ?? ZERO_HASH
  }
  return blocks
}
