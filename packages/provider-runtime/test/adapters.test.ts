import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ClaudeCliProvider,
  CodexAppServerProvider,
  providerEnv,
  runProvider,
  type BoundRequest,
  type ProviderEvent,
  type TutorProvider,
} from '../src/index.ts'

const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url))

let dir: string
let log: string
const open: TutorProvider[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agora-test-'))
  log = join(dir, 'log.jsonl')
})
afterEach(async () => {
  await Promise.all(open.splice(0).map((p) => p.dispose?.()))
  rmSync(dir, { recursive: true, force: true })
})

const env = (mode: string) => ({
  PATH: process.env.PATH,
  HOME: dir,
  USER: mode,
  SHELL: log,
  OPENAI_API_KEY: 'sk-should-not-travel',
  ANTHROPIC_API_KEY: 'sk-should-not-travel',
})
const codex = (mode: string) => {
  const p = new CodexAppServerProvider({ command: [process.execPath, fixture('fake-codex.mjs')], env: env(mode) })
  open.push(p)
  return p
}
const claude = (mode: string) => {
  const p = new ClaudeCliProvider({ command: [process.execPath, fixture('fake-claude.mjs')], env: env(mode) })
  open.push(p)
  return p
}
const request = (o: Partial<BoundRequest> = {}): BoundRequest => ({
  requestId: 'r1',
  attemptId: 'a1',
  policyHash: 'p1',
  instructions: 'Grade the answer.',
  schema: { type: 'object' },
  data: { answer: 'hello "world" ; rm -rf' },
  deadline: Date.now() + 8000,
  ...o,
})
const entries = () =>
  readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, any>)
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function events(p: TutorProvider, r: BoundRequest, signal = new AbortController().signal) {
  const seen: ProviderEvent[] = []
  for await (const e of p.run(await p.open(r.policyHash), r, signal)) seen.push(e)
  return seen
}

describe('provider environment', () => {
  it('leaves API keys behind, so a subscription never turns into metered billing', () => {
    const passed = providerEnv(['CODEX_HOME'], { ...env('ok'), CODEX_HOME: '/x' })
    expect(passed).toMatchObject({ HOME: dir, CODEX_HOME: '/x' })
    expect(Object.keys(passed).filter((k) => /KEY|TOKEN|SECRET/.test(k))).toEqual([])
  })
})

describe('CodexAppServerProvider', () => {
  it('reports a missing binary without throwing', async () => {
    const p = new CodexAppServerProvider({ env: { PATH: dir } })
    expect(await p.probe()).toMatchObject({ available: false, note: expect.stringContaining('not installed') })
    expect(await runProvider(p, request())).toMatchObject({ ok: false })
  })

  it.each([
    ['signed-out', 'signed out'],
    ['no-app-server', 'app-server'],
  ])('reports %s as unavailable', async (mode, note) => {
    expect(await codex(mode).probe()).toMatchObject({
      available: false,
      binaryVersion: '9.9.9',
      note: expect.stringContaining(note),
    })
  })

  it('declares that tool isolation and full instruction control are not guaranteed', async () => {
    expect(await codex('ok').probe()).toMatchObject({
      available: true,
      caps: { toolIsolation: false, instructions: 'append', structured: 'schema' },
    })
  })

  it('returns the structured result and ignores output from another thread', async () => {
    const result = await runProvider(codex('ok'), request())
    expect(result).toEqual({
      ok: true,
      value: { echo: request().data, schema: { type: 'object' } },
      usage: { inputTokens: 12, outputTokens: 3 },
    })
  })

  it('isolates each attempt: empty directory, read-only, MCP off, new throwaway thread, one warm process', async () => {
    const p = codex('ok')
    await runProvider(p, request())
    await runProvider(p, request({ attemptId: 'a2' }))
    const seen = entries()
    const started = seen.filter((e) => e.started)
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ files: [] })
    expect(started[0]!.cwd).toContain('agora-provider-')
    expect(started[0]!.env.join()).not.toMatch(/API_KEY/)
    const threads = seen.filter((e) => e.method === 'thread/start')
    expect(threads).toHaveLength(2)
    expect(threads[0]!.params).toMatchObject({
      sandbox: 'read-only',
      approvalPolicy: 'never',
      ephemeral: true,
      baseInstructions: 'Grade the answer.',
      config: { 'mcp_servers.mail.enabled': false, 'mcp_servers.notes.enabled': false, 'features.shell_tool': false },
    })
    const turns = seen.filter((e) => e.method === 'turn/start')
    expect(turns.map((t) => t.params.threadId)).toEqual(['thread-1', 'thread-2'])
    await p.dispose()
    expect(isAlive(started[0]!.started)).toBe(false)
    expect(existsSync(started[0]!.cwd)).toBe(false)
  })

  it.each(['tool', 'tool-at-once', 'approval'])('denies a %s request and fails the attempt', async (mode) => {
    const seen = await events(codex(mode), request())
    expect(seen.map((e) => e.type)).toContain('deniedTool')
    expect(seen.at(-1)).toMatchObject({ type: 'terminal', status: 'failed' })
    expect(seen.some((e) => e.type === 'result')).toBe(false)
    if (mode === 'approval') expect(entries().find((e) => e.method === 'reply')).toMatchObject({ error: { code: -32601 } })
    expect(entries().some((e) => e.method === 'turn/interrupt')).toBe(true)
  })

  it.each([
    ['crash', 'crash'],
    ['garbage', 'crash'],
    ['quota', 'quota'],
    ['prose', 'malformed'],
    ['open-sandbox', 'crash'],
  ])('classifies %s as %s', async (mode, code) => {
    expect(await runProvider(codex(mode), request())).toMatchObject({ ok: false, code })
  })

  it('starts a new process after a crash', async () => {
    const p = codex('crash')
    await runProvider(p, request())
    await runProvider(p, request({ attemptId: 'a2' }))
    expect(entries().filter((e) => e.started)).toHaveLength(2)
  })

  it('stops at the deadline and interrupts the turn', async () => {
    const before = Date.now()
    const result = await runProvider(codex('hang'), request({ deadline: Date.now() + 400 }))
    expect(result).toMatchObject({ ok: false, code: 'timeout' })
    expect(Date.now() - before).toBeLessThan(1500)
    await expect.poll(() => entries().some((e) => e.method === 'turn/interrupt')).toBe(true)
  })

  it('kills a process that ignores the interrupt', async () => {
    await runProvider(codex('stuck'), request({ deadline: Date.now() + 400 }))
    const { started } = entries().find((e) => e.started)!
    await expect.poll(() => isAlive(started), { timeout: 5000 }).toBe(false)
  })
})

