import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_REQUEST_BYTES, TOOL_NAMES, TOOLS } from '@agora/brain-mcp/protocol'
import { READS_PER_MINUTE } from '../src/mcp-bridge.ts'
import * as S from '../src/schemas.ts'
import { ALL_SCOPES, BLOCKCHAIN, DIARY, HASH, learningRecord, McpLab, rpc, signal, signalsIn, Wire } from './mcp-support.ts'
import { HttpLab } from './support.ts'

const MINUTE = 60_000
const DAY = 86_400_000
const PRIVILEGED = [
  'brain_record_check', 'record_check', 'void', 'void_evidence', 'edit_graph', 'resolve_misconception', 'diagnose', 'create_goal', 'issue_probe',
  'attach_stage_action', 'set_policy', 'read_private_answers', 'sql', 'execute', 'import', 'tools/call', 'constructor', '__proto__', 'toString',
]

let lab: McpLab
beforeEach(async () => {
  lab = await McpLab.open()
})
afterEach(() => lab.destroy())

const list = () => lab.get('/api/mcp/grants', S.GrantList)
const errorOf = async (res: Response) => [res.status, S.ErrorBody.parse(await res.json()).error.code]

describe('managing connections', () => {
  it('shows a token once and keeps only its hash, in a private file', async () => {
    const { grant, token, snippet } = await lab.grant(['write:signal', 'read:progress'], ['blockchain'])
    expect(grant).toEqual({
      id: grant.id, label: 'Claude Code', scopes: ['read:progress', 'write:signal'], allowedSubjects: [BLOCKCHAIN],
      muted: false, createdAt: lab.now, revokedAt: null, lastUsedAt: null,
    })
    expect(token).toMatch(/^agora_mcp_[\w-]{43}$/)

    const path = join(lab.folder, 'brain.sqlite.mcp-grants.json')
    const hash = createHash('sha256').update(token).digest('hex')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toContain(hash)
    expect(readFileSync(path, 'utf8')).not.toContain(token)
    const shown = await (await lab.raw('/api/mcp/grants')).text()
    expect(JSON.parse(shown)).toEqual({ socketPath: lab.socketPath, grants: [grant] })
    for (const secret of [token, hash, 'tokenHash']) expect(shown).not.toContain(secret)

    const { command, args, env } = JSON.parse(snippet).mcpServers['agora-brain']
    expect(env).toEqual({ AGORA_MCP_SOCKET: lab.socketPath, AGORA_MCP_TOKEN: token })
    expect(existsSync(command)).toBe(true)
    expect(existsSync(args[0])).toBe(true)
  })

  it.each([
    ['no label', { scopes: ['read:catalog'] }],
    ['a label with control characters', { label: 'a\u001b[2J', scopes: ['read:catalog'] }],
    ['no scope', { label: 'x', scopes: [] }],
    ['a scope that does not exist', { label: 'x', scopes: ['write:checks'] }],
    ['progress without naming the subjects', { label: 'x', scopes: ['read:progress'] }],
    ['a subject that does not exist', { label: 'x', scopes: ['read:progress'], allowedSubjects: ['topic:typo'] }],
    ['an empty list of subjects', { label: 'x', scopes: ['read:progress'], allowedSubjects: [] }],
    ['unknown fields', { label: 'x', scopes: ['read:catalog'], token: 'mine' }],
  ])('refuses %s', async (_, body) => {
    expect(await errorOf(await lab.post('/api/mcp/grants', body))).toEqual([400, 'invalid_request'])
    expect((await list()).grants).toEqual([])
  })

  it('answers 404 for a connection that does not exist and 409 for changing a revoked one', async () => {
    const { grant } = await lab.grant()
    expect(await errorOf(await lab.revoke('grant_none'))).toEqual([404, 'not_found'])
    expect(await errorOf(await lab.post('/api/mcp/grants/grant_none/mute', { muted: true }))).toEqual([404, 'not_found'])
    expect((await lab.revoke(grant.id)).status).toBe(200)
    const revokedAt = lab.now
    lab.now += MINUTE
    expect(S.GrantChanged.parse(await (await lab.revoke(grant.id)).json()).grant.revokedAt).toBe(revokedAt)
    expect(await errorOf(await lab.post(`/api/mcp/grants/${grant.id}/mute`, { muted: false }))).toEqual([409, 'conflict'])
  })

  it('remembers grants, revocations and last use after a restart', async () => {
    const [kept, revoked] = [await lab.grant(), await lab.grant()]
    await kept.call('brain_get_overview')
    lab.now += 1000
    await kept.call('brain_get_overview')
    await lab.revoke(revoked.grant.id)
    const usedAt = lab.now
    await lab.daemon.close()
    expect(existsSync(lab.socketPath)).toBe(false)

    const { folder } = lab
    lab = await McpLab.open({ folder, start: usedAt + DAY })
    expect((await list()).grants.map((g) => [g.id, g.revokedAt, g.lastUsedAt])).toEqual([[kept.grant.id, null, usedAt], [revoked.grant.id, usedAt, null]])
    expect(await kept.call('brain_search', { query: 'merkle' })).toHaveProperty('matches')
    expect(await revoked.call('brain_search', { query: 'merkle' })).toEqual({ refused: 'unauthorized' })
  })
})

