import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** How many of the 256 output bits differ. About half do after any change to the input. */
export function changedBits(a: string, b: string): number {
  const [x, y] = [Buffer.from(a, 'hex'), Buffer.from(b, 'hex')]
  if (x.length !== y.length) throw new Error('digests must have the same length')
  return x.reduce((n, byte, i) => n + (byte ^ y[i]!).toString(2).replaceAll('0', '').length, 0)
}

export function leadingZeroBits(hash: string): number {
  const bits = [...Buffer.from(hash, 'hex')].map((b) => b.toString(2).padStart(8, '0')).join('')
  const one = bits.indexOf('1')
  return one < 0 ? bits.length : one
}

export interface Random {
  /** Inclusive on both ends. */
  int(min: number, max: number): number
  pick<T>(items: readonly T[]): T
  shuffle<T>(items: readonly T[]): T[]
  hex(): string
}

/**
 * A repeatable stream of choices, so the server can rebuild a scenario from its seed alone. The seed must be
 * unpredictable and stay on the server: whoever has it can rebuild the answer too.
 */
export function seededRandom(seed: string): Random {
  let counter = 0
  const hex = () => sha256(`${seed}\n${counter++}`)
  const int = (min: number, max: number) => min + (parseInt(hex().slice(0, 12), 16) % (max - min + 1))
  return {
    int,
    hex,
    pick: (items) => items[int(0, items.length - 1)]!,
    shuffle: (items) => {
      const out = [...items]
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i)
        ;[out[i], out[j]] = [out[j]!, out[i]!]
      }
      return out
    },
  }
}

export interface KeyPair {
  publicKey: string
  sign(message: string): string
}

const PKCS8_ED25519 = '302e020100300506032b657004220420'
const SPKI_ED25519 = '302a300506032b6570032100'

/** An Ed25519 key derived from 32 bytes of hex. For simulated wallets only. */
export function keyPair(secret: string): KeyPair {
  const key = createPrivateKey({ key: Buffer.from(PKCS8_ED25519 + secret, 'hex'), format: 'der', type: 'pkcs8' })
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' })
  return {
    publicKey: spki.subarray(-32).toString('hex'),
    sign: (message) => sign(null, Buffer.from(message), key).toString('hex'),
  }
}

export function verifySignature(publicKey: string, message: string, signature: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(publicKey) || !/^[0-9a-f]{128}$/.test(signature)) return false
  try {
    const key = createPublicKey({ key: Buffer.from(SPKI_ED25519 + publicKey, 'hex'), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(message), key, Buffer.from(signature, 'hex'))
  } catch {
    return false
  }
}
