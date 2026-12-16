/**
 * Tier 2 Stage: a bounded, declarative scene (SVG primitives, a small layout vocabulary and two controls) with
 * typed reactive state and semantic actions. The model supplies data only. An audited, fixed bootstrap renders
 * it inside `<iframe sandbox="allow-scripts">` under a hash-pinned CSP; nothing in a spec can name a URL, a
 * script, a style string or an event handler.
 *
 * See docs/astra-architecture-critique.md §5.2–5.4.
 */
import { z } from 'zod'
import { BOOTSTRAP_RUNTIME, BOOTSTRAP_STYLES, RUNTIME_VERSION } from './bootstrap-runtime.ts'
import { randomBytes, sha256Base64, sha256Hex, toBase64, toHex } from './sha256.ts'

// ---------------------------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------------------------

export const DECLARATIVE_LIMITS = {
  /** Canonical JSON, UTF-8 bytes. */
  maxBytes: 64 * 1024,
  maxNodes: 500,
  /** Root node is depth 1. */
  maxDepth: 32,
  maxStateKeys: 64,
  maxChildren: 200,
  maxActionsPerControl: 8,
  maxEmitDataKeys: 16,
  maxTextLength: 500,
  maxPathLength: 4096,
  /** Absolute bound on any coordinate or numeric value. */
  maxCoordinate: 100_000,
  /** Envelope limits mirrored by the host bridge. */
  maxActionBytes: 4096,
  actionsPerSecond: 10,
  actionsPerAttempt: 200,
} as const

export const RESIZE_BOUNDS = { min: 120, max: 720, jitterPx: 2 } as const

// ---------------------------------------------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------------------------------------------

const StateKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/, 'state keys are identifiers of at most 32 characters')
export const ActionOp = z
  .string()
  .regex(/^[a-z][a-z0-9_.-]{0,47}$/, 'op must be a lowercase identifier')
  .refine((op) => op !== 'pass', { message: 'a Stage action cannot assert a pass' })

const Finite = z.number().finite().min(-DECLARATIVE_LIMITS.maxCoordinate).max(DECLARATIVE_LIMITS.maxCoordinate)
const Size = z.number().finite().min(0).max(DECLARATIVE_LIMITS.maxCoordinate)
const Unit = z.number().finite().min(0).max(1)
const Text = z.string().max(DECLARATIVE_LIMITS.maxTextLength)
const NodeId = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)

export const StateValue = z.union([Finite, z.string().max(200), z.boolean()])
export type StateValue = z.infer<typeof StateValue>

/** A number that may follow a state key through a bounded linear map: `value = state[key] * scale + offset`. */
const NumBinding = z.strictObject({
  $state: StateKey,
  scale: Finite.optional(),
  offset: Finite.optional(),
})
const Num = z.union([Finite, NumBinding])
const SizeNum = z.union([Size, NumBinding])
const TextValue = z.union([Text, z.strictObject({ $state: StateKey, prefix: Text.optional(), suffix: Text.optional() })])

/** Theme tokens resolved by the trusted stylesheet, or a literal hex colour. No CSS strings. */
export const TONES = ['ink', 'muted', 'accent', 'sage', 'line', 'border', 'surface', 'quiet', 'warm', 'leaf', 'none'] as const
const Paint = z.union([z.enum(TONES), z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are #rrggbb or a theme tone')])

const Condition = z.strictObject({
  $state: StateKey,
  eq: StateValue.optional(),
  ne: StateValue.optional(),
  gt: Finite.optional(),
  lt: Finite.optional(),
})

const EmitData = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/), z.union([StateValue, z.strictObject({ $state: StateKey })]))
  .refine((d) => Object.keys(d).length <= DECLARATIVE_LIMITS.maxEmitDataKeys, { message: 'too many emit fields' })

export const DeclarativeAction = z.union([
  z.strictObject({ set: z.strictObject({ key: StateKey, value: StateValue }) }),
  z.strictObject({ inc: z.strictObject({ key: StateKey, by: Finite, min: Finite.optional(), max: Finite.optional() }) }),
  z.strictObject({ toggle: StateKey }),
  z.strictObject({ reset: z.literal(true) }),
  z.strictObject({ emit: z.strictObject({ op: ActionOp, data: EmitData }) }),
])
export type DeclarativeAction = z.infer<typeof DeclarativeAction>
const Actions = z.array(DeclarativeAction).min(1).max(DECLARATIVE_LIMITS.maxActionsPerControl)

