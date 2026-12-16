import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { MiddlewareHandler } from 'hono'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

/** Serves the built web app. A path that is not a file opens the app, which does its own routing. */
export function serveWeb(root: string): MiddlewareHandler {
  const base = resolve(root)
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
    let path: string
    try {
      path = decodeURIComponent(new URL(c.req.url).pathname)
    } catch {
      return next()
    }
    const wanted = resolve(base, `.${path}`)
    const isInside = wanted === base || wanted.startsWith(base + sep)
    const isFile = isInside && !path.includes('\0') && (await stat(wanted).catch(() => null))?.isFile()
    // A missing script or image is an error. Only page addresses fall back to the app.
    if (!isFile && extname(path) !== '') return next()
    const file = isFile ? wanted : resolve(base, 'index.html')
    const body = await readFile(file).catch(() => null)
    if (!body) return next()
    c.header('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
    c.header('Cache-Control', path.startsWith('/assets/') && isFile ? 'public, max-age=31536000, immutable' : 'no-cache')
    return c.body(new Uint8Array(body))
  }
}
