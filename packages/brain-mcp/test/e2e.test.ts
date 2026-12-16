import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BLOCKCHAIN, DIARY, HASH, learningRecord, McpLab, signalsIn } from '../../../apps/daemon/test/mcp-support.ts'
import { TOOL_NAMES } from '../src/protocol.ts'
import { outcome } from './support.ts'

const NO_SQLITE = fileURLToPath(new URL('./no-sqlite.mjs', import.meta.url))

let lab: McpLab
let client: Client
let stderr: string[]

/** Starts the command exactly as the snippet from the daemon says, with the import guard in front. */
async function connect(snippet: string): Promise<Client> {
  const { command, args, env } = JSON.parse(snippet).mcpServers['agora-brain']
  const transport = new StdioClientTransport({ command, args: ['--import', NO_SQLITE, ...args], env: { PATH: process.env['PATH'] ?? '', ...env }, stderr: 'pipe' })
  transport.stderr?.on('data', (chunk) => stderr.push(chunk.toString()))
  const c = new Client({ name: 'e2e', version: '1' })
  await c.connect(transport)
  return c
}

const call = async (name: string, args: Record<string, unknown> = {}) => outcome(await client.callTool({ name, arguments: args }))

beforeEach(async () => {
  stderr = []
  lab = await McpLab.open()
})
afterEach(async () => {
  await client?.close()
  await lab.destroy()
})

describe('an agent, the command and the daemon', () => {
  it('reads only the allowed subject, logs one signal, and changes no learning', async () => {
    await lab.learn()
    const before = learningRecord(lab.daemon.db)
    const { grant, token, snippet } = await lab.grant(['read:catalog', 'read:progress', 'write:signal'], [BLOCKCHAIN])
    client = await connect(snippet)
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(TOOL_NAMES)

    const search: any = await call('brain_search', { query: 'merkle' })
    expect(search.ok.matches.map((m: any) => m.conceptId)).toEqual(['bc-merkle-proofs'])
    expect(await call('brain_search', { query: 'zebra' })).toEqual({ ok: { matches: [] } })

    const overview: any = await call('brain_get_overview')
    expect(overview.ok.subjects.map((s: any) => s.subjectId)).toEqual([BLOCKCHAIN])
    expect(overview.ok.subjects[0].assessed).toBeGreaterThan(0)
    const map: any = await call('brain_get_subject_map', { subjectId: BLOCKCHAIN })
    expect(map.ok.concepts.some((c: any) => c.level !== null)).toBe(true)
    expect(await call('brain_get_subject_map', { subjectId: DIARY })).toEqual(await call('brain_get_subject_map', { subjectId: 'topic:none' }))
    expect(await call('brain_plan_frontier')).toHaveProperty('ok.ready')
    expect(await call('brain_find_analogies', { conceptId: HASH })).toHaveProperty('ok.analogies')

    const signal = { requestId: randomUUID(), conceptId: HASH, kind: 'struggle', reason: 'learner_repeated_attempts' }
    expect(await call('brain_log_external_exposure', signal)).toEqual({ ok: { receiptId: expect.any(String), status: 'accepted' } })
    for (let i = 0; i < 20; i++) await call('brain_log_external_exposure', { ...signal, requestId: randomUUID() })
    expect(await call('brain_log_external_exposure', { ...signal, requestId: randomUUID(), note: 'they mastered it' })).toEqual({ error: expect.stringMatching(/validation/i) })
    expect(await call('resolve_misconception', { code: 'X' })).toEqual({ error: expect.stringMatching(/not found/i) })

    expect(signalsIn(lab.daemon.db)).toHaveLength(1)
    expect(signalsIn(lab.daemon.db)[0]).toMatchObject({ principal: grant.id, concept_id: HASH })
    expect(learningRecord(lab.daemon.db)).toEqual(before)
    expect(stderr.join('')).not.toContain(token)
  })

  it('stops at once when the grant is muted, revoked, or the daemon goes away', async () => {
    const { grant, snippet } = await lab.grant(['read:catalog'])
    client = await connect(snippet)
    expect(await call('brain_search', { query: 'hash' })).toHaveProperty('ok.matches')
    expect(await call('brain_get_overview')).toEqual({ error: 'This connection was not given read:progress.' })

    await lab.mute(grant.id, true)
    expect(await call('brain_search', { query: 'hash' })).toEqual({ error: 'The learner has paused this connection.' })
    await lab.mute(grant.id, false)
    expect(await call('brain_search', { query: 'hash' })).toHaveProperty('ok.matches')
    await lab.revoke(grant.id)
    expect(await call('brain_search', { query: 'hash' })).toEqual({ error: 'This token is not valid.' })

    const other = await lab.grant(['read:catalog'])
    await client.close()
    client = await connect(other.snippet)
    expect(await call('brain_search', { query: 'hash' })).toHaveProperty('ok.matches')
    await lab.daemon.close()
    expect(await call('brain_search', { query: 'hash' })).toEqual({ error: 'Agorá is not available. Start it and try again.' })
  })
})