const Shape = {
  id: NodeId.optional(),
  show: Condition.optional(),
  fill: Paint.optional(),
  stroke: Paint.optional(),
  strokeWidth: SizeNum.optional(),
  opacity: z.union([Unit, NumBinding]).optional(),
  /** Text label for assistive technology. Becomes `<title>` inside SVG. */
  label: Text.optional(),
}

export interface Transform {
  translate?: [number | NumBindingT, number | NumBindingT]
  rotate?: number | NumBindingT
  scale?: number | NumBindingT
}
type NumBindingT = z.infer<typeof NumBinding>

const TransformSchema = z.strictObject({
  translate: z.tuple([Num, Num]).optional(),
  rotate: Num.optional(),
  scale: Num.optional(),
})

const Layout = {
  direction: z.enum(['row', 'column']).optional(),
  gap: z.number().int().min(0).max(48).optional(),
  padding: z.number().int().min(0).max(48).optional(),
  align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
  justify: z.enum(['start', 'center', 'end', 'between']).optional(),
  wrap: z.boolean().optional(),
}

type Common = {
  id?: string
  show?: z.infer<typeof Condition>
  fill?: z.infer<typeof Paint>
  stroke?: z.infer<typeof Paint>
  strokeWidth?: z.infer<typeof SizeNum>
  opacity?: number | NumBindingT
  label?: string
}
type N = z.infer<typeof Num>
type SN = z.infer<typeof SizeNum>
type LayoutT = {
  direction?: 'row' | 'column'
  gap?: number
  padding?: number
  align?: 'start' | 'center' | 'end' | 'stretch'
  justify?: 'start' | 'center' | 'end' | 'between'
  wrap?: boolean
}
type TextT = z.infer<typeof TextValue>
type Tone = (typeof TONES)[number]

export type DeclarativeNode =
  | ({ type: 'svg'; viewBox: [number, number, number, number]; height?: number; children: DeclarativeNode[] } & Pick<Common, 'id' | 'show' | 'label'>)
  | ({ type: 'g'; transform?: Transform; children: DeclarativeNode[] } & Common)
  | ({ type: 'rect'; x: N; y: N; width: SN; height: SN; rx?: SN } & Common)
  | ({ type: 'circle'; cx: N; cy: N; r: SN } & Common)
  | ({ type: 'ellipse'; cx: N; cy: N; rx: SN; ry: SN } & Common)
  | ({ type: 'line'; x1: N; y1: N; x2: N; y2: N } & Common)
  | ({ type: 'path'; d: string } & Common)
  | ({ type: 'text'; x: N; y: N; text: TextT; anchor?: 'start' | 'middle' | 'end'; size?: number; mono?: boolean } & Common)
  | ({ type: 'div'; children: DeclarativeNode[]; tone?: Tone; boxed?: boolean } & LayoutT & Pick<Common, 'id' | 'show' | 'label'>)
  | ({ type: 'span'; text: TextT; tone?: Tone; weight?: 'regular' | 'medium' | 'semibold'; mono?: boolean; size?: 'sm' | 'md' | 'lg' } & Pick<Common, 'id' | 'show'>)
  | ({ type: 'button'; text: Text0; actions: DeclarativeAction[]; variant?: 'primary' | 'ghost'; disabledWhen?: z.infer<typeof Condition> } & Pick<Common, 'id' | 'show'>)
  | ({
      type: 'range'
      text: Text0
      bind: string
      min: number
      max: number
      step: number
      /** Emitted once on commit (pointer up / key up) with `{ [bind]: value }`; dragging is coalesced. */
      emit?: string
    } & Pick<Common, 'id' | 'show'>)
type Text0 = string

const PathData = z
  .string()
  .min(1)
  .max(DECLARATIVE_LIMITS.maxPathLength)
  .regex(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+eE-]+$/, 'path data may only contain commands and numbers')
  .refine((d) => (d.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).every((n) => Math.abs(Number(n)) <= DECLARATIVE_LIMITS.maxCoordinate), {
    message: 'path coordinates must be finite and bounded',
  })