describe('ClaudeCliProvider', () => {
  it('reports a missing or signed-out binary without throwing', async () => {
    const p = new ClaudeCliProvider({ env: { PATH: dir } })
    expect(await p.probe()).toMatchObject({ available: false, note: expect.stringContaining('not installed') })
    expect(await runProvider(p, request())).toMatchObject({ ok: false, code: 'unavailable' })
    expect(await claude('signed-out').probe()).toMatchObject({ available: false, note: expect.stringContaining('signed out') })
  })

  it('sends the learner text on stdin and returns the schema-checked output', async () => {
    const p = claude('ok')
    expect(await p.probe()).toMatchObject({ available: true, binaryVersion: '9.9.9', caps: { toolIsolation: true } })
    expect(await runProvider(p, request())).toEqual({
      ok: true,
      value: { echo: request().data },
      usage: { inputTokens: 12, outputTokens: 5 },
    })
    const [call] = entries()
    const { args } = call!
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', '--safe-mode', '--no-session-persistence']))
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json')
    expect(args[args.indexOf('--json-schema') + 1]).toBe('{"type":"object"}')
    expect(args.join(' ')).not.toContain('rm -rf')
    expect(call).toMatchObject({ files: [] })
    expect(call!.env.join()).not.toMatch(/API_KEY/)
    expect(existsSync(call!.cwd)).toBe(false)
  })

  it.each([
    ['tools', 'denied_tool'],
    ['crash', 'crash'],
    ['garbage', 'malformed'],
    ['login', 'unauthenticated'],
    ['prose', 'malformed'],
  ])('classifies %s as %s', async (mode, code) => {
    expect(await runProvider(claude(mode), request())).toMatchObject({ ok: false, code })
  })

  it('reaps the process when the learner cancels', async () => {
    const stop = new AbortController()
    const running = runProvider(claude('hang'), request(), stop.signal)
    await expect.poll(() => existsSync(log)).toBe(true)
    stop.abort()
    expect(await running).toMatchObject({ ok: false, code: 'cancelled' })
    await expect.poll(() => isAlive(entries()[0]!.pid), { timeout: 5000 }).toBe(false)
  })
})

/** Spends a little of the signed-in account, so it runs only when asked: AGORA_LIVE_PROVIDERS=codex,claude */
const live = (process.env.AGORA_LIVE_PROVIDERS ?? '').split(',')
describe.skipIf(live[0] === '')('live providers', () => {
  it.each([new CodexAppServerProvider(), new ClaudeCliProvider()].filter((p) => live.includes(p.id)))(
    '$id returns structured output',
    { timeout: 60_000 },
    async (p) => {
      open.push(p)
      expect(await p.probe()).toMatchObject({ available: true })
      const result = await runProvider(
        p,
        request({
          instructions: 'Return the sum of the two numbers.',
          data: { a: 19, b: 23 },
          schema: { type: 'object', properties: { sum: { type: 'integer' } }, required: ['sum'], additionalProperties: false },
          deadline: Date.now() + 50_000,
        }),
      )
      expect(result).toMatchObject({ ok: true, value: { sum: 42 } })
    },
  )
})
