/**
 * Socrates relief renderer, ported from docs/mocks/socrates-dither-playground.html.
 *
 * An orthographic 420 × 450 relief: a turned cranium, carved facial features, curling locks, a beard, the herm
 * and folded himation are sampled into a dense z-buffer. The visible surface gives normals and a horizon
 * occlusion term. A moving key, fill and grazing rim light the stone, then the value is quantized with
 * Atkinson diffusion, ordered Bayer 4×4 / 8×8 matrices or a clustered stipple threshold.
 *
 * The geometry is deterministic (fixed LCG seed), so it is built once per page and shared by every portrait.
 */

export const RELIEF_W = 420
export const RELIEF_H = 450

export interface Relief {
  nx: Float32Array
  ny: Float32Array
  nz: Float32Array
  ao: Float32Array
  /** 1 where the stone exists, 0 for background. */
  mask: Uint8Array
  noise: Float32Array
  /** Normalized height, 1 nearest the viewer. Present for baked passes. */
  depth?: Float32Array
  width: number
  height: number
  source: 'procedural' | 'baked'
}

export const DITHER_MODES = ['Bayer 4×4', 'Bayer 8×8', 'Atkinson', 'Stipple'] as const
export type DitherMode = 0 | 1 | 2 | 3

export const MOODS = ['contemplative', 'probing', 'skeptical', 'breakthrough'] as const
export type MoodIndex = 0 | 1 | 2 | 3

export interface PortraitSettings {
  mode: DitherMode
  /** Base key-light angle in degrees. */
  angle: number
  /** Percent. */
  contrast: number
  /** Device pixels per dither cell. */
  pixel: 1 | 2 | 3
  /** Percent of idle drift. */
  drift: number
  mood: MoodIndex
}

export const DEFAULT_SETTINGS: PortraitSettings = {
  mode: 2,
  angle: 38,
  contrast: 119,
  pixel: 1,
  drift: 18,
  mood: 0,
}

/** Per mood: key offset (deg), value lift, contrast multiplier, drift rate. See design-system-spec "Sculptural motion". */
const POSES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 1, 1],
  [24, 0.04, 1.12, 1.6],
  [-67, -0.03, 1.28, 1.25],
  [10, 0.14, 0.94, 2.3],
]

let cached: Relief | null = null

