import { describe, expect, it } from 'vitest'
import { ProviderRegistry, ReplayProvider } from '@agora/provider-runtime'
import { OPERATIONS } from '../src/openapi.ts'
import * as S from '../src/schemas.ts'
import { cookieOf, HttpLab, SECRET } from './support.ts'

const guarded = OPERATIONS.filter((o) => o.guarded).map((o) => [o.method.toUpperCase(), o.path.replace(/\{\w+\}/g, 'x')] as const)

const codeOf = async (res: Response) => S.ErrorBody.parse(await res.json()).error.code

describe('Host and Origin', () => {
  const lab = new HttpLab()

  it.each(['evil.example', 'evil.example:4190', '127.0.0.1.evil.example', 'localhost.evil.example', '192.168.0.4:4190', '0.0.0.0:4190', 'a@localhost', ''])(
    'refuses the Host "%s"', async (Host) => {
      const res = await lab.raw('/api/health', { headers: { Host } })
      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('bad_host')
    })

  it.each(['127.0.0.1:4190', 'localhost:4190', 'localhost:5173', 'localhost'])('accepts the Host "%s"', async (Host) => {
    expect((await lab.raw('/api/health', { headers: { Host } })).status).toBe(200)
  })

  it.each(['https://evil.example', 'null', 'http://localhost.evil.example', 'http://127.0.0.1@evil.example', 'file://'])(
    'refuses the Origin "%s", even with a valid session', async (Origin) => {
      await lab.pair()
      const res = await lab.raw('/api/providers/select', { method: 'POST', headers: { ...lab.headers(), Origin }, body: '{"providerId":"replay"}' })
      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('bad_origin')
    })

  it.each(['http://127.0.0.1:4190', 'http://localhost:5173'])('accepts the Origin "%s"', async (Origin) => {
    await lab.pair()
    const res = await lab.raw('/api/providers/select', { method: 'POST', headers: { ...lab.headers(), Origin }, body: '{"providerId":"replay"}' })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('pairing', () => {
  it('reports whether this browser is paired', async () => {
    const lab = new HttpLab()
    expect(await lab.get('/api/auth/status', S.AuthStatus)).toEqual({ authenticated: false, pairingRequired: true, csrfToken: null })
    await lab.pair()
    expect(await lab.get('/api/auth/status', S.AuthStatus)).toEqual({ authenticated: true, pairingRequired: false, csrfToken: lab.csrf })
  })

  it('sets a cookie that scripts and other sites cannot use', async () => {
    const res = await new HttpLab().raw('/api/auth/pair', { method: 'POST', body: JSON.stringify({ secret: SECRET }) })
    const cookie = res.headers.get('set-cookie')!
    expect(cookie).toMatch(/^agora_session=/)
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/']) expect(cookie).toContain(part)
  })

  it('refuses a wrong secret, and stops listening after ten in a minute', async () => {
    const lab = new HttpLab()
    const attempt = (secret: string) => lab.raw('/api/auth/pair', { method: 'POST', body: JSON.stringify({ secret }) })
    for (let i = 0; i < 10; i++) {
      const res = await attempt(`guess-${i}`)
      expect(res.status).toBe(401)
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(await codeOf(res)).toBe('bad_secret')
    }
    expect((await attempt(SECRET)).status).toBe(429)
    lab.now += 61_000
    expect((await attempt(SECRET)).status).toBe(200)
  })

  it('makes single-use secrets when none is configured', async () => {
    const shown: string[] = []
    const lab = new HttpLab({ pairingSecret: undefined, onPairingSecret: (s) => shown.push(s) })
    const attempt = () => lab.raw('/api/auth/pair', { method: 'POST', body: JSON.stringify({ secret: shown[0] }) })
    expect(shown).toEqual([lab.daemon.pairingSecret])
    expect((await attempt()).status).toBe(200)
    expect((await attempt()).status).toBe(401)
    expect(shown).toHaveLength(2)
    expect(shown[1]).toBe(lab.daemon.pairingSecret)
  })

  it('pairs by itself only when that is switched on', async () => {
    const off = await new HttpLab().raw('/api/auth/bootstrap', { method: 'POST' })
    expect(off.status).toBe(403)
    expect(off.headers.get('set-cookie')).toBeNull()

    const lab = new HttpLab({ devAutoPair: true })
    expect((await lab.get('/api/auth/status', S.AuthStatus)).pairingRequired).toBe(false)
    const on = await lab.raw('/api/auth/bootstrap', { method: 'POST' })
    expect(on.status).toBe(200)
    lab.cookie = cookieOf(on)
    lab.csrf = S.AuthGrant.parse(await on.json()).csrfToken
    expect((await lab.post('/api/providers/select', { providerId: 'replay' })).status).toBe(200)
  })
})

describe('changes', () => {
  it.each(guarded)('%s %s needs the cookie and its CSRF token', async (method, path) => {
    const lab = await new HttpLab().pair()
    const other = await new HttpLab().pair()
    const send = (headers: Record<string, string>) => lab.raw(path, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) })
    const { Cookie, 'X-Agora-CSRF': csrf } = lab.headers() as { Cookie: string; 'X-Agora-CSRF': string }

    const anonymous = await send({})
    expect(anonymous.status).toBe(401)
    expect(await codeOf(anonymous)).toBe('not_paired')
    expect((await send({ 'X-Agora-CSRF': csrf })).status).toBe(401)
    for (const wrong of [{ Cookie }, { Cookie, 'X-Agora-CSRF': '' }, { Cookie, 'X-Agora-CSRF': `${csrf}x` }, { Cookie, 'X-Agora-CSRF': other.csrf }]) {
      const res = await send(wrong as Record<string, string>)
      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('bad_csrf')
    }
    expect((await send({ Cookie: other.cookie, 'X-Agora-CSRF': other.csrf })).status).toBe(401)
    // With both, the request gets as far as its body, or as the thing it would delete.
    const res = await send({ Cookie, 'X-Agora-CSRF': csrf })
    expect([res.status, await codeOf(res)]).toEqual(method === 'POST' ? [400, 'invalid_request'] : [404, 'not_found'])
  })

  it('refuses a forged or expired cookie', async () => {
    const lab = await new HttpLab().pair()
    const [head, signature] = [lab.cookie.slice(0, lab.cookie.lastIndexOf('.')), lab.cookie.slice(lab.cookie.lastIndexOf('.') + 1)]
    const good = lab.cookie
    for (const cookie of [`${head}.${signature.split('').reverse().join('')}`, `${head}x.${signature}`, head, 'agora_session=']) {
      lab.cookie = cookie
      expect((await lab.get('/api/auth/status', S.AuthStatus)).authenticated).toBe(false)
    }
    lab.cookie = good
    lab.now += 31 * 86_400_000
    expect((await lab.post('/api/providers/select', { providerId: 'replay' })).status).toBe(401)
  })
})

describe('malformed requests', () => {
  it('explains what is wrong and changes nothing', async () => {
    const lab = await new HttpLab().pair()
    const send = (body: string) => lab.raw('/api/inquiries', { method: 'POST', headers: lab.headers(), body })
    for (const body of ['', '{', '[]', '{"message":"x"}', '{"requestId":"a","message":""}', '{"requestId":"a","message":"x","level":9}']) {
      const res = await send(body)
      expect(res.status, body).toBe(400)
      expect(await codeOf(res)).toBe('invalid_request')
    }
    expect((await send(JSON.stringify({ requestId: 'a', message: 'x'.repeat(300_000) }))).status).toBe(413)
    expect(await lab.get('/api/sessions', S.SessionList)).toEqual({ sessions: [] })
  })

  it('answers unknown addresses and methods in JSON', async () => {
    const lab = await new HttpLab().pair()
    for (const [path, method] of [['/api/nothing', 'GET'], ['/api/health', 'DELETE'], ['/elsewhere', 'GET'], ['/api/sessions/none', 'GET'], ['/api/sessions/none/events', 'GET'], ['/api/brain/concepts/none', 'GET'], ['/api/brain/atlas?goalId=none', 'GET']] as const) {
      const res = await lab.raw(path, { method, headers: lab.headers() })
      expect(res.status, path).toBe(404)
      expect(await codeOf(res)).toBe('not_found')
    }
  })

  it('keeps unexpected errors out of the response', async () => {
    const seen: unknown[] = []
    const broken = new ProviderRegistry([new ReplayProvider()])
    broken.list = () => Promise.reject(new Error('private detail'))
    const lab = new HttpLab({ providers: broken, onError: (e) => seen.push(e) })
    const res = await lab.raw('/api/providers')
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('private detail')
    expect(seen).toHaveLength(1)
  })
})