const Children = z.lazy(() => z.array(DeclarativeNodeSchema).max(DECLARATIVE_LIMITS.maxChildren))

export const DeclarativeNodeSchema: z.ZodType<DeclarativeNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('svg'),
      id: Shape.id,
      show: Shape.show,
      label: Shape.label,
      viewBox: z.tuple([Finite, Finite, Size.positive(), Size.positive()]),
      height: z.number().finite().min(40).max(DECLARATIVE_LIMITS.maxCoordinate).optional(),
      children: Children,
    }),
    z.strictObject({ type: z.literal('g'), ...Shape, transform: TransformSchema.optional(), children: Children }),
    z.strictObject({ type: z.literal('rect'), ...Shape, x: Num, y: Num, width: SizeNum, height: SizeNum, rx: SizeNum.optional() }),
    z.strictObject({ type: z.literal('circle'), ...Shape, cx: Num, cy: Num, r: SizeNum }),
    z.strictObject({ type: z.literal('ellipse'), ...Shape, cx: Num, cy: Num, rx: SizeNum, ry: SizeNum }),
    z.strictObject({ type: z.literal('line'), ...Shape, x1: Num, y1: Num, x2: Num, y2: Num }),
    z.strictObject({ type: z.literal('path'), ...Shape, d: PathData }),
    z.strictObject({
      type: z.literal('text'),
      ...Shape,
      x: Num,
      y: Num,
      text: TextValue,
      anchor: z.enum(['start', 'middle', 'end']).optional(),
      size: z.number().finite().min(4).max(200).optional(),
      mono: z.boolean().optional(),
    }),
    z.strictObject({
      type: z.literal('div'),
      id: Shape.id,
      show: Shape.show,
      label: Shape.label,
      ...Layout,
      tone: z.enum(TONES).optional(),
      boxed: z.boolean().optional(),
      children: Children,
    }),
    z.strictObject({
      type: z.literal('span'),
      id: Shape.id,
      show: Shape.show,
      text: TextValue,
      tone: z.enum(TONES).optional(),
      weight: z.enum(['regular', 'medium', 'semibold']).optional(),
      mono: z.boolean().optional(),
      size: z.enum(['sm', 'md', 'lg']).optional(),
    }),
    z.strictObject({
      type: z.literal('button'),
      id: Shape.id,
      show: Shape.show,
      text: Text.min(1).max(80),
      actions: Actions,
      variant: z.enum(['primary', 'ghost']).optional(),
      disabledWhen: Condition.optional(),
    }),
    z.strictObject({
      type: z.literal('range'),
      id: Shape.id,
      show: Shape.show,
      text: Text.min(1).max(80),
      bind: StateKey,
      min: Finite,
      max: Finite,
      step: z.number().finite().positive().max(DECLARATIVE_LIMITS.maxCoordinate),
      emit: ActionOp.optional(),
    }),
  ]),
) as z.ZodType<DeclarativeNode>

export const DeclarativeSceneSpec = z.strictObject({
  kind: z.literal('declarative'),
  version: z.literal(1),
  title: z.string().min(1).max(200),
  /** Text equivalent shown by the host's Text view. */
  alt: z.string().min(1).max(4000),
  state: z
    .record(StateKey, StateValue)
    .refine((s) => Object.keys(s).length <= DECLARATIVE_LIMITS.maxStateKeys, { message: 'too many state keys' }),
  root: DeclarativeNodeSchema,
})
export type DeclarativeSceneSpec = z.infer<typeof DeclarativeSceneSpec>

// ---------------------------------------------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------------------------------------------

export type PreflightCode =
  | 'invalid_json'
  | 'too_large'
  | 'too_many_nodes'
  | 'too_deep'
  | 'forbidden_element'
  | 'forbidden_attribute'
  | 'event_handler'
  | 'forbidden_url'
  | 'forbidden_css'
  | 'forbidden_markup'
  | 'non_finite'
  | 'pass_forbidden'
  | 'unknown_state'
  | 'duplicate_id'
  | 'invalid_range'
  | 'schema'

export interface PreflightIssue {
  code: PreflightCode
  path: string
  message: string
}

export type PreflightResult =
  | { ok: true; spec: DeclarativeSceneSpec; canonical: string; bytes: number; nodeCount: number; depth: number; manifestHash: string }
  | { ok: false; errors: PreflightIssue[] }