export function buildRelief(): Relief {
  if (cached) return cached
  const W = RELIEF_W,
    H = RELIEF_H,
    N = W * H
  const z = new Float32Array(N).fill(-500)
  const pigment = new Float32Array(N)
  const { sin, cos, exp, sqrt, abs, max, min, PI } = Math
  const clamp = (v: number, a = 0, b = 1) => max(a, min(b, v))
  const G = (x: number) => exp(-x * x)
  let seed = 4817
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }

  function dot(x: number, y: number, d: number, v = 1, turn = 0.62) {
    const xx = cos(turn) * x + sin(turn) * d,
      zz = cos(turn) * d - sin(turn) * x
    const u = Math.round(212 + xx - 0.045 * (y - 178)),
      w = Math.round(y + 0.045 * xx + 0.065 * zz)
    if (w < 0 || w >= H || u < 0 || u >= W) return
    const i = w * W + u
    if (z[i]! < zz) {
      z[i] = zz
      pigment[i] = v
    }
  }

  type Row = readonly number[]
  /** Cubic Hermite interpolation through tabulated cross-sections. */
  function section(rows: readonly Row[], y: number, k: number): number {
    let i = 0
    while (i < rows.length - 2 && y > rows[i + 1]![0]!) i++
    const a = rows[i]!,
      b = rows[i + 1]!,
      c = rows[max(0, i - 1)]!,
      d = rows[min(rows.length - 1, i + 2)]!
    const h = b[0]! - a[0]!,
      q = (y - a[0]!) / h
    return (
      (1 - q) * (1 - q) * ((1 + 2 * q) * a[k]! + (q * h * (b[k]! - c[k]!)) / (b[0]! - c[0]! || 1)) +
      q * q * ((3 - 2 * q) * b[k]! + ((q - 1) * h * (d[k]! - a[k]!)) / (d[0]! - a[0]! || 1))
    )
  }

  const head: Row[] = [
    [17, 1, 1, -8],
    [20, 26, 30, -8],
    [30, 48, 57, -8],
    [52, 73, 81, -7],
    [87, 86, 92, -5],
    [113, 85, 92, -4],
    [135, 82, 87, -4],
    [161, 83, 88, -2],
    [190, 79, 85, 2],
    [220, 72, 82, 5],
    [246, 56, 66, 12],
    [262, 24, 41, 24],
    [266, 1, 1, 20],
  ]

  // Cranium and face.
  for (let y = 17; y < 266; y += 0.46) {
    const rx = section(head, y, 1),
      rz = section(head, y, 2),
      offset = section(head, y, 3)
    for (let a = -PI; a < 2.1; a += 0.005) {
      const x = rx * sin(a),
        u = abs(x),
        f = cos(a)
      let d = offset + rz * f,
        v = 1
      if (f > 0 && y > 47) {
        const bump = (cx: number, cy: number, w: number, h: number) => G((u - cx) / w) * G((y - cy) / h)
        // temples, zygomatic arch, hollow of the cheek, muzzle
        d +=
          clamp(f * 3) *
          (9 * bump(46, 153, 24, 18) - 6 * bump(61, 183, 12, 21) + 8 * bump(23, 193, 26, 23) - 5 * bump(73, 119, 14, 18))
        const r = u - 33,
          k = y - 134 + 0.07 * r - 1.1 * sin(r * 0.16)
        const lid = clamp(1 - (r / 19) ** 2),
          t = k + 5 * lid,
          b = k - 4 * lid
        d += (-13 * G(k / 17) + 11 * G((k + 15 + 3 * sin((u - 19) / 12)) / 8)) * G(r / 25)
        d += 5 * bump(13, 115, 10, 12) + 4 * bump(58, 117, 14, 11)
        if (abs(r) < 30 && abs(k) < 26) {
          d +=
            7 * G(r / 16) * G(k / 10) +
            G(r / 19) * (4 * G((t + 1) / 2.4) - 2 * G((t + 5) / 1.7) + 3 * G((b - 1) / 2.3) - 2 * G((b - 7) / 2))
          v *= 1 - 0.4 * G(r / 20) * G((t - 1) / 1.3) - 0.23 * G((k + 5) / 10) * G(r / 22)
          d -= 1.2 * G((k - 13 + abs(r) * 0.18) / 1.6) * G(r / 15)
        }
        // Root of the nose and the broad, turned-up tip
        d +=
          13 * G(u / 10) * G((y - 129) / 22) +
          28 * G(u / 12) * G((y - 155) / 23) +
          29 * bump(0, 169, 15, 10) +
          18 * bump(15, 173, 8, 8)
        d -= 7 * bump(13, 178, 5, 3) + 3 * bump(22, 173, 2, 7)
        v *= 1 - 0.8 * bump(13, 178, 6, 3)
        const fold = u - 22 - (y - 175) * 0.56
        d -= 3.1 * G(fold / 2.1) * G((y - 190) / 18)
        d += 2 * bump(5, 190, 3, 8)
        const lip = y - 206 + 0.9 * cos(u / 5) - 0.13 * u
        d += G(u / 23) * (11 * G((lip + 4) / 4) + 17 * G((lip - 5) / 5) - 3 * G(lip / 1.5) - 2 * G((lip - 13) / 3))
        v *= 1 - 0.74 * G(u / 24) * G(lip / 1.7)
        d += 9 * bump(0, 231, 25, 14)
        // forehead and glabellar furrows
        for (const yy of [82, 92, 100]) d -= 1.45 * G((y - yy + 0.002 * u * u + 1.4 * sin(x / 9)) / 1.45) * G(u / 44)
        d -= 2.4 * G((u - 6 + 0.27 * (y - 105)) / 2.1) * G((y - 108) / 11)
      }
      dot(x, y, d, v)
    }
  }

  /** Oval chisel stroke. */
  function ball(x: number, y: number, d: number, r: number, v: number, turn = 0.62, ratio = 1) {
    const center = 212 + cos(turn) * x + sin(turn) * d - 0.045 * (y - 178),
      depth = cos(turn) * d - sin(turn) * x,
      row = y + 0.045 * (center - 212) + 0.065 * depth
    for (let j = max(0, Math.ceil(row - r * ratio)); j <= min(H - 1, row + r * ratio); j++) {
      const span = sqrt(max(0, r * r - ((j - row) / ratio) ** 2))
      for (let l = max(0, Math.ceil(center - span)); l <= min(W - 1, center + span); l++) {
        const i = j * W + l,
          h = depth + sqrt(max(0, span * span - (l - center) ** 2))
        if (h > z[i]!) {
          z[i] = h
          pigment[i] = v
        }
      }
    }
  }

  /** A tapering curl with a helical flute. */
  function lock(fn: (t: number) => [number, number, number], r: number, tone = 0.94) {
    const path: Array<[number, number, number, number]> = []
    for (let j = 0; j <= 58; j++) {
      const t = j / 58,
        p = fn(t),
        w = r * (0.32 + 0.68 * sin(PI * (0.14 + 0.86 * t)) ** 0.48)
      path.push([p[0], p[1], p[2], w])
      ball(p[0], p[1], p[2], w, tone)
    }
    for (let j = 1; j < 58; j++) {
      const [x, y, d, w] = path[j]!
      const dx = path[j + 1]![0] - path[j - 1]![0],
        dy = path[j + 1]![1] - path[j - 1]![1],
        len = Math.hypot(dx, dy) || 1
      for (const h of [-0.54, 0, 0.54]) {
        const b = w * (h + 0.09 * sin(j / 11))
        ball(x + (dy / len) * b, y - (dx / len) * b, d + sqrt(max(0, w * w - b * b)) - 0.7, w * 0.19, tone)
      }
    }
  }

  for (const s of [-1, 1]) {
    // Pinna with a continuous raised helix
    ball(s * 86, 150, -3, 14, 0.72, 0.62, 1.8)
    for (let a = 0; a < 6.3; a += 0.04) ball(s * (87 + 11 * cos(a)), 149 + 23 * sin(a), 6 + 6 * cos(a), 4, 0.96)
    lock((t) => [s * (84 + 6 * sin(5 * t)), 163 - t * 27, 11], 4)
    // Bald pate encircled by a broken wreath of curls
    for (let row = 0; row < 4; row++)
      for (let j = 0; j < 10; j++) {
        const a = 0.79 + j * 0.21 + rand() * 0.09 + row * 0.083,
          y = 60 + row * 22 + rand() * 13 + 11 * cos(a * 3)
        const r = section(head, y, 1) + 2,
          jitter = rand() * 3,
          swirl = 7 + rand() * 6
        if (y > 117 && abs(a - 1.57) < 0.34) continue
        lock(
          (t) => {
            const k = a + 0.13 * cos(jitter + 5.9 * t) * (1 - 0.65 * t)
            return [s * r * sin(k), y + swirl * sin(jitter + 5.9 * t) * (1 - t * 0.55) + 9 * t, r * cos(k) + t * 7]
          },
          8 + rand() * 5,
          0.85 + rand() * 0.14,
        )
      }
    for (let j = 0; j < 13; j++) ball(s * (74 + rand() * 13), 163 + j * 5, -27 + rand() * 19, 11 + rand() * 5, 0.83)
  }

  // Beard mass and interwoven, tapering S-curls
  ball(0, 252, 42, 60, 0.68, 0.62, 0.93)
  for (const s of [-1, 1]) {
    for (let row = 0; row < 4; row++)
      for (let j = 0; j < 6; j++) {
        const a = (j + 0.3 + rand() * 0.4) * 0.22,
          x = sin(a) * 76,
          d = cos(a) * 89 + 7,
          start = 224 + row * 15 - 71 * (a / 1.4) ** 1.4 + rand() * 8,
          phase = rand() * 6,
          scale = rand() * 4 + 5
        if (j < 3 && row === 0) continue
        lock(
          (t) => {
            const p = 6.6 * t + phase,
              h = t > 0.54 ? (t - 0.54) * 9 : 0
            return [
              s * (x * (1 - 0.14 * t) + scale * sin(p) + 5 * sin(h)),
              start + t * (31 + row * 4) + 8 * sin(h),
              d + row * 3 + 6 * sin(t * 3.5) + 5 * cos(p) + 6 * cos(h) - t * t * 8,
            ]
          },
          9 + rand() * 5,
          0.82 + rand() * 0.15,
        )
      }
    for (let j = 0; j < 4; j++)
      lock(
        (t) => [
          s * (6 + j * 4 + 31 * t + 9 * sin(t * 3)),
          186 + j * 2 + t * 37 - 6 * sin(5 * t),
          97 + 7 * sin(t * 3) - 13 * t * t - j * 0.7,
        ],
        4.6,
        0.96,
      )
  }
  lock((t) => [3 * sin(7 * t), 225 + t * 43, 99 + 7 * sin(t * 4)], 9)

  // Truncated herm, neck and himation folds
  const body: Row[] = [
    [192, 51, 55],
    [251, 62, 65],
    [287, 72, 73],
    [310, 103, 84],
    [345, 171, 103],
    [370, 186, 113],
    [390, 170, 106],
    [420, 103, 86],
    [433, 78, 76],
  ]
  for (let y = 192; y < 433; y += 0.45) {
    const rx = section(body, y, 1),
      rz = section(body, y, 2)
    for (let a = -2.4; a < 2.4; a += 0.003) {
      const x = rx * sin(a),
        q = y + 0.32 * x - 0.00135 * x * x + 9 * sin(0.024 * x + 0.009 * y),
        f = cos(a)
      let d = rz * f - 15 + 11 * G((abs(x) - 54 + (y - 290) * 0.49) / 14) * G((y - 306) / 57)
      let v = 0.92
      if (q > 262) {
        const u = clamp((q - 262) / 26)
        d += u * (11 + 9 * sin(q * 0.125) + 5 * sin(q * 0.245 + 1) + 2 * sin(0.33 * q + x * 0.013) + 6 * cos(x * 0.045))
        v += u * 0.06
      }
      dot(x, y, d, v, -0.12)
    }
  }

  // Smooth connected samples, then estimate normals and horizon occlusion.
  for (let pass = 0; pass < 3; pass++) {
    const tmp = z.slice()
    for (let i = W; i < N - W; i++) {
      let a = 0,
        b = 0,
        c = 0
      for (const k of [-W, -1, 0, 1, W]) {
        if (tmp[i + k]! > -400 && (tmp[i]! < -400 || abs(tmp[i + k]! - tmp[i]!) < 9)) {
          a += tmp[i + k]!
          b++
          c += pigment[i + k]!
        }
      }
      if (b >= 3) {
        z[i] = a / b
        pigment[i] = c / b
      }
    }
  }
  const nx = new Float32Array(N),
    ny = new Float32Array(N),
    nz = new Float32Array(N),
    ao = new Float32Array(N),
    noise = new Float32Array(N)
  const neighbours = [-1, 1, W, -W, W + 1, W - 1, -W + 1, -W - 1]
  for (let i = W; i < N - W; i++)
    if (z[i]! > -400) {
      const slope = (k: number) => clamp(z[i]! - z[i + k]!, -6, 6),
        x = slope(1) - slope(-1),
        y = slope(W) - slope(-W),
        l = Math.hypot(x, y, 2)
      nx[i] = x / l
      ny[i] = y / l
      nz[i] = 2 / l
      let occ = 0
      for (const k of neighbours) {
        let peak = 0
        for (const j of [3, 7, 14, 29]) peak = max(peak, ((z[i + j * k] ?? -500) - z[i]!) / j)
        occ += Math.atan(peak)
      }
      ao[i] = pigment[i]! * max(0.21, 1 - occ * 0.085)
      noise[i] = rand() - 0.5
    }
  const mask = new Uint8Array(N)
  for (let i = 0; i < N; i++) mask[i] = nz[i]! > 0 ? 1 : 0
  cached = { nx, ny, nz, ao, mask, noise, width: W, height: H, source: 'procedural' }
  return cached
}

