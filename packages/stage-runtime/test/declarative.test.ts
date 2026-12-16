import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  BOOTSTRAP_RUNTIME,
  BOOTSTRAP_SCRIPT_HASH,
  DECLARATIVE_LIMITS,
  ManifestCache,
  StagePreflightError,
  canonicalJson,
  clampStageHeight,
  compileStageBootstrap,
  hashStageManifest,
  isValidHello,
  sha256Hex,
  validateFrameAction,
  verifyDeclarativeSpec,
  type PreflightCode,
} from '../src/index.ts'
import { clone, partitionScene } from './fixtures.ts'

const NONCE = 'AAECAwQFBgcICQoLDA0ODw=='
const CHALLENGE = '00112233445566778899aabbccddeeff'

function codes(input: unknown): PreflightCode[] {
  const r = verifyDeclarativeSpec(input)
  return r.ok ? [] : r.errors.map((e) => e.code)
}

function withRootChildren(children: unknown[]): unknown {
  const s = clone(partitionScene()) as unknown as { root: { children: unknown[] } }
  s.root.children = children
  return s
}

describe('verifyDeclarativeSpec — accepts', () => {
  it('passes a well-formed scene and reports size, nodes and depth', () => {
    const r = verifyDeclarativeSpec(partitionScene())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.nodeCount).toBe(17)
    expect(r.depth).toBe(4)
    expect(r.bytes).toBeLessThan(DECLARATIVE_LIMITS.maxBytes)
    expect(r.manifestHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('accepts the JSON string form identically', () => {
    const a = verifyDeclarativeSpec(partitionScene())
    const b = verifyDeclarativeSpec(JSON.stringify(partitionScene()))
    expect(a.ok && b.ok && a.canonical === b.canonical).toBe(true)
  })

  it('does not flag ordinary prose that merely contains a colon', () => {
    expect(codes(withRootChildren([{ type: 'span', text: 'Input data: five voters; note: majority is 3.' }]))).toEqual([])
  })
})

describe('verifyDeclarativeSpec — rejects', () => {
  it('rejects a <script> node', () => {
    expect(codes(withRootChildren([{ type: 'script', text: 'alert(1)' }]))).toContain('forbidden_element')
  })

  it('rejects script markup smuggled through text', () => {
    expect(codes(withRootChildren([{ type: 'span', text: '<script>alert(1)</script>' }]))).toContain('forbidden_markup')
  })

  it('rejects foreignObject', () => {
    const s = withRootChildren([{ type: 'svg', viewBox: [0, 0, 10, 10], children: [{ type: 'foreignObject', children: [] }] }])
    expect(codes(s)).toContain('forbidden_element')
  })

  it('rejects iframe', () => {
    expect(codes(withRootChildren([{ type: 'iframe' }]))).toContain('forbidden_element')
  })

  it('rejects javascript: URLs in any string, including obfuscated spacing', () => {
    expect(codes(withRootChildren([{ type: 'span', text: 'javascript:alert(1)' }]))).toContain('forbidden_url')
    expect(codes(withRootChildren([{ type: 'span', text: 'JaVa script :void(0)' }]))).toContain('forbidden_url')
  })

  it('rejects http and data URLs and href attributes', () => {
    expect(codes(withRootChildren([{ type: 'span', text: 'see https://evil.example/x' }]))).toContain('forbidden_url')
    expect(codes(withRootChildren([{ type: 'span', text: 'data:image/svg+xml;base64,AAAA' }]))).toContain('forbidden_url')
    expect(codes(withRootChildren([{ type: 'span', text: 'x', href: '#a' }]))).toContain('forbidden_attribute')
  })

  it('rejects on* event handler attributes', () => {
    expect(codes(withRootChildren([{ type: 'button', text: 'x', actions: [{ reset: true }], onclick: 'steal()' }]))).toContain('event_handler')
    expect(codes(withRootChildren([{ type: 'rect', x: 0, y: 0, width: 1, height: 1, onLoad: 'x' }]))).toContain('event_handler')
  })

  it('rejects arbitrary CSS strings and style attributes', () => {
    expect(codes(withRootChildren([{ type: 'span', text: 'x', style: 'color:red' }]))).toContain('forbidden_attribute')
    expect(codes(withRootChildren([{ type: 'span', text: 'background: url(x)' }]))).toContain('forbidden_css')
    expect(codes(withRootChildren([{ type: 'span', text: 'a { color: red }' }]))).toContain('forbidden_css')
    // A colour must be a tone or #rrggbb, never a CSS expression.
    expect(codes(withRootChildren([{ type: 'svg', viewBox: [0, 0, 1, 1], children: [{ type: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'red' }] }]))).toContain('schema')
  })

  it('rejects more than 500 nodes', () => {
    const many = Array.from({ length: 200 }, () => ({ type: 'span', text: '' }))
    const s = withRootChildren([
      { type: 'div', children: many },
      { type: 'div', children: many },
      { type: 'div', children: many },
    ])
    expect(codes(s)).toContain('too_many_nodes')
  })

  it('rejects depth beyond 32', () => {
    let node: unknown = { type: 'span', text: 'deep' }
    for (let i = 0; i < 33; i++) node = { type: 'div', children: [node] }
    const s = clone(partitionScene()) as unknown as { root: unknown }
    s.root = node
    expect(codes(s)).toContain('too_deep')
    // Exactly 32 is allowed.
    let ok: unknown = { type: 'span', text: 'deep' }
    for (let i = 0; i < 31; i++) ok = { type: 'div', children: [ok] }
    s.root = ok
    expect(codes(s)).toEqual([])
  })

  it('rejects canonical JSON above 64 KiB', () => {
    const fat = Array.from({ length: 180 }, (_, i) => ({ type: 'span', text: `${i}`.padEnd(400, 'x') }))
    expect(codes(withRootChildren(fat))).toContain('too_large')
  })

  it("rejects any action with op 'pass'", () => {
    const viaEmit = withRootChildren([{ type: 'button', text: 'Win', actions: [{ emit: { op: 'pass', data: {} } }] }])
    expect(codes(viaEmit)).toContain('pass_forbidden')
    const viaRange = withRootChildren([{ type: 'range', text: 'x', bind: 'split', min: 0, max: 4, step: 1, emit: 'pass' }])
    expect(codes(viaRange)).toContain('pass_forbidden')
    expect(codes(withRootChildren([{ type: 'button', text: 'Win', actions: [{ emit: { op: ' PASS ', data: {} } }] }]))).toContain('pass_forbidden')
  })

  it('rejects non-finite numbers', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const s = withRootChildren([{ type: 'svg', viewBox: [0, 0, 10, 10], children: [{ type: 'circle', cx: bad, cy: 1, r: 1 }] }])
      expect(codes(s)).toContain('non_finite')
    }
    const st = clone(partitionScene()) as unknown as { state: Record<string, unknown> }
    st.state.split = Number.NaN
    expect(codes(st)).toContain('non_finite')
  })

  it('rejects out-of-range coordinates and bad path data', () => {
    expect(codes(withRootChildren([{ type: 'svg', viewBox: [0, 0, 10, 10], children: [{ type: 'circle', cx: 1e9, cy: 1, r: 1 }] }]))).toContain('schema')
    expect(codes(withRootChildren([{ type: 'svg', viewBox: [0, 0, 10, 10], children: [{ type: 'path', d: 'M0 0 url(#x)' }] }])).length).toBeGreaterThan(0)
  })

  it('rejects bindings to undeclared state and unknown properties', () => {
    expect(codes(withRootChildren([{ type: 'span', text: { $state: 'ghost' } }]))).toContain('unknown_state')
    expect(codes(withRootChildren([{ type: 'span', text: 'x', mystery: 1 }]))).toContain('schema')
  })

  it('rejects invalid JSON strings', () => {
    expect(codes('{nope')).toEqual(['invalid_json'])
  })
})