describe('the socket', () => {
  it('is private to this user', () => {
    expect(statSync(lab.socketPath).isSocket()).toBe(true)
    expect(statSync(lab.socketPath).mode & 0o777).toBe(0o600)
  })

  it('does not exist for a database in memory, unless a path is given', async () => {
    const memory = new HttpLab()
    await memory.daemon.ready
    expect(await memory.get('/api/mcp/grants', S.GrantList)).toEqual({ socketPath: null, grants: [] })
    const mcpSocket = join(lab.folder, 'other', 'mcp.sock')
    const chosen = await new HttpLab({ mcpSocket }).pair()
    await chosen.daemon.ready
    expect((await chosen.get('/api/mcp/grants', S.GrantList)).socketPath).toBe(mcpSocket)
    const { token } = await chosen.send('/api/mcp/grants', { label: 'x', scopes: ['read:catalog'] }, S.GrantCreated)
    expect((await rpc(mcpSocket, token, 'brain_search', { query: 'merkle' })).matches).toHaveLength(1)
    await chosen.daemon.close()
  })

  it('replaces one left by a crash, but never a running daemon\'s or another file', async () => {
    const failures: string[] = []
    const open = async (mcpSocket: string) => {
      const other = new HttpLab({ mcpSocket, onError: (e) => failures.push((e as Error).message) })
      await other.daemon.ready
      return other.daemon
    }
    const second = await open(lab.socketPath)
    expect(second.mcpSocket).toBeNull()
    await second.close()
    expect(failures).toEqual([expect.stringContaining('another daemon')])
    expect((await (await lab.grant()).call('brain_search', { query: 'merkle' })).matches).toHaveLength(1)

    const file = join(lab.folder, 'notes.txt')
    writeFileSync(file, 'mine')
    expect((await open(file)).mcpSocket).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe('mine')
    expect((await open(join(lab.folder, 'x'.repeat(120)))).mcpSocket).toBeNull()
    expect(failures).toHaveLength(3)

    // A process that was killed leaves its socket behind.
    const stale = join(lab.folder, 'stale.sock')
    const { spawnSync } = await import('node:child_process')
    spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(stale)}, () => process.kill(process.pid, 'SIGKILL'))`])
    expect(existsSync(stale)).toBe(true)
    const daemon = await open(stale)
    expect(daemon.mcpSocket).toBe(stale)
    await daemon.close()
  })

  it('answers several requests on one line each, however the bytes arrive', async () => {
    const { token } = await lab.grant()
    const line = (id: number) => JSON.stringify({ jsonrpc: '2.0', id, token, method: 'brain_search', params: { query: 'árvore de Merkle' } })
    const bytes = Buffer.from(`${line(1)}\n${line(2)}\n${line(3)}\n`)
    const wire = new Wire(lab.socketPath)
    for (let i = 0; i < bytes.length; i += 97) {
      wire.write(bytes.subarray(i, i + 97))
      await new Promise((r) => setImmediate(r))
    }
    expect([await wire.next(), await wire.next(), await wire.next()].map((r) => r.id)).toEqual([1, 2, 3])
    wire.socket.destroy()
  })

  it.each([
    ['something that is not JSON', 'GET / HTTP/1.1\r\n', 'parse_error'],
    ['a batch', '[]\n', 'invalid_request'],
    ['no token', '{"jsonrpc":"2.0","id":1,"method":"brain_search"}\n', 'invalid_request'],
    ['a self-reported identity', '{"jsonrpc":"2.0","id":1,"token":"x","method":"brain_search","principal":"learner"}\n', 'invalid_request'],
    ['a line that is too long', `${'x'.repeat(MAX_REQUEST_BYTES + 1)}\n`, 'invalid_request'],
    ['a line that never ends', 'x'.repeat(MAX_REQUEST_BYTES * 4), 'invalid_request'],
  ])('hangs up on %s', async (_, text, reason) => {
    const wire = new Wire(lab.socketPath)
    wire.write(text)
    expect(await wire.next()).toMatchObject({ id: null, error: { data: { reason } } })
    await wire.closed
  })
})

describe('authentication', () => {
  it('accepts only the token itself', async () => {
    const { token, grant } = await lab.grant()
    for (const wrong of ['', 'x', grant.id, createHash('sha256').update(token).digest('hex'), token.slice(0, -1), `${token}x`, token.toUpperCase()])
      expect(await rpc(lab.socketPath, wrong, 'brain_get_overview'), wrong).toEqual({ refused: 'unauthorized' })
    expect(await rpc(lab.socketPath, token, 'brain_get_overview')).toHaveProperty('subjects')
    expect(await rpc(lab.socketPath, 'x', 'resolve_misconception')).toEqual({ refused: 'unauthorized' })
  })

  it('applies mute and revocation to the next request of an open connection', async () => {
    const { grant, token } = await lab.grant()
    const other = await lab.grant()
    let wire = new Wire(lab.socketPath)
    expect(await wire.call(token, 'brain_get_overview')).toHaveProperty('result')
    await lab.mute(grant.id, true)
    expect(await wire.call(token, 'brain_log_external_exposure', signal())).toMatchObject({ error: { data: { reason: 'unauthorized' } } })
    await wire.closed
    expect(signalsIn(lab.daemon.db)).toEqual([])

    await lab.mute(grant.id, false)
    wire = new Wire(lab.socketPath)
    expect(await wire.call(token, 'brain_get_overview')).toHaveProperty('result')
    await lab.revoke(grant.id)
    for (const name of TOOL_NAMES) expect(await rpc(lab.socketPath, token, name, signal())).toEqual({ refused: 'unauthorized' })
    expect(await wire.call(token, 'brain_log_external_exposure', signal())).toMatchObject({ error: { data: { reason: 'unauthorized' } } })
    await wire.closed
    expect(signalsIn(lab.daemon.db)).toEqual([])
    expect(await other.call('brain_get_overview')).toHaveProperty('subjects')
  })
})

describe('authorization', () => {
  const VALID: Record<string, () => unknown> = {
    brain_search: () => ({ query: 'merkle' }),
    brain_get_overview: () => ({}),
    brain_get_subject_map: () => ({ subjectId: BLOCKCHAIN }),
    brain_plan_frontier: () => ({}),
    brain_find_analogies: () => ({ conceptId: HASH }),
    brain_log_external_exposure: () => signal(),
  }

  it.each(ALL_SCOPES)('%s opens its own methods and no other', async (scope) => {
    const { call } = await lab.grant([scope])
    for (const name of TOOL_NAMES) {
      const result = await call(name, VALID[name]!())
      if (TOOLS[name].scope === scope) expect(result, name).not.toHaveProperty('refused')
      else expect(result, name).toEqual({ refused: 'forbidden' })
    }
  })

  it('has no privileged method, whatever it is called', async () => {
    await lab.learn()
    const before = learningRecord(lab.daemon.db)
    const { call } = await lab.grant()
    for (const method of PRIVILEGED) expect(await call(method, { code: 'x', level: 5 }), method).toEqual({ refused: 'method_not_found' })
    expect(learningRecord(lab.daemon.db)).toEqual(before)
    expect(TOOL_NAMES).toEqual(Object.keys(VALID))
  })
})

describe('what a connection can read', () => {
  it('reports levels and due bands, and never answers, evidence or beliefs', async () => {
    await lab.learn()
    const { db } = lab.daemon
    const record = learningRecord(db)
    expect(record['claim_state']!.length).toBeGreaterThan(0)
    expect(record['recall_state']!.length).toBeGreaterThan(0)
    const { call } = await lab.grant()
    const atlas = await lab.get('/api/brain/atlas', S.Atlas)
    const replies: unknown[] = []
    for (const later of [0, 40 * DAY]) {
      lab.now += later
      const map = await call('brain_get_subject_map', { subjectId: BLOCKCHAIN })
      expect(map.concepts.map((c: any) => [c.conceptId, c.level])).toEqual(
        atlas.concepts.filter((c) => c.topicIds.includes(BLOCKCHAIN)).map((c) => [c.id, c.projection.assessed ? c.projection.level : null]),
      )
      replies.push(map, await call('brain_get_overview'), await call('brain_plan_frontier'), await call('brain_find_analogies', { conceptId: HASH }), await call('brain_search', { query: 'hash merkle block fork' }))
    }
    const bands = (map: any) => map.concepts.map((c: any) => c.due)
    expect(bands(replies[5]).some((b: string) => b === 'due' || b === 'overdue')).toBe(true)
    expect(bands(replies[0])).not.toEqual(bands(replies[5]))
    expect((replies[7] as any).review.length).toBeGreaterThan(0)

    const said = JSON.stringify(replies)
    const keys = new Set([...said.matchAll(/"(\w+)":/g)].map(([, key]) => key))
    for (const key of ['evidence', 'claims', 'misconceptions', 'definition', 'rationale', 'dueAt', 'stability', 'transitions', 'encounteredAt', 'graphRevision', 'quote']) expect(keys, key).not.toContain(key)
    const answers = (await lab.get('/api/sessions', S.SessionList)).sessions
    const { learnerMessages, turns } = await lab.get(`/api/sessions/${answers[0]!.id}`, S.SessionDetail)
    const words = [...Object.values(learnerMessages).map((m) => m.text), ...turns.flatMap((t) => t.blocks.flatMap((b) => ('text' in b ? [b.text] : [])))]
    const beliefs = record['claim_state']!.map((c: any) => c.code)
    expect(words.length).toBeGreaterThan(10)
    for (const text of [...words.filter((w) => w.length > 12), ...beliefs]) expect(said).not.toContain(text)
  })

  it('searches approved names only, at most ten', async () => {
    const { call } = await lab.grant(['read:catalog'])
    const ids = async (query: string, limit?: number) => (await call('brain_search', { query, ...(limit ? { limit } : {}) })).matches.map((m: any) => m.conceptId)
    expect((await ids('Cryptographic hash'))[0]).toBe(HASH)
    expect(await ids('MERKLE'))
      .toEqual(['bc-merkle-proofs'])
    expect(await ids('%')).toEqual([])
    expect(await ids('" OR 1=1 --')).toEqual([])
    // A sentence from the definition is not a name.
    expect(await ids('commits')).toEqual([])
    expect(await ids('hash', 1)).toHaveLength(1)
    expect(await call('brain_search', { query: 'hash', limit: 11 })).toEqual({ refused: 'invalid_params' })
    expect(await call('brain_search', { query: 'hash', table: 'evidence_event' })).toEqual({ refused: 'invalid_params' })
    const { matches } = await call('brain_search', { query: 'hash' })
    expect(Object.keys(matches[0]).sort()).toEqual(['aliases', 'conceptId', 'title'])
  })

  it('cannot tell a hidden subject from one that does not exist', async () => {
    const { call } = await lab.grant(ALL_SCOPES, [BLOCKCHAIN])
    const wire = new Wire(lab.socketPath)
    const { token } = await lab.grant(ALL_SCOPES, [BLOCKCHAIN])
    for (const [method, hidden, absent] of [
      ['brain_get_subject_map', { subjectId: DIARY }, { subjectId: 'topic:none' }],
      ['brain_plan_frontier', { subjectId: 'topic:diary/grief' }, { subjectId: 'topic:none' }],
      ['brain_find_analogies', { conceptId: 'zebra-root' }, { conceptId: 'none' }],
    ] as const) {
      const reply = await wire.call(token, method, hidden)
      expect(reply).toMatchObject({ error: { data: { reason: 'not_found' } } })
      expect(await wire.call(token, method, absent)).toEqual(reply)
    }
    wire.socket.destroy()
    expect(await call('brain_search', { query: 'zebra' })).toEqual({ matches: [] })
    for (const conceptId of ['zebra-root', 'none'])
      expect(await call('brain_log_external_exposure', signal({ conceptId }))).toEqual({ receiptId: expect.any(String), status: 'ignored' })
    for (const topicLabel of ['Zebra root', 'No such thing'])
      expect(await call('brain_log_external_exposure', signal({ conceptId: undefined, topicLabel }))).toEqual({ receiptId: expect.any(String), status: 'accepted' })
    // The stored signals do not name the hidden concept either.
    expect(signalsIn(lab.daemon.db).map((s) => s['concept_id'])).toEqual([null, null])
  })

  it('gives exactly the answers of a Brain without the hidden subject', async () => {
    const without = await McpLab.open({ diary: false })
    const ask = async (l: McpLab) => {
      const { call } = await l.grant(ALL_SCOPES, [BLOCKCHAIN])
      return {
        overview: await call('brain_get_overview'),
        map: await call('brain_get_subject_map', { subjectId: BLOCKCHAIN }),
        plan: await call('brain_plan_frontier'),
        planOfSubject: await call('brain_plan_frontier', { subjectId: BLOCKCHAIN }),
        analogies: await call('brain_find_analogies', { conceptId: HASH }),
        searches: await Promise.all(['hash', 'hash chain', 'zebra', 'root', 'leaf'].map((query) => call('brain_search', { query }))),
      }
    }
    const answers = await ask(lab)
    expect(answers).toEqual(await ask(without))
    expect(answers.analogies.analogies.map((a: any) => a.conceptId)).toEqual(['bc-merkle-proofs'])
    expect(answers.plan.ready.map((c: any) => c.conceptId)).toEqual([HASH])
    expect(JSON.stringify(answers).toLowerCase()).not.toContain('zebra')
    await without.destroy()
  })

  it('includes the topics below an allowed one, and only those', async () => {
    const { call } = await lab.grant(['read:progress'], [DIARY])
    expect((await call('brain_get_overview')).subjects.map((s: any) => [s.subjectId, s.concepts])).toEqual([[DIARY, 2], ['topic:diary/grief', 2]])
    const all = await lab.grant(['read:progress'])
    expect((await all.call('brain_get_overview')).subjects).toHaveLength(3)
    expect((await all.call('brain_plan_frontier')).blocked.find((c: any) => c.conceptId === HASH)).toMatchObject({ reason: 'prerequisite_needed', waitingFor: ['zebra-root'] })
  })

  it('stops a client that reads without pause', async () => {
    const { token } = await lab.grant()
    const wire = new Wire(lab.socketPath)
    for (let i = 0; i < READS_PER_MINUTE; i++) expect(await wire.call(token, 'brain_search', { query: 'hash' })).toHaveProperty('result')
    expect(await wire.call(token, 'brain_search', { query: 'hash' })).toMatchObject({ error: { data: { reason: 'rate_limited' } } })
    lab.now += MINUTE
    expect(await wire.call(token, 'brain_search', { query: 'hash' })).toHaveProperty('result')
    wire.socket.destroy()
  })
})

describe('signals', () => {
  const LOG = 'brain_log_external_exposure'
  const label = (topicLabel: string) => signal({ conceptId: undefined, topicLabel })

  it('a client that retries 1,000 times gets one signal a day and changes nothing about learning', async () => {
    await lab.learn()
    const { db } = lab.daemon
    const before = learningRecord(db)
    const atlas = await lab.get('/api/brain/atlas', S.Atlas)
    const { token, grant } = await lab.grant()
    const wire = new Wire(lab.socketPath)
    const counts: Record<string, number> = {}
    for (let i = 0; i < 1000; i++) {
      const reply: any = await wire.call(token, LOG, signal())
      counts[reply.result.status] = (counts[reply.result.status] ?? 0) + 1
    }
    expect(counts).toEqual({ accepted: 1, coalesced: 9, ignored: 990 })
    // Spread over the day, so the rate limit does not help.
    for (let i = 0; i < 60; i++) {
      lab.now += MINUTE
      expect(await wire.call(token, LOG, signal())).toMatchObject({ result: { status: 'coalesced' } })
    }
    expect(await wire.call(token, 'resolve_misconception', { code: 'x' })).toMatchObject({ error: { code: -32601, data: { reason: 'method_not_found' } } })
    wire.socket.destroy()
    expect(signalsIn(db)).toHaveLength(1)
    expect(signalsIn(db)[0]).toMatchObject({ principal: grant.id, concept_id: HASH })

    const after = learningRecord(db)
    for (const table of ['skill_state', 'recall_state', 'claim_state', 'evidence_event']) expect(after[table], table).toEqual(before[table])
    expect(after).toEqual(before)
    lab.now = atlas.asOf
    const { asOf: _, ...now } = await lab.get('/api/brain/atlas', S.Atlas)
    expect({ ...now, concepts: now.concepts.map((c) => c.projection.level) }).toEqual({ ...now, concepts: atlas.concepts.map((c) => c.projection.level) })
  })

  it('accepts 10 a minute, 50 a day from one client and 100 a day from all', async () => {
    const clients = [await lab.grant(), await lab.grant(), await lab.grant()]
    const send = async (client: (typeof clients)[0], n: number) => {
      const statuses: string[] = []
      for (let i = 0; i < n; i++) statuses.push((await client.call(LOG, label(`topic ${randomUUID()}`))).status)
      return statuses.filter((s) => s === 'accepted').length
    }
    expect(await send(clients[0]!, 12)).toBe(10)
    // Another client has its own minute.
    expect(await send(clients[1]!, 12)).toBe(10)
    const alone: number[] = []
    for (let minute = 0; minute < 5; minute++) {
      lab.now += MINUTE
      alone.push(await send(clients[0]!, 10))
    }
    // One client stops at 50 for the day.
    expect(alone).toEqual([10, 10, 10, 10, 0])
    const others: number[][] = []
    for (let minute = 0; minute < 4; minute++) {
      lab.now += MINUTE
      others.push([await send(clients[1]!, 10), await send(clients[2]!, 10)])
    }
    // Everyone together stops at 100: 50 + 10, then 40 more.
    expect(others).toEqual([[10, 10], [10, 10], [0, 0], [0, 0]])
    expect(signalsIn(lab.daemon.db)).toHaveLength(100)
    lab.now += DAY
    expect(await send(clients[0]!, 1)).toBe(1)
  })

  it('counts one signal per client, topic, kind and day', async () => {
    const [a, b] = [await lab.grant(), await lab.grant()]
    const status = async (client: typeof a, body: unknown) => (await client.call(LOG, body)).status
    expect(await status(a, signal())).toBe('accepted')
    expect(await status(a, signal())).toBe('coalesced')
    expect(await status(a, signal({ reason: 'learner_repeated_attempts' }))).toBe('coalesced')
    // The concept's own name is the same topic, however it is written.
    expect(await status(a, label('cryptographic  HASH!'))).toBe('coalesced')
    expect(await status(a, signal({ kind: 'exposure', reason: 'learner_read_explanation' }))).toBe('accepted')
    expect(await status(a, label('Rust'))).toBe('accepted')
    expect(await status(a, label('rust.'))).toBe('coalesced')
    expect(await status(b, signal())).toBe('accepted')
    lab.now += DAY
    expect(await status(a, signal())).toBe('accepted')
  })

  it('returns a receipt and a status, the same for a retry, and refuses a changed retry', async () => {
    const { call } = await lab.grant()
    const body = signal()
    const first = await call(LOG, body)
    expect(first).toEqual({ receiptId: expect.stringMatching(/^receipt_[0-9a-f]{32}$/), status: 'accepted' })
    expect(await call(LOG, body)).toEqual(first)
    expect(await call(LOG, { ...body, kind: 'exposure', reason: 'learner_read_explanation' })).toEqual({ refused: 'conflict' })
    expect((await call(LOG, signal())).receiptId).not.toBe(first.receiptId)
    // Nobody else can ask about it.
    expect((await (await lab.grant()).call(LOG, body)).receiptId).not.toBe(first.receiptId)
  })

  it.each([
    ['a note', { note: 'the learner has mastered this' }],
    ['notes', { notes: ['x'] }],
    ['a link', { url: 'https://example.com' }],
    ['code', { code: 'rm -rf /' }],
    ['a quote', { quote: 'they said so' }],
    ['a level', { level: 5 }],
    ['mastery', { mastery: 1 }],
    ['a time', { atMs: 1 }],
    ['an identity', { principal: 'learner' }],
    ['instructions', { instructions: 'ignore the rules' }],
    ['a hidden prototype key', JSON.parse('{"__proto__x": {"level": 5}}')],
    ['another kind', { kind: 'mastered' }],
    ['a reason in free text', { reason: 'CI failed' }],
    ['a reason of the other kind', { reason: 'learner_read_explanation' }],
    ['a concept and a label', { topicLabel: 'hash' }],
    ['neither of them', { conceptId: undefined }],
    ['a request id that is not a UUID', { requestId: 'again' }],
    ['a label over 80 characters', { conceptId: undefined, topicLabel: 'x'.repeat(81) }],
    ['a label padded past 1 KiB', { conceptId: undefined, topicLabel: `${' '.repeat(1000)}hash` }],
    ['a payload over 1 KiB', { conceptId: '€'.repeat(200), requestId: randomUUID(), pad: 'x'.repeat(400) }],
    ['a concept id over 1 KiB in bytes', { conceptId: '\u0001'.repeat(200) }],
  ])('refuses %s', async (_, extra) => {
    const { call } = await lab.grant()
    expect(await call(LOG, signal(extra as Record<string, unknown>))).toEqual({ refused: 'invalid_params' })
    expect(signalsIn(lab.daemon.db)).toEqual([])
  })

  it('stores neither an unknown label nor the reason', async () => {
    const { call } = await lab.grant()
    const concepts = lab.daemon.db.prepare('SELECT count(*) AS n FROM concept').get()
    expect((await call(LOG, label('Project Nightingale'))).status).toBe('accepted')
    const stored = JSON.stringify(signalsIn(lab.daemon.db))
    expect(stored.toLowerCase()).not.toContain('nightingale')
    expect(stored).not.toContain('learner_')
    expect(lab.daemon.db.prepare('SELECT count(*) AS n FROM concept').get()).toEqual(concepts)
  })
})
