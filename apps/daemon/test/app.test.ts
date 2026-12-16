import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ProviderRegistry, ReplayProvider } from '@agora/provider-runtime'
import { loadOpenProbe } from '@agora/brain-core'
import { replayed, ScriptedProvider } from '../../../packages/tutor-engine/test/support.ts'
import { OPERATIONS } from '../src/openapi.ts'
import * as S from '../src/schemas.ts'
import { HttpLab } from './support.ts'

let folder: string
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'agora-app-'))
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

describe('the API document', () => {
  it('lists exactly the routes the app has', () => {
    const { routes } = new HttpLab().daemon.app
    const real = new Set(
      routes
        .filter((r) => r.method !== 'ALL')
        .map((r) => `${r.method.toLowerCase()} ${r.path.replace(/:(\w+)(?:\{[^}]*\})?/g, '{$1}')}`),
    )
    expect([...real].sort()).toEqual(OPERATIONS.map((o) => `${o.method} ${o.path}`).sort())
  })

  it('is OpenAPI 3.1 with no dangling reference', async () => {
    const res = await new HttpLab().raw('/api/openapi.json')
    const text = await res.text()
    const doc = JSON.parse(text)
    expect(doc.openapi).toBe('3.1.0')
    expect(Object.keys(doc.paths)).toHaveLength(new Set(OPERATIONS.map((o) => o.path)).size)
    const ids: string[] = []
    for (const [, name] of text.matchAll(/"#\/components\/schemas\/([^"/]+)"/g)) expect(doc.components.schemas, name).toHaveProperty(name!)
    for (const [, ref] of text.matchAll(/"\$ref":"([^"]+)"/g)) expect(ref).toMatch(/^#\/components\/schemas\//)
    for (const path of Object.values<any>(doc.paths)) for (const op of Object.values<any>(path)) ids.push(op.operationId)
    expect(new Set(ids).size).toBe(OPERATIONS.length)
    expect(doc.paths['/api/inquiries'].post.security).toEqual([{ session: [], csrf: [] }])
  })
})

describe('system and providers', () => {
  it('reports its health', async () => {
    expect(await new HttpLab().get('/api/health', S.Health)).toEqual({ ok: true, version: '0.1.0', dbPath: ':memory:', activeProvider: 'replay' })
  })

  it('lists providers and switches only to one that works', async () => {
    const missing = new ReplayProvider()
    Object.assign(missing, { id: 'missing', label: 'Missing' })
    const { caps } = await missing.probe()
    missing.probe = async () => ({ available: false, binaryVersion: null, caps, note: 'It is not installed.' }) as never
    const other = new ScriptedProvider(replayed)
    const lab = await new HttpLab({ providers: new ProviderRegistry([new ReplayProvider(), missing, other]) }).pair()
    const list = await lab.get('/api/providers', S.ProviderList)
    expect(list.active).toBe('replay')
    expect(list.providers.map((p) => [p.id, p.available])).toEqual([['replay', true], ['missing', false], ['scripted', true]])

    const refused = await lab.post('/api/providers/select', { providerId: 'missing' })
    expect(refused.status).toBe(409)
    expect(S.ErrorBody.parse(await refused.json()).error.message).toBe('It is not installed.')
    expect((await lab.post('/api/providers/select', { providerId: 'nobody' })).status).toBe(404)
    expect((await lab.get('/api/health', S.Health)).activeProvider).toBe('replay')

    expect(await lab.send('/api/providers/select', { providerId: 'scripted' }, S.Selected)).toEqual({ active: 'scripted' })
    expect((await lab.get('/api/brain/overview', S.Overview)).activeProvider).toBe('scripted')
    await (await lab.start('Teach me compilers')).answer('right')
    expect(other.requests).toHaveLength(2)
  })
})

describe('starting again after a crash', () => {
  it('asks the question that was being graded again', async () => {
    const dbPath = join(folder, 'crash.sqlite')
    let hang = false
    const model = new ScriptedProvider((r) => (hang ? new Promise(() => {}) : replayed(r)))
    const stuck = await new HttpLab({ dbPath, model, engine: { assessTimeoutMs: 60_000 } }).pair()
    const student = await stuck.start('Teach me compilers')
    const asked = student.probe!
    hang = true
    void student.answer('right').catch(() => {})
    await expect.poll(() => stuck.daemon.db.prepare("SELECT count(*) AS n FROM submission WHERE status = 'pending'").get()).toEqual({ n: 1 })

    const lab = new HttpLab({ dbPath, start: stuck.now + 1000 })
    await lab.daemon.ready
    const again = loadOpenProbe(lab.daemon.db, student.sessionId)!
    expect(again).toMatchObject({ prompt: asked.prompt, episode: asked.episode })
    expect(again.probeId).not.toBe(asked.probeId)
    await lab.daemon.close()
  })
})

describe('the web app', () => {
  it('is served with its routes falling back to the page', async () => {
    const webDist = join(folder, 'dist')
    mkdirSync(join(webDist, 'assets'), { recursive: true })
    writeFileSync(join(webDist, 'index.html'), '<title>Agorá</title>')
    writeFileSync(join(webDist, 'assets', 'app-1.js'), 'export {}')
    writeFileSync(join(folder, 'outside.txt'), 'private')
    const lab = new HttpLab({ webDist })

    for (const path of ['/', '/index.html', '/symposium', '/atlas/compilers%2Flexing']) {
      const res = await lab.raw(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      expect(res.headers.get('cache-control')).toBe('no-cache')
      expect(await res.text()).toContain('Agorá')
    }
    const script = await lab.raw('/assets/app-1.js')
    expect(script.headers.get('content-type')).toContain('text/javascript')
    expect(script.headers.get('cache-control')).toContain('immutable')
    expect((await lab.raw('/assets/app-2.js')).status).toBe(404)
    expect((await lab.raw('/api/none')).status).toBe(404)
    expect((await lab.raw('/', { method: 'POST' })).status).toBe(404)
    for (const path of ['/..%2foutside.txt', '/assets/..%2f..%2foutside.txt', '/%2e%2e/outside.txt', '/%', '/a%00b.txt'])
      expect(await (await lab.raw(path)).text(), path).not.toContain('private')
  })

  it('is optional', async () => {
    expect((await new HttpLab({ webDist: join(folder, 'nowhere') }).raw('/')).status).toBe(404)
  })
})
