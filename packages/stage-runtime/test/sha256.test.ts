import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sha256Base64, sha256Hex, toBase64 } from '../src/index.ts'

describe('sha256', () => {
  it('matches FIPS 180-4 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
  })

  it('agrees with node:crypto across block boundaries and non-ASCII input', () => {
    for (const len of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const s = 'é'.repeat(len % 7) + 'x'.repeat(len)
      expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'))
      expect(sha256Base64(s)).toBe(createHash('sha256').update(s, 'utf8').digest('base64'))
    }
  })

  it('base64-encodes with padding', () => {
    expect(toBase64(new Uint8Array([1]))).toBe(Buffer.from([1]).toString('base64'))
    expect(toBase64(new Uint8Array([1, 2]))).toBe(Buffer.from([1, 2]).toString('base64'))
    expect(toBase64(new Uint8Array([1, 2, 3]))).toBe(Buffer.from([1, 2, 3]).toString('base64'))
  })
})