describe('compileStageBootstrap', () => {
  const compile = () => compileStageBootstrap(partitionScene(), { nonce: NONCE, challenge: CHALLENGE, mount: 'm-test', parentOrigin: 'http://127.0.0.1:5173' })

  it('is deterministic for fixed nonce, challenge and mount', () => {
    const a = compile()
    const b = compile()
    expect(a.html).toBe(b.html)
    expect(sha256Hex(a.html)).toBe(sha256Hex(b.html))
    expect(a.manifestHash).toBe(b.manifestHash)
  })

  it('pins the exact inline script bytes by SHA-256', () => {
    const c = compile()
    const scripts = [...c.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toBe(BOOTSTRAP_RUNTIME)
    const expected = `sha256-${createHash('sha256').update(scripts[0]!, 'utf8').digest('base64')}`
    expect(c.scriptHash).toBe(expected)
    expect(BOOTSTRAP_SCRIPT_HASH).toBe(expected)
    // The runtime is fixed: a different scene yields the same script hash but a different manifest.
    const other = clone(partitionScene())
    other.title = 'Another scene'
    const d = compileStageBootstrap(other, { nonce: NONCE, challenge: CHALLENGE, mount: 'm-test' })
    expect(d.scriptHash).toBe(c.scriptHash)
    expect(d.manifestHash).not.toBe(c.manifestHash)
  })

  it('emits the exact strict CSP in meta and header form', () => {
    const c = compileStageBootstrap(partitionScene(), { nonce: NONCE, challenge: CHALLENGE, mount: 'm-test', appOrigin: 'http://127.0.0.1:5173' })
    const policy =
      `default-src 'none'; script-src '${c.scriptHash}'; style-src 'nonce-${NONCE}'; connect-src 'none'; img-src 'none'; ` +
      "media-src 'none'; font-src 'none'; object-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
    expect(c.csp).toBe(policy)
    expect(c.cspHeader).toBe(`${policy}; frame-ancestors http://127.0.0.1:5173`)
    expect(c.html).toContain(`<meta http-equiv="Content-Security-Policy" content="${policy.replace(/'/g, "'")}">`)
    expect(c.html).toContain(`<style nonce="${NONCE}">`)
    expect(c.headers['Referrer-Policy']).toBe('no-referrer')
    expect(c.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(c.csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/)
  })

  it('embeds the 128-bit challenge and mount in an inert data block, escaped against breakout', () => {
    const s = clone(partitionScene())
    s.alt = 'Contains </ and > and & characters'
    const c = compileStageBootstrap(s, { nonce: NONCE, challenge: CHALLENGE, mount: 'm-test' })
    const block = /<script type="application\/json" id="agora-boot">([\s\S]*?)<\/script>/.exec(c.html)
    expect(block).not.toBeNull()
    expect(block![1]).not.toMatch(/[<>&]/)
    const boot = JSON.parse(block![1]!) as { challenge: string; mount: string; v: number; spec: { alt: string } }
    expect(boot).toMatchObject({ v: 1, challenge: CHALLENGE, mount: 'm-test' })
    expect(boot.spec.alt).toBe(s.alt)
  })

  it('generates a fresh 128-bit challenge and nonce per mount when omitted', () => {
    const a = compileStageBootstrap(partitionScene())
    const b = compileStageBootstrap(partitionScene())
    expect(a.challenge).toMatch(/^[0-9a-f]{32}$/)
    expect(a.challenge).not.toBe(b.challenge)
    expect(a.styleNonce).not.toBe(b.styleNonce)
    expect(a.scriptHash).toBe(b.scriptHash)
  })

  it('implements the MessageChannel handshake, theme sync, clamped resize and bounded emit', () => {
    expect(BOOTSTRAP_RUNTIME).toContain('new MessageChannel()')
    expect(BOOTSTRAP_RUNTIME).toContain("type: 'agora:hello'")
    expect(BOOTSTRAP_RUNTIME).toContain('[channel.port2]')
    expect(BOOTSTRAP_RUNTIME).toContain('ResizeObserver')
    expect(BOOTSTRAP_RUNTIME).toMatch(/MIN_H = 120, MAX_H = 720, JITTER = 2/)
    expect(BOOTSTRAP_RUNTIME).toContain("op === 'pass'")
    expect(BOOTSTRAP_RUNTIME).not.toMatch(/innerHTML|eval\(|new Function|document\.write|fetch\(|XMLHttpRequest|import\(/)
    // Parses as a classic script.
    expect(() => new Function(BOOTSTRAP_RUNTIME)).not.toThrow()
  })

  it('throws a typed preflight error for an unsafe spec', () => {
    const bad = withRootChildren([{ type: 'script' }])
    expect(() => compileStageBootstrap(bad)).toThrow(StagePreflightError)
  })

  it('validates challenge, nonce and origins', () => {
    expect(() => compileStageBootstrap(partitionScene(), { challenge: 'short' })).toThrow()
    expect(() => compileStageBootstrap(partitionScene(), { nonce: 'x' })).toThrow()
    expect(() => compileStageBootstrap(partitionScene(), { parentOrigin: 'javascript:alert(1)' })).toThrow()
  })
})

describe('manifest hashing and bridge helpers', () => {
  it('is content-addressed and key-order independent', () => {
    const a = partitionScene()
    const reordered = JSON.parse(canonicalJson(a)) as unknown
    expect(hashStageManifest({ spec: a })).toBe(hashStageManifest({ spec: reordered }))
    expect(hashStageManifest({ spec: a, assets: ['b', 'a'] })).toBe(hashStageManifest({ spec: a, assets: ['a', 'b'] }))
    expect(hashStageManifest({ spec: a, rendererVersion: 'x' })).not.toBe(hashStageManifest({ spec: a }))
    expect(hashStageManifest({ spec: a, testMatrix: ['360-light'] })).not.toBe(hashStageManifest({ spec: a }))
  })

  it('bounds the manifest cache', () => {
    const cache = new ManifestCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.get('a')
    cache.set('c', 3)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe(1)
    expect(cache.size).toBe(2)
  })

  it('validates hello against mount and challenge', () => {
    const expected = { mount: 'm1', challenge: CHALLENGE }
    expect(isValidHello({ type: 'agora:hello', v: 1, mount: 'm1', challenge: CHALLENGE }, expected)).toBe(true)
    expect(isValidHello({ type: 'agora:hello', v: 1, mount: 'm2', challenge: CHALLENGE }, expected)).toBe(false)
    expect(isValidHello({ type: 'agora:hello', v: 1, mount: 'm1', challenge: 'ff'.repeat(16) }, expected)).toBe(false)
    expect(isValidHello({ type: 'agora:hello', v: 2, mount: 'm1', challenge: CHALLENGE }, expected)).toBe(false)
  })

  it('validates frame actions: grammar, pass, flat values, 4 KiB', () => {
    expect(validateFrameAction({ op: 'partition', data: { left: 2 } })).toEqual({ op: 'partition', data: { left: 2 } })
    expect(validateFrameAction({ op: 'pass', data: {} })).toBeNull()
    expect(validateFrameAction({ op: 'Partition!', data: {} })).toBeNull()
    expect(validateFrameAction({ op: 'x', data: { nested: { a: 1 } } })).toBeNull()
    expect(validateFrameAction({ op: 'x', data: { n: Number.NaN } })).toBeNull()
    const big = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, 'y'.repeat(200)]))
    expect(validateFrameAction({ op: 'x', data: big })).not.toBeNull()
  })

  it('clamps heights to 120–720 and 75% of the viewport', () => {
    expect(clampStageHeight(10)).toBe(120)
    expect(clampStageHeight(5000)).toBe(720)
    expect(clampStageHeight(600, 600)).toBe(450)
    expect(clampStageHeight(Number.NaN)).toBe(120)
  })
})
