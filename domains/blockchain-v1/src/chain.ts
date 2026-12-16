import type { BlockHeader, BlockVerdict, Transaction, TreeBlock, Utxo } from '@agora/contracts'
import { leadingZeroBits, sha256 } from './crypto.ts'
import { processTransactions } from './ledger.ts'
import { merkleRoot } from './merkle.ts'

export const headerHash = (h: BlockHeader): string =>
  sha256(`v1|${h.height}|${h.prevHash}|${h.merkleRoot}|${h.timestamp}|${h.bits}|${h.nonce}`)

export const meetsTarget = (h: BlockHeader): boolean => leadingZeroBits(headerHash(h)) >= h.bits

/** Expected hashes needed to find the block. This is what fork choice adds up, not the number of blocks. */
export const blockWork = (h: Pick<BlockHeader, 'bits'>): bigint => 1n << BigInt(h.bits)

/** Tries nonces in order. Simulated blocks use few bits, so this takes thousands of hashes at most. */
export function mine(header: Omit<BlockHeader, 'nonce'>): BlockHeader {
  for (let nonce = 0; ; nonce++) {
    const h = { ...header, nonce }
    if (meetsTarget(h)) return h
  }
}

export const toTreeBlock = (label: string, header: BlockHeader): TreeBlock => ({ id: headerHash(header), label, header })

/** From the block back to the oldest ancestor present. */
export function ancestry(blocks: readonly TreeBlock[], id: string): TreeBlock[] {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const path: TreeBlock[] = []
  for (let b = byId.get(id); b && !path.includes(b); b = byId.get(b.header.prevHash)) path.push(b)
  return path
}

export const cumulativeWork = (blocks: readonly TreeBlock[], id: string): bigint =>
  ancestry(blocks, id).reduce((sum, b) => sum + blockWork(b.header), 0n)

export const tips = (blocks: readonly TreeBlock[]): TreeBlock[] => {
  const parents = new Set(blocks.map((b) => b.header.prevHash))
  return blocks.filter((b) => !parents.has(b.id))
}

/** The tip with strictly more accumulated work wins. On a tie the node keeps what it already follows. */
export function chooseTip(blocks: readonly TreeBlock[], currentTip: string): string {
  let best = currentTip
  for (const t of tips(blocks))
    if (cumulativeWork(blocks, t.id) > cumulativeWork(blocks, best)) best = t.id
  return best
}

/** Blocks to undo, newest first, then blocks to apply, oldest first. */
export function reorg(
  blocks: readonly TreeBlock[],
  from: string,
  to: string,
): { disconnected: string[]; connected: string[] } {
  const oldPath = ancestry(blocks, from).map((b) => b.id)
  const newPath = ancestry(blocks, to).map((b) => b.id)
  return {
    disconnected: oldPath.filter((id) => !newPath.includes(id)),
    connected: newPath.filter((id) => !oldPath.includes(id)).reverse(),
  }
}

/** A block commits to the ordered transaction ids. The body is checked separately against the ledger. */
export const transactionsRoot = (transactions: readonly Pick<Transaction, 'txid'>[]): string =>
  merkleRoot(transactions.map((t) => t.txid))

/**
 * Validates one block on a given parent. `requiredBits` comes from the network rules, so a miner cannot pass by
 * writing an easier target in the header.
 */
export function validateBlock(
  block: { header: BlockHeader; transactions: readonly Transaction[] },
  context: { parent: TreeBlock; utxos: readonly Utxo[]; requiredBits: number },
): BlockVerdict {
  const { header, transactions } = block
  if (header.prevHash !== context.parent.id || header.height !== context.parent.header.height + 1) return 'bad-prev-link'
  if (header.bits !== context.requiredBits || !meetsTarget(header)) return 'insufficient-work'
  if (transactions.length === 0 || transactionsRoot(transactions) !== header.merkleRoot) return 'bad-merkle-root'
  return processTransactions(context.utxos, transactions).every((r) => r.verdict === 'accept')
    ? 'valid'
    : 'invalid-transaction'
}
