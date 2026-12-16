/**
 * A synchronous SHA-256 and the blockchain-v1 hashing rules, mirrored byte for byte from
 * domains/blockchain-v1 so the sandbox shows the same digests the daemon will compute.
 * These run only for local exploration. Grading always happens on the daemon.
 */
import type { BlockHeader, HashChainBlock, MerkleStep, TreeBlock } from '@agora/contracts'

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
])

const encoder = new TextEncoder()
const W = new Uint32Array(64)

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6)
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(padded.length - 4, bitLen >>> 0)
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15]!,
        b = W[i - 2]!
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) | 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i]! + W[i]!) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) | 0
      h = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    h0 = (h0 + a) | 0
    h1 = (h1 + b) | 0
    h2 = (h2 + c) | 0
    h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0
    h5 = (h5 + f) | 0
    h6 = (h6 + g) | 0
    h7 = (h7 + h) | 0
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  ;[h0, h1, h2, h3, h4, h5, h6, h7].forEach((v, i) => ov.setUint32(i * 4, v >>> 0))
  return out
}

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

export const fromHex = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export const sha256 = (data: string | Uint8Array): string =>
  toHex(sha256Bytes(typeof data === 'string' ? encoder.encode(data) : data))

export const ZERO_HASH = '0'.repeat(64)
export const short = (hash: string, n = 7): string => hash.slice(0, n)

/** 256 booleans, most significant bit first. */
export function bits(hex: string): boolean[] {
  const out: boolean[] = []
  for (const ch of hex) {
    const v = parseInt(ch, 16)
    for (let k = 3; k >= 0; k--) out.push(((v >> k) & 1) === 1)
  }
  return out
}

export function changedBits(a: string, b: string): number {
  const x = bits(a),
    y = bits(b)
  let n = 0
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++
  return n
}

export function leadingZeroBits(hash: string): number {
  const all = bits(hash)
  const one = all.indexOf(true)
  return one < 0 ? all.length : one
}

// --- Hash chain ----------------------------------------------------------

export const hashBlock = (b: Omit<HashChainBlock, 'hash'>): string =>
  sha256(JSON.stringify([b.height, b.prevHash, b.data]))

export function invalidHeights(blocks: readonly HashChainBlock[]): number[] {
  return blocks
    .filter((b, i) => hashBlock(b) !== b.hash || b.prevHash !== (i === 0 ? ZERO_HASH : blocks[i - 1]!.hash))
    .map((b) => b.height)
}

// --- Merkle --------------------------------------------------------------

export const leafHash = (data: string): string => {
  const body = encoder.encode(data)
  const buf = new Uint8Array(body.length + 1)
  buf[0] = 0
  buf.set(body, 1)
  return sha256(buf)
}

export const nodeHash = (left: string, right: string): string => {
  const buf = new Uint8Array(65)
  buf[0] = 1
  buf.set(fromHex(left), 1)
  buf.set(fromHex(right), 33)
  return sha256(buf)
}

export function merkleLevels(leaves: readonly string[]): string[][] {
  if (leaves.length === 0) return [[ZERO_HASH]]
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

export const foldProof = (leaf: string, path: readonly MerkleStep[]): string =>
  path.reduce((at, s) => (s.side === 'left' ? nodeHash(s.hash, at) : nodeHash(at, s.hash)), leafHash(leaf))

/** Depth of a balanced tree over `n` leaves: how many siblings a full proof needs at most. */
export const proofDepth = (n: number): number => Math.ceil(Math.log2(Math.max(2, n)))

// --- Headers and work ----------------------------------------------------

export const headerHash = (h: BlockHeader): string =>
  sha256(`v1|${h.height}|${h.prevHash}|${h.merkleRoot}|${h.timestamp}|${h.bits}|${h.nonce}`)

export const blockWork = (h: Pick<BlockHeader, 'bits'>): number => 2 ** h.bits

export function ancestry(blocks: readonly TreeBlock[], id: string): TreeBlock[] {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const path: TreeBlock[] = []
  for (let b = byId.get(id); b && !path.includes(b); b = byId.get(b.header.prevHash)) path.push(b)
  return path
}

export const cumulativeWork = (blocks: readonly TreeBlock[], id: string): number =>
  ancestry(blocks, id).reduce((sum, b) => sum + blockWork(b.header), 0)

export function tips(blocks: readonly TreeBlock[]): TreeBlock[] {
  const parents = new Set(blocks.map((b) => b.header.prevHash))
  return blocks.filter((b) => !parents.has(b.id))
}

/** Searches nonces in slices so the UI stays responsive. Resolves null when aborted. */
export async function mineAsync(
  header: Omit<BlockHeader, 'nonce'>,
  signal: AbortSignal,
  onProgress?: (tried: number) => void,
): Promise<BlockHeader | null> {
  let nonce = 0
  while (!signal.aborted) {
    const stop = nonce + 2500
    for (; nonce < stop; nonce++) {
      const h = { ...header, nonce }
      if (leadingZeroBits(headerHash(h)) >= h.bits) return h
    }
    onProgress?.(nonce)
    await new Promise((r) => setTimeout(r, 0))
  }
  return null
}