// --- Baked passes from Aquarium -------------------------------------------------------------------------------

/**
 * Written by the Aquarium Blender job next to its passes, e.g. `/assets/socrates/manifest.json`:
 * `{ "version": 1, "width": 1024, "height": 1100, "passes": { "normal": "normal.png", "ao": "ao.png", "depth": "depth.png" } }`.
 * Paths resolve relative to the manifest and must stay same-origin.
 */
export interface BakedReliefManifest {
  version: number
  width: number
  height: number
  passes: { normal: string; ao: string; depth: string }
  source?: string
  /** Green channel orientation of the normal pass. Blender's camera-space normals are `opengl` (Y up). */
  normalConvention?: 'opengl' | 'directx'
  /** Which end of the depth pass is nearest the camera. Default `white`. */
  depthNear?: 'white' | 'black'
}

export const BAKED_MANIFEST_URL = '/assets/socrates/manifest.json'

function parseManifest(value: unknown): BakedReliefManifest | null {
  if (!value || typeof value !== 'object') return null
  const m = value as Record<string, unknown>
  const p = m.passes as Record<string, unknown> | undefined
  const dim = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 8192
  const file = (v: unknown) => typeof v === 'string' && /^(?!.*\.\.)(?!\/\/)[\w./-]{1,200}\.png$/i.test(v)
  if (typeof m.version !== 'number' || !dim(m.width) || !dim(m.height) || !p || !file(p.normal) || !file(p.ao) || !file(p.depth)) return null
  return {
    version: m.version,
    width: m.width as number,
    height: m.height as number,
    passes: { normal: p.normal as string, ao: p.ao as string, depth: p.depth as string },
    source: typeof m.source === 'string' ? m.source.slice(0, 200) : undefined,
    normalConvention: m.normalConvention === 'directx' ? 'directx' : 'opengl',
    depthNear: m.depthNear === 'black' ? 'black' : 'white',
  }
}