const FORBIDDEN_TYPES = new Set([
  'script',
  'foreignobject',
  'iframe',
  'frame',
  'object',
  'embed',
  'image',
  'img',
  'video',
  'audio',
  'style',
  'link',
  'meta',
  'base',
  'a',
  'form',
  'input',
  'use',
  'animate',
  'set',
  'animatemotion',
  'animatetransform',
  'html',
  'canvas',
])
const FORBIDDEN_KEYS = new Set([
  'style',
  'class',
  'classname',
  'href',
  'xlink:href',
  'src',
  'srcdoc',
  'srcset',
  'action',
  'formaction',
  'innerhtml',
  'outerhtml',
  'html',
  'dangerouslysetinnerhtml',
  'css',
  'url',
  'target',
  'xmlns',
  '__proto__',
  'prototype',
  'constructor',
])
const URL_PATTERN =
  /(?:java|vb|live)\s*script\s*:|\b(?:https?|ftp|wss?|file|chrome|filesystem|ipfs)\s*:\s*\/\/|\bdata\s*:\s*[a-z]+\/[a-z0-9.+-]+\s*[;,]|\bblob\s*:\s*(?:https?|null)\b|\bmailto\s*:\s*\S+@|\babout\s*:\s*(?:blank|srcdoc)|\bwww\.[a-z0-9-]+\.[a-z]{2,}|(?:^|[\s"'(=])\/\/[a-z0-9-]+\.[a-z]{2,}/i
const CSS_PATTERN = /\burl\s*\(|expression\s*\(|@import|@font-face|@namespace|-moz-binding|\bbehavior\s*:|\{\s*[a-z-]+\s*:[^}]*\}/i
const MARKUP_PATTERN = /<\s*\/?\s*(?:script|iframe|foreignobject|object|embed|style|link|meta|svg|img|a|base|form|template|math)\b|<!--|<!\[cdata\[/i

/** Recursively sorted keys; arrays keep order. Throws on values JSON cannot represent faithfully. */
export function canonicalJson(value: unknown): string {
  const seen = new Set<object>()
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new TypeError('non-finite number')
      return Object.is(v, -0) ? 0 : v
    }
    if (typeof v !== 'object') throw new TypeError(`cannot canonicalize ${typeof v}`)
    if (seen.has(v)) throw new TypeError('cyclic value')
    seen.add(v)
    let out: unknown
    if (Array.isArray(v)) out = v.map(walk)
    else {
      const o: Record<string, unknown> = {}
      for (const k of Object.keys(v).sort()) {
        const child = (v as Record<string, unknown>)[k]
        if (child !== undefined) o[k] = walk(child)
      }
      out = o
    }
    seen.delete(v)
    return out
  }
  return JSON.stringify(walk(value))
}

const utf8 = new TextEncoder()

/**
 * Hard preflight: structural caps and a forbidden-content scan run on the raw value first (so the error names the
 * real problem rather than a schema mismatch), then the strict schema, then semantic checks on bindings.
 */
export function verifyDeclarativeSpec(input: unknown): PreflightResult {
  const errors: PreflightIssue[] = []
  const push = (code: PreflightCode, path: string, message: string) => {
    if (errors.length < 50) errors.push({ code, path, message })
  }

  let raw = input
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return { ok: false, errors: [{ code: 'invalid_json', path: '$', message: 'specification is not valid JSON' }] }
    }
  }

  // 1. Raw walk: finite numbers, forbidden elements, keys and strings, node count and depth.
  let nodeCount = 0
  let maxDepth = 0
  let aborted = false
  const walk = (v: unknown, path: string, jsonDepth: number, nodeDepth: number) => {
    if (aborted) return
    if (jsonDepth > 4 * DECLARATIVE_LIMITS.maxDepth + 16) {
      push('too_deep', path, 'value nesting exceeds the structural limit')
      aborted = true
      return
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) push('non_finite', path, 'numbers must be finite')
      return
    }
    if (typeof v === 'string') {
      if (URL_PATTERN.test(v)) push('forbidden_url', path, 'URLs and script schemes are not allowed')
      if (MARKUP_PATTERN.test(v)) push('forbidden_markup', path, 'markup is not allowed in text')
      if (CSS_PATTERN.test(v)) push('forbidden_css', path, 'CSS strings are not allowed')
      return
    }
    if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol') {
      push('schema', path, `unsupported ${typeof v} value`)
      return
    }
    if (v === null || typeof v !== 'object') return
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${path}[${i}]`, jsonDepth + 1, nodeDepth))
      return
    }
    const o = v as Record<string, unknown>
    let depthHere = nodeDepth
    if (typeof o.type === 'string' && (path === '$.root' || path.endsWith(']'))) {
      depthHere = nodeDepth + 1
      nodeCount++
      maxDepth = Math.max(maxDepth, depthHere)
      if (nodeCount === DECLARATIVE_LIMITS.maxNodes + 1) push('too_many_nodes', path, `more than ${DECLARATIVE_LIMITS.maxNodes} nodes`)
      if (depthHere === DECLARATIVE_LIMITS.maxDepth + 1) push('too_deep', path, `node depth exceeds ${DECLARATIVE_LIMITS.maxDepth}`)
      if (FORBIDDEN_TYPES.has(o.type.toLowerCase())) push('forbidden_element', `${path}.type`, `<${o.type}> is not allowed`)
    }
    for (const key of Object.keys(o)) {
      const lower = key.toLowerCase()
      const childPath = `${path}.${key}`
      if (/^on/.test(lower)) push('event_handler', childPath, 'event handler attributes are not allowed')
      else if (FORBIDDEN_KEYS.has(lower) || lower.includes('href') || lower.startsWith('xlink') || lower.startsWith('xml'))
        push('forbidden_attribute', childPath, `attribute "${key}" is not allowed`)
      if (URL_PATTERN.test(key) || MARKUP_PATTERN.test(key)) push('forbidden_attribute', childPath, 'attribute names must be identifiers')
      if (lower === 'op' && typeof o[key] === 'string' && (o[key] as string).trim().toLowerCase() === 'pass')
        push('pass_forbidden', childPath, 'a Stage action cannot assert a pass')
      walk(o[key], childPath, jsonDepth + 1, depthHere)
    }
  }
  walk(raw, '$', 0, 0)
  if (errors.length) return { ok: false, errors }

  // 2. Canonical size.
  let canonical: string
  try {
    canonical = canonicalJson(raw)
  } catch (e) {
    return { ok: false, errors: [{ code: 'invalid_json', path: '$', message: e instanceof Error ? e.message : String(e) }] }
  }
  const bytes = utf8.encode(canonical).length
  if (bytes > DECLARATIVE_LIMITS.maxBytes)
    return { ok: false, errors: [{ code: 'too_large', path: '$', message: `canonical spec is ${bytes} bytes; limit ${DECLARATIVE_LIMITS.maxBytes}` }] }

  // 3. Strict schema.
  const parsed = DeclarativeSceneSpec.safeParse(raw)
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 20)) {
      const path = '$' + issue.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('')
      push(/pass/.test(issue.message) ? 'pass_forbidden' : 'schema', path, issue.message)
    }
    return { ok: false, errors }
  }
  const spec = parsed.data

  // 4. Semantics: every binding names declared state; ids unique; ranges well-formed.
  const keys = new Set(Object.keys(spec.state))
  const ids = new Set<string>()
  const checkRefs = (v: unknown, path: string) => {
    if (!v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach((x, i) => checkRefs(x, `${path}[${i}]`))
    const o = v as Record<string, unknown>
    if (typeof o.$state === 'string' && !keys.has(o.$state)) push('unknown_state', `${path}.$state`, `state "${o.$state}" is not declared`)
    for (const op of ['set', 'inc'] as const) {
      const a = o[op] as { key?: string } | undefined
      if (a && typeof a === 'object' && typeof a.key === 'string' && !keys.has(a.key)) push('unknown_state', `${path}.${op}.key`, `state "${a.key}" is not declared`)
    }
    if (typeof o.toggle === 'string' && !keys.has(o.toggle)) push('unknown_state', `${path}.toggle`, `state "${o.toggle}" is not declared`)
    if (o.type === 'range' && typeof o.bind === 'string') {
      if (!keys.has(o.bind)) push('unknown_state', `${path}.bind`, `state "${o.bind}" is not declared`)
      else if (typeof spec.state[o.bind] !== 'number') push('invalid_range', `${path}.bind`, 'a range binds a numeric state value')
      if (!((o.min as number) < (o.max as number))) push('invalid_range', path, 'range min must be below max')
    }
    if (typeof o.type === 'string' && typeof o.id === 'string') {
      if (ids.has(o.id)) push('duplicate_id', `${path}.id`, `id "${o.id}" is repeated`)
      ids.add(o.id)
    }
    for (const [k, child] of Object.entries(o)) if (k !== '$state') checkRefs(child, `${path}.${k}`)
  }
  checkRefs(spec.root, '$.root')
  if (errors.length) return { ok: false, errors }

  return { ok: true, spec, canonical, bytes, nodeCount, depth: maxDepth, manifestHash: hashStageManifest({ spec: canonical }) }
}

export class StagePreflightError extends Error {
  readonly errors: PreflightIssue[]
  constructor(errors: PreflightIssue[]) {
    super(`Stage preflight failed: ${errors.map((e) => `${e.code} at ${e.path}`).join('; ')}`)
    this.name = 'StagePreflightError'
    this.errors = errors
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Content-addressed manifest
// ---------------------------------------------------------------------------------------------------------------

export interface StageManifestInput {
  /** Canonical spec JSON, or the spec itself (canonicalized here). */
  spec: string | unknown
  rendererVersion?: string
  /** Approved asset references, by content hash. */
  assets?: readonly string[]
  checkerVersion?: string
  /** E.g. ['360-light', '960-dark']. */
  testMatrix?: readonly string[]
}

/**
 * `sha256:` digest over the canonical spec, renderer, assets, checker version and test matrix (§5.3.3). Any change
 * to one of them changes the key, so a cached verification can never be reused for a different bundle.
 */
export function hashStageManifest(input: StageManifestInput): string {
  const spec = typeof input.spec === 'string' ? input.spec : canonicalJson(input.spec)
  const body = canonicalJson({
    assets: [...(input.assets ?? [])].sort(),
    checker: input.checkerVersion ?? 'agora-preflight-1',
    matrix: [...(input.testMatrix ?? [])].sort(),
    renderer: input.rendererVersion ?? RUNTIME_VERSION,
    spec: sha256Hex(spec),
  })
  return `sha256:${sha256Hex(body)}`
}

/** Bounded LRU keyed by manifest hash, so repeated mounts of the same artifact skip preflight and compilation. */
export class ManifestCache<T> {
  private readonly map = new Map<string, T>()
  private readonly capacity: number
  constructor(capacity = 64) {
    this.capacity = capacity
  }
  get(key: string): T | undefined {
    const v = this.map.get(key)
    if (v !== undefined) {
      this.map.delete(key)
      this.map.set(key, v)
    }
    return v
  }
  set(key: string, value: T): void {
    this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.capacity) this.map.delete(this.map.keys().next().value as string)
  }
  get size(): number {
    return this.map.size
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Bootstrap compiler
// ---------------------------------------------------------------------------------------------------------------

/** Typed theme values sent to a frame. Hex colours and enumerated font stacks only (§5.2). */
export interface StageTheme {
  rev: number
  scheme: 'light' | 'dark'
  bg: string
  card: string
  fg: string
  muted: string
  accent: string
  border: string
  line: string
  sage: string
  quiet: string
  warm: string
  leaf: string
  sansId: 'inter' | 'system'
  monoId: 'jetbrains' | 'system'
  reducedMotion: boolean
}

export const DEFAULT_STAGE_THEME: StageTheme = {
  rev: 0,
  scheme: 'light',
  bg: '#f6f4ed',
  card: '#fffef9',
  fg: '#292b26',
  muted: '#68695f',
  accent: '#a74527',
  border: '#d9d7cc',
  line: '#afafa1',
  sage: '#396c5a',
  quiet: '#eceae1',
  warm: '#f6e8dc',
  leaf: '#e3eee5',
  sansId: 'inter',
  monoId: 'jetbrains',
  reducedMotion: false,
}

const HEX = /^#[0-9a-fA-F]{6}$/
const THEME_COLOURS = ['bg', 'card', 'fg', 'muted', 'accent', 'border', 'line', 'sage', 'quiet', 'warm', 'leaf'] as const

/** Drops anything that is not a hex colour or an enumerated value. */
export function sanitizeStageTheme(theme: Partial<StageTheme>): StageTheme {
  const out: StageTheme = { ...DEFAULT_STAGE_THEME }
  for (const k of THEME_COLOURS) {
    const v = theme[k]
    if (typeof v === 'string' && HEX.test(v)) out[k] = v.toLowerCase()
  }
  if (typeof theme.rev === 'number' && Number.isSafeInteger(theme.rev) && theme.rev >= 0) out.rev = theme.rev
  if (theme.scheme === 'dark' || theme.scheme === 'light') out.scheme = theme.scheme
  if (theme.sansId === 'system') out.sansId = 'system'
  if (theme.monoId === 'system') out.monoId = 'system'
  out.reducedMotion = theme.reducedMotion === true
  return out
}

export interface CompileOptions {
  /** 128-bit mount challenge as 32 lowercase hex digits. Generated when omitted. */
  challenge?: string
  /** Mount id (opaque, ≤ 64 safe characters). Generated when omitted. */
  mount?: string
  /** Base64 style nonce (≥ 128 bits). Generated when omitted; pass one for reproducible output. */
  nonce?: string
  /** Exact origin of the embedding app, e.g. `http://127.0.0.1:5173`. The frame posts `hello` only there. */
  parentOrigin?: string
  theme?: Partial<StageTheme>
  /** When the bootstrap is served from a dedicated Stage site, appended to the header form as `frame-ancestors`. */
  appOrigin?: string
}

