import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BridgeClient, BridgeError } from '../src/client.ts'
import { CLI_PATH, TOOL_NAMES, TOOLS } from '../src/protocol.ts'
import { failure, FakeDaemon, outcome } from './support.ts'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const NO_SQLITE = fileURLToPath(new URL('./no-sqlite.mjs', import.meta.url))
const TOKEN = 'agora_mcp_s3cr3t-do-not-print'
const PRIVILEGED = [
  'brain_record_check', 'record_check', 'void', 'edit_graph', 'resolve_misconception', 'brain_resolve_misconception', 'diagnose',
  'create_goal', 'issue_probe', 'set_policy', 'sql', 'execute', 'brain_sql', 'read_private_answers',
]
const exposure = (o: Record<string, unknown> = {}) => ({
  requestId: randomUUID(),
  conceptId: 'bc-hash-commitments',
  kind: 'exposure',
  reason: 'learner_read_explanation',
  ...o,
})

let daemon: FakeDaemon
beforeEach(async () => {
  daemon = await new FakeDaemon().listen()
})
afterEach(() => daemon.destroy())

describe('what the shim offers', () => {
  it('lists exactly the six approved tools, and marks only the signal as a write', async () => {
    const client = await daemon.connect()
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual([
      'brain_search', 'brain_get_overview', 'brain_get_subject_map', 'brain_plan_frontier', 'brain_find_analogies', 'brain_log_external_exposure',
    ])
    expect(tools.map((t) => t.name)).toEqual(TOOL_NAMES)
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false)
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: tool.name !== 'brain_log_external_exposure', destructiveHint: false })
    }
    // No prompts or resources: there is nothing to read here except through the six tools.
    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true } })
  })

  it.each(PRIVILEGED)('has no %s and never asks the daemon about it', async (name) => {
    const client = await daemon.connect()
    const result = await client.callTool({ name, arguments: { code: 'X', level: 5 } }).then(outcome, (e: Error) => ({ error: e.message }))
    expect(result).toEqual({ error: expect.stringMatching(/not found/i) })
    expect(daemon.seen).toEqual([])
  })

  it.each([
    ['an unknown key', exposure({ note: 'mastered it' })],
    ['a level', exposure({ level: 5 })],
    ['mastery', exposure({ mastery: 1 })],
    ['code', exposure({ code: 'rm -rf /' })],
    ['a link', exposure({ url: 'https://example.com' })],
    ['another kind', exposure({ kind: 'mastered' })],
    ['a reason in free text', exposure({ reason: 'the build failed' })],
    ['both a concept and a label', exposure({ topicLabel: 'hashes' })],
    ['a label over 80 characters', exposure({ conceptId: undefined, topicLabel: 'x'.repeat(81) })],
    ['a request id that is not a UUID', exposure({ requestId: 'retry-1' })],
  ])('refuses a signal with %s before it leaves the shim', async (_, args) => {
    const client = await daemon.connect()
    expect(outcome(await client.callTool({ name: 'brain_log_external_exposure', arguments: args }))).toEqual({ error: expect.stringMatching(/validation/i) })
    expect(daemon.seen).toEqual([])
  })

  it.each([
    ['brain_search', { query: 'hash', limit: 11 }],
    ['brain_search', { query: 'hash', table: 'evidence_event' }],
    ['brain_search', { query: 'x'.repeat(101) }],
    ['brain_get_overview', { subjectId: 'topic:diary' }],
    ['brain_get_subject_map', {}],
    ['brain_find_analogies', { conceptId: 'bc-hash-commitments', depth: 9 }],
  ])('refuses %s with %j before it leaves the shim', async (name, args) => {
    const client = await daemon.connect()
    expect(outcome(await client.callTool({ name, arguments: args }))).toEqual({ error: expect.stringMatching(/validation/i) })
    expect(daemon.seen).toEqual([])
  })
})