/**
 * Fetches one PNG pass and resamples it, contain-fit and centred, into the portrait's RELIEF_W × RELIEF_H grid so
 * the baked sculpt drops into exactly the same Relief buffers, canvas size and CSS as the procedural one.
 */
async function decodePass(url: URL, W: number, H: number, signal?: AbortSignal): Promise<Uint8ClampedArray> {
  const res = await fetch(url, { signal, credentials: 'same-origin' })
  const type = res.headers.get('content-type') ?? ''
  if (!res.ok || !/^image\/png\b/i.test(type)) throw new Error(`pass ${url.pathname} unavailable`)
  const bitmap = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('2D canvas unavailable')
    const scale = Math.min(W / bitmap.width, H / bitmap.height)
    const dw = bitmap.width * scale,
      dh = bitmap.height * scale
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, (W - dw) / 2, (H - dh) / 2, dw, dh)
    return ctx.getImageData(0, 0, W, H).data
  } finally {
    bitmap.close()
  }
}

/** Decodes RGBA normal / AO / depth buffers into a Relief. Exported for tests and offline tooling. */
export function reliefFromPasses(
  normal: Uint8ClampedArray,
  aoPass: Uint8ClampedArray,
  depthPass: Uint8ClampedArray,
  W: number,
  H: number,
  options: Pick<BakedReliefManifest, 'normalConvention' | 'depthNear'> = {},
): Relief {
  const N = W * H
  const nx = new Float32Array(N),
    ny = new Float32Array(N),
    nz = new Float32Array(N),
    ao = new Float32Array(N),
    depth = new Float32Array(N),
    noise = new Float32Array(N),
    mask = new Uint8Array(N)
  const flipY = options.normalConvention !== 'directx'
  const nearBlack = options.depthNear === 'black'
  const lum = (d: Uint8ClampedArray, i: number) => (d[4 * i]! * 0.2126 + d[4 * i + 1]! * 0.7152 + d[4 * i + 2]! * 0.0722) / 255

  // A flat depth background is whatever the four corners agree on (Blender clears to one value).
  const corners = [0, W - 1, (H - 1) * W, N - 1].map((i) => lum(depthPass, i))
  const background = Math.max(...corners) - Math.min(...corners) < 0.01 ? corners[0]! : null

  let lo = Infinity,
    hi = -Infinity
  let seed = 7411
  for (let i = 0; i < N; i++) {
    const a = normal[4 * i + 3]!,
      r = normal[4 * i]! / 127.5 - 1,
      g = normal[4 * i + 1]! / 127.5 - 1,
      b = normal[4 * i + 2]! / 127.5 - 1
    const len = Math.hypot(r, g, b)
    const d = lum(depthPass, i)
    const isBackground = a < 128 || depthPass[4 * i + 3]! < 128 || len < 0.5 || (background !== null && Math.abs(d - background) < 0.004)
    if (isBackground) continue
    mask[i] = 1
    nx[i] = r / len
    // Relief convention: +y points down the canvas.
    ny[i] = (flipY ? -g : g) / len
    nz[i] = Math.max(0.02, b / len)
    ao[i] = Math.max(0.21, lum(aoPass, i))
    const z = nearBlack ? 1 - d : d
    depth[i] = z
    lo = Math.min(lo, z)
    hi = Math.max(hi, z)
    seed = (seed * 16807) % 2147483647
    noise[i] = seed / 2147483647 - 0.5
  }
  const span = hi - lo > 1e-6 ? hi - lo : 1
  for (let i = 0; i < N; i++) if (mask[i]) depth[i] = (depth[i]! - lo) / span
  return { nx, ny, nz, ao, mask, noise, depth, width: W, height: H, source: 'baked' }
}