export interface CompiledStage {
  html: string
  /** CSP source for the one inline script, `sha256-<base64>`. Identical for every spec: the runtime is fixed. */
  scriptHash: string
  styleNonce: string
  /** Policy for the `<meta http-equiv>` form embedded in `html` (srcdoc frames cannot receive headers). */
  csp: string
  /** Header form for a dedicated Stage origin; adds `frame-ancestors` when `appOrigin` is given. */
  cspHeader: string
  headers: Record<string, string>
  challenge: string
  mount: string
  manifestHash: string
  runtimeVersion: string
  bytes: number
  nodeCount: number
}

const ORIGIN = /^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/

export const BOOTSTRAP_SCRIPT_HASH = `sha256-${sha256Base64(BOOTSTRAP_RUNTIME)}`

export function buildStageCsp(scriptHash: string, styleNonce: string, appOrigin?: string): string {
  const directives = [
    "default-src 'none'",
    `script-src '${scriptHash}'`,
    `style-src 'nonce-${styleNonce}'`,
    "connect-src 'none'",
    "img-src 'none'",
    "media-src 'none'",
    "font-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ]
  if (appOrigin) directives.push(`frame-ancestors ${appOrigin}`)
  return directives.join('; ')
}

/** Escape a JSON payload for a `<script type="application/json">` data block. */
function jsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const newMountChallenge = (): string => toHex(randomBytes(16))

/**
 * Verify, then emit the self-contained frame document: CSP meta, nonce'd audited stylesheet, the public spec and
 * mount binding as an inert JSON data block, and the fixed runtime as the only executable script. Throws
 * `StagePreflightError` when the spec fails preflight.
 */
export function compileStageBootstrap(input: unknown, options: CompileOptions = {}): CompiledStage {
  const checked = verifyDeclarativeSpec(input)
  if (!checked.ok) throw new StagePreflightError(checked.errors)

  const challenge = options.challenge ?? newMountChallenge()
  if (!/^[0-9a-f]{32}$/.test(challenge)) throw new TypeError('challenge must be 128 bits as 32 lowercase hex digits')
  const mount = options.mount ?? `m-${toHex(randomBytes(8))}`
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(mount)) throw new TypeError('mount must be 1–64 characters of [A-Za-z0-9_-]')
  const nonce = options.nonce ?? toBase64(randomBytes(16))
  if (!/^[A-Za-z0-9+/]{22,}={0,2}$/.test(nonce)) throw new TypeError('nonce must be base64 of at least 128 bits')
  const parentOrigin = options.parentOrigin ?? '*'
  if (parentOrigin !== '*' && !ORIGIN.test(parentOrigin)) throw new TypeError('parentOrigin must be an exact http(s) origin')
  if (options.appOrigin !== undefined && !ORIGIN.test(options.appOrigin)) throw new TypeError('appOrigin must be an exact http(s) origin')

  const theme = sanitizeStageTheme(options.theme ?? {})
  const csp = buildStageCsp(BOOTSTRAP_SCRIPT_HASH, nonce)
  const cspHeader = buildStageCsp(BOOTSTRAP_SCRIPT_HASH, nonce, options.appOrigin)
  const boot = { v: 1, runtime: RUNTIME_VERSION, mount, challenge, parentOrigin, theme, spec: checked.spec }

  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">` +
    '<meta name="referrer" content="no-referrer">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeAttr(checked.spec.title)}</title>` +
    `<style nonce="${nonce}">${BOOTSTRAP_STYLES}</style>` +
    '</head><body><main id="agora-root" aria-live="polite"></main>' +
    `<script type="application/json" id="agora-boot">${jsonForHtml(boot)}</script>` +
    `<script>${BOOTSTRAP_RUNTIME}</script>` +
    '</body></html>'

  return {
    html,
    scriptHash: BOOTSTRAP_SCRIPT_HASH,
    styleNonce: nonce,
    csp,
    cspHeader,
    headers: {
      'Content-Security-Policy': cspHeader,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), display-capture=(), usb=(), payment=()',
    },
    challenge,
    mount,
    manifestHash: checked.manifestHash,
    runtimeVersion: RUNTIME_VERSION,
    bytes: checked.bytes,
    nodeCount: checked.nodeCount,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Bridge protocol (shared by the host and tests)
// ---------------------------------------------------------------------------------------------------------------

export interface HelloMessage {
  type: 'agora:hello'
  v: 1
  mount: string
  challenge: string
}

export type FrameToHost =
  | { v: 1; mount: string; seq: number; type: 'ready'; body: { nodes: number } }
  | { v: 1; mount: string; seq: number; type: 'resize'; body: { height: number } }
  | { v: 1; mount: string; seq: number; type: 'action'; body: { op: string; data: Record<string, StateValue> } }
  | { v: 1; mount: string; seq: number; type: 'error'; body: { message: string } }

export type HostToFrame =
  | { v: 1; mount: string; seq: number; type: 'theme'; body: StageTheme }
  | { v: 1; mount: string; seq: number; type: 'ack'; body: { seq: number } }
  | { v: 1; mount: string; seq: number; type: 'freeze'; body: { frozen: boolean } }
  | { v: 1; mount: string; seq: number; type: 'reset'; body: Record<string, never> }
  | { v: 1; mount: string; seq: number; type: 'dispose'; body: Record<string, never> }

/** Validates a `hello` from the bootstrap listener against the expected mount and challenge. */
export function isValidHello(data: unknown, expected: { mount: string; challenge: string }): data is HelloMessage {
  if (!data || typeof data !== 'object') return false
  const d = data as Record<string, unknown>
  return d.type === 'agora:hello' && d.v === 1 && d.mount === expected.mount && typeof d.challenge === 'string' && d.challenge === expected.challenge
}

/** Validates a frame action body: op grammar, no `pass`, flat finite values, ≤ 4 KiB. */
export function validateFrameAction(body: unknown): { op: string; data: Record<string, StateValue> } | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  if (!ActionOp.safeParse(b.op).success) return null
  if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) return null
  const data: Record<string, StateValue> = {}
  const entries = Object.entries(b.data as Record<string, unknown>)
  if (entries.length > DECLARATIVE_LIMITS.maxEmitDataKeys) return null
  for (const [k, v] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k)) return null
    if (!StateValue.safeParse(v).success) return null
    data[k] = v as StateValue
  }
  const out = { op: b.op as string, data }
  if (utf8.encode(JSON.stringify(out)).length > DECLARATIVE_LIMITS.maxActionBytes) return null
  return out
}

/** Clamp a frame-reported height into the host's bounds. */
export function clampStageHeight(height: number, viewportHeight = Infinity): number {
  if (!Number.isFinite(height)) return RESIZE_BOUNDS.min
  const max = Math.max(RESIZE_BOUNDS.min, Math.min(RESIZE_BOUNDS.max, Math.floor(viewportHeight * 0.75)))
  return Math.round(Math.min(max, Math.max(RESIZE_BOUNDS.min, height)))
}