describe('talking to the daemon', () => {
  it('sends the token, the method and the arguments, and returns only the checked result', async () => {
    daemon.answer = (r) => ({ jsonrpc: '2.0', id: r.id, result: { receiptId: 'receipt_1', status: 'accepted' } })
    const client = await daemon.connect(TOKEN)
    const args = exposure()
    expect(outcome(await client.callTool({ name: 'brain_log_external_exposure', arguments: args }))).toEqual({ ok: { receiptId: 'receipt_1', status: 'accepted' } })
    expect(daemon.seen).toEqual([{ jsonrpc: '2.0', id: expect.any(String), token: TOKEN, method: 'brain_log_external_exposure', params: args }])
  })

  it('reports what the daemon refused, and nothing else', async () => {
    for (const reason of ['unauthorized', 'forbidden', 'rate_limited', 'not_found', 'method_not_found']) {
      daemon.answer = (r) => failure(r.id, reason)
      const client = await daemon.connect()
      expect(outcome(await client.callTool({ name: 'brain_get_overview', arguments: {} }))).toEqual({ error: `refused: ${reason}` })
    }
  })

  it.each([
    ['a reply that is not JSON', () => 'hello\n'],
    ['a reply to another request', () => ({ jsonrpc: '2.0', id: 'other', result: { matches: [] } })],
    ['a reply of an unknown shape', (r: any) => ({ jsonrpc: '2.0', id: r.id, result: { matches: [], transcript: 'secret' } })],
    ['more than ten matches', (r: any) => ({ jsonrpc: '2.0', id: r.id, result: { matches: Array.from({ length: 11 }, (_, i) => ({ conceptId: `c${i}`, title: 't', aliases: [] })) } })],
    ['a reply that is too large', (r: any) => `{"jsonrpc":"2.0","id":"${r.id}","result":"${'x'.repeat(5 * 1024 * 1024)}"}\n`],
    ['no reply in time', () => undefined],
  ])('fails closed on %s', async (_, answer) => {
    daemon.answer = answer
    const bridge = new BridgeClient({ socketPath: daemon.socketPath, token: TOKEN, timeoutMs: 300 })
    const error = await bridge.call('brain_search', { query: 'hash' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BridgeError)
    expect((error as BridgeError).reason).toBe('unavailable')
    expect((error as BridgeError).message).not.toContain('secret')
  })
})

describe('failing closed', () => {
  it('fails every tool when nothing listens, and keeps no queue for later', async () => {
    const client = await daemon.connect()
    await daemon.close()
    for (const name of TOOL_NAMES) {
      const args = name === 'brain_log_external_exposure' ? exposure() : name === 'brain_search' ? { query: 'hash' } : name === 'brain_get_subject_map' ? { subjectId: 'topic:blockchain' } : name === 'brain_find_analogies' ? { conceptId: 'bc-hash-commitments' } : {}
      expect(outcome(await client.callTool({ name, arguments: args })), name).toEqual({ error: 'Agorá is not available. Start it and try again.' })
    }
    await daemon.listen()
    await new Promise((r) => setTimeout(r, 50))
    expect(daemon.seen).toEqual([])
  })

  it('does not hand its token to a socket that others can open', async () => {
    await daemon.close()
    await daemon.listen(0o666)
    const client = await daemon.connect(TOKEN)
    expect(outcome(await client.callTool({ name: 'brain_get_overview', arguments: {} }))).toEqual({ error: 'Agorá is not available. Its socket is not private to this user.' })
    expect(daemon.seen).toEqual([])
  })

  it('does not take a plain file for the daemon', async () => {
    await daemon.close()
    writeFileSync(daemon.socketPath, 'not a socket', { mode: 0o600 })
    const error = await new BridgeClient({ socketPath: daemon.socketPath, token: TOKEN }).call('brain_get_overview', {}).catch((e: BridgeError) => e)
    expect(error).toMatchObject({ reason: 'unavailable', message: 'Agorá is not available. Its socket is not private to this user.' })
  })
})

describe('the command', () => {
  const env = (o: Record<string, string>) => ({ PATH: process.env['PATH'] ?? '', ...o })

  it('speaks MCP on standard output only, fails closed without a daemon, and never prints the token', async () => {
    await daemon.close()
    const stderr: string[] = []
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', NO_SQLITE, CLI_PATH],
      env: env({ AGORA_MCP_SOCKET: daemon.socketPath, AGORA_MCP_TOKEN: TOKEN }),
      stderr: 'pipe',
    })
    transport.stderr?.on('data', (chunk) => stderr.push(chunk.toString()))
    const client = new Client({ name: 'test', version: '1' })
    // A stray line on standard output would break the client here.
    await client.connect(transport)
    expect(client.getServerVersion()).toEqual({ name: 'agora-brain', version: '0.1.0' })
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(TOOL_NAMES)
    expect(outcome(await client.callTool({ name: 'brain_search', arguments: { query: 'hash' } }))).toEqual({ error: 'Agorá is not available. Start it and try again.' })
    expect(outcome(await client.callTool({ name: 'resolve_misconception', arguments: {} }))).toEqual({ error: expect.stringMatching(/not found/i) })
    await client.close()
    expect(stderr.join('')).not.toContain(TOKEN)
  })

  it('stops with a message, and without the token, when it is not configured', () => {
    for (const vars of [{}, { AGORA_MCP_SOCKET: daemon.socketPath }, { AGORA_MCP_TOKEN: TOKEN }] as Record<string, string>[]) {
      const run = spawnSync(process.execPath, ['--import', NO_SQLITE, CLI_PATH], { env: env(vars), input: '', encoding: 'utf8' })
      expect(run.status).toBe(1)
      expect(run.stdout).toBe('')
      expect(run.stderr).toContain('Set AGORA_MCP_SOCKET and AGORA_MCP_TOKEN')
      expect(run.stderr).not.toContain(TOKEN)
    }
  })

  it('ignores a bad message and keeps the token out of its diagnostics', () => {
    const run = spawnSync(process.execPath, ['--import', NO_SQLITE, CLI_PATH], {
      env: env({ AGORA_MCP_SOCKET: daemon.socketPath, AGORA_MCP_TOKEN: TOKEN }),
      input: `not json ${TOKEN}\n{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n`,
      encoding: 'utf8',
    })
    expect(run.status).toBe(0)
    expect(run.stdout.trim().split('\n').map((l) => JSON.parse(l).jsonrpc)).toEqual(['2.0'])
    expect(run.stderr).not.toContain(TOKEN)
  })

  it('the import guard stops a process that reaches for SQLite', () => {
    const run = spawnSync(process.execPath, ['--import', NO_SQLITE, '-e', "await import('node:sqlite')", '--input-type=module'], { encoding: 'utf8' })
    expect(run.status).toBe(97)
  })
})

describe('the package', () => {
  it('imports nothing that can open the database', () => {
    const pkg = JSON.parse(readFileSync(join(SRC, '../package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies)).toEqual(['@agora/contracts', '@modelcontextprotocol/sdk', 'zod'])
    for (const file of readdirSync(SRC)) {
      const imports = [...readFileSync(join(SRC, file), 'utf8').matchAll(/from '([^']+)'/g)].map(([, s]) => s!)
      for (const specifier of imports) expect(specifier, file).toMatch(/^(node:(crypto|fs|net|url)|\.\/[\w-]+\.ts|zod|@agora\/contracts|@modelcontextprotocol\/sdk\/server\/(mcp|stdio)\.js)$/)
    }
  })

  it('describes every tool with the scope the daemon checks', () => {
    expect(Object.fromEntries(TOOL_NAMES.map((n) => [n, TOOLS[n].scope]))).toEqual({
      brain_search: 'read:catalog',
      brain_get_overview: 'read:progress',
      brain_get_subject_map: 'read:progress',
      brain_plan_frontier: 'read:progress',
      brain_find_analogies: 'read:progress',
      brain_log_external_exposure: 'write:signal',
    })
  })
})