let bakedProbe: Promise<{ relief: Relief; manifest: BakedReliefManifest } | null> | null = null

/**
 * Probes for real Blender passes once per page. Resolves null (never rejects) when the manifest or any pass is
 * missing, so the procedural relief stays in charge. Never awaited before first paint.
 */
export function loadBakedRelief(manifestUrl = BAKED_MANIFEST_URL): Promise<{ relief: Relief; manifest: BakedReliefManifest } | null> {
  if (bakedProbe) return bakedProbe
  bakedProbe = (async () => {
    try {
      const base = new URL(manifestUrl, location.href)
      const res = await fetch(base, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      // Vite's SPA fallback answers unknown paths with index.html; insist on JSON.
      if (!res.ok || !/json/i.test(res.headers.get('content-type') ?? '')) return null
      const manifest = parseManifest(await res.json())
      if (!manifest) return null
      const urls = [manifest.passes.normal, manifest.passes.ao, manifest.passes.depth].map((p) => new URL(p, base))
      if (urls.some((u) => u.origin !== location.origin)) return null
      const [normal, aoPass, depthPass] = await Promise.all(urls.map((u) => decodePass(u, RELIEF_W, RELIEF_H)))
      return { relief: reliefFromPasses(normal!, aoPass!, depthPass!, RELIEF_W, RELIEF_H, manifest), manifest }
    } catch {
      return null
    }
  })()
  return bakedProbe
}

const FOUR = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const EIGHT = Array.from(
  { length: 64 },
  (_, i) => FOUR[(i & 3) + ((i >> 3) & 3) * 4]! * 4 + [0, 2, 3, 1][((i >> 2) & 1) + (i >> 5) * 2]!,
)

export interface PortraitRenderer {
  settings: PortraitSettings
  update(patch: Partial<PortraitSettings>): void
  /** Re-read `--stone` / `--etch` after a theme change. */
  refreshColors(): void
  /** Pointer position normalized to [-0.5, 0.5]. */
  point(x: number, y: number): void
  /** Hot-swap the sculpt (procedural ↔ baked) with a short dithered dissolve; lighting and mood carry over. */
  setRelief(next: Relief): void
  readonly relief: Relief
  destroy(): void
}

const DISSOLVE_MS = 650

/**
 * Drives one canvas. Light and pointer offsets ease exponentially (τ = 165ms). Active rendering is capped at
 * 25fps and idle drift at 12.5fps; hidden tabs skip frames; reduced motion stops drift and applies state at once.
 */
export function createPortrait(
  canvas: HTMLCanvasElement,
  relief: Relief,
  initial: Partial<PortraitSettings> = {},
): PortraitRenderer {
  let current = relief,
    previous: Relief | null = null,
    swapStart = 0
  const ctx = canvas.getContext('2d')
  const settings: PortraitSettings = { ...DEFAULT_SETTINGS, ...initial }
  const pose = [...POSES[settings.mood]!]
  const { sin, exp, abs, max, min, PI } = Math
  const clamp = (v: number) => max(0, min(1, v))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let tx = 0,
    ty = 0,
    px = 0,
    py = 0,
    last = -100,
    time = 0,
    dirty = true,
    frame = 0,
    img: ImageData | null = null,
    light: number[] = [245, 233, 205],
    ink: number[] = [28, 33, 29]

  function refreshColors() {
    const style = getComputedStyle(canvas)
    const rgb = (key: string, fallback: number[]) => {
      const parts = style.getPropertyValue(key).trim().split(/[\s,]+/).map(Number)
      return parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? parts : fallback
    }
    light = rgb('--stone', light)
    ink = rgb('--etch', ink)
    dirty = true
  }
  refreshColors()

  function render(now: number) {
    frame = requestAnimationFrame(render)
    if (!ctx || document.hidden || now - last < 40) return
    const delta = min(90, now - last),
      ease = reduced.matches ? 1 : 1 - exp(-delta / 165),
      s = settings
    if (!dirty && (reduced.matches || !s.drift || delta < 80)) return
    last = now
    px += (tx - px) * ease
    py += (ty - py) * ease
    let dist = abs(tx - px) + abs(ty - py)
    const target = POSES[s.mood]!
    for (let i = 0; i < 4; i++) {
      const gap = target[i]! - pose[i]!
      dist += abs(gap)
      pose[i]! += gap * ease
    }
    let mix = 1
    if (previous) {
      mix = reduced.matches ? 1 : min(1, (now - swapStart) / DISSOLVE_MS)
      if (mix >= 1) previous = null
      else dist += 1
    }
    dirty = dist > 0.001
    if (!reduced.matches) time += delta * 0.000035 * s.drift * pose[3]!
    const angle = ((s.angle + pose[0]! + px * 76 + sin(time) * 2) * PI) / 180,
      lx = sin(angle) * 0.9,
      ly = -Math.cos(angle) * 0.9 + py * 0.6,
      lz = 0.5,
      p = s.pixel,
      W = current.width,
      w = Math.floor(W / p),
      h = Math.floor(current.height / p)
    if (!img || w !== canvas.width || h !== canvas.height) {
      canvas.width = w
      canvas.height = h
      img = ctx.createImageData(w, h)
    }
    const rgba = img.data,
      err = new Float32Array(w * h + 2 * w + 2),
      drift = sin(time * 1.6),
      lift = pose[1]!,
      gain = (pose[2]! * s.contrast) / 100
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = ((y * p) | 0) * W + ((x * p) | 0),
          j = y * w + x
        // During a swap each cell flips to the new sculpt once its stable noise threshold passes the mix.
        const r = previous && current.noise[i]! + 0.5 > mix ? previous : current
        if (!r.mask[i]) {
          rgba[4 * j + 3] = 0
          continue
        }
        const n = r.nz[i]!,
          ex = r.nx[i]!,
          ey = r.ny[i]!,
          grain = r.noise[i]!
        const key = ex * lx + ey * ly + n * lz,
          rim = max(0, -ex * 0.87 - ey * 0.37 - n * 0.18)
        let v = (0.22 + 0.87 * max(0, key) + rim * 0.57 + 0.055 * n) * r.ao[i]! + lift
        // Baked sculpts carry true depth: recede the far planes slightly so the bust reads in the round.
        if (r.depth) v += (r.depth[i]! - 0.55) * 0.07
        v = clamp((v - 0.45) * gain + 0.46 + grain * (0.1 + 0.075 * drift))
        let lit: boolean
        if (s.mode === 2) {
          // Atkinson: one eighth of the error to six neighbours; a quarter is deliberately dropped.
          const value = v + err[j]!
          lit = value >= 0.5
          const spill = (value - Number(lit)) / 8
          if (x + 1 < w) err[j + 1]! += spill
          if (x + 2 < w) err[j + 2]! += spill
          if (x > 0) err[j + w - 1]! += spill
          err[j + w]! += spill
          if (x + 1 < w) err[j + w + 1]! += spill
          err[j + 2 * w]! += spill
        } else if (s.mode === 3) {
          const a = (x % 4) - 1.5,
            b = (y % 4) - 1.5
          lit = v > (a * a + b * b + grain * 0.9) / 5.5
        } else
          lit = v > (s.mode === 1 ? (EIGHT[(x & 7) + 8 * (y & 7)]! + 0.5) / 64 : (FOUR[(x & 3) + 4 * (y & 3)]! + 0.5) / 16)
        const col = lit ? light : ink
        rgba[4 * j] = col[0]!
        rgba[4 * j + 1] = col[1]!
        rgba[4 * j + 2] = col[2]!
        rgba[4 * j + 3] = 255
      }
    ctx.putImageData(img, 0, 0)
  }
  frame = requestAnimationFrame(render)

  return {
    settings,
    update(patch) {
      Object.assign(settings, patch)
      if (reduced.matches) pose.splice(0, 4, ...POSES[settings.mood]!)
      dirty = true
    },
    refreshColors,
    point(x, y) {
      tx = x
      ty = y
      dirty = true
    },
    setRelief(next) {
      if (next === current) return
      if (next.width !== current.width || next.height !== current.height) {
        current = next
        previous = null
        img = null
      } else {
        previous = current
        current = next
        swapStart = performance.now()
      }
      dirty = true
    },
    get relief() {
      return current
    },
    destroy() {
      cancelAnimationFrame(frame)
    },
  }
}
