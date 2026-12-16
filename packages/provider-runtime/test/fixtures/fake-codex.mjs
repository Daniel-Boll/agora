// Stands in for the `codex` binary. FAKE_MODE travels in USER and the log path in SHELL, because the adapter filters the environment.
import { appendFileSync, readdirSync } from 'node:fs'
import { createInterface } from 'node:readline'

const mode = process.env.USER ?? 'ok'
const log = process.env.SHELL
const note = (entry) => log && appendFileSync(log, `${JSON.stringify(entry)}\n`)

if (process.argv.includes('--version')) {
  console.log('codex-cli 9.9.9')
  process.exit(0)
}
if (process.argv.includes('login')) process.exit(mode === 'signed-out' ? 1 : 0)
if (mode === 'no-app-server') process.exit(2)
note({ started: process.pid, cwd: process.cwd(), files: readdirSync('.'), env: Object.keys(process.env).sort() })
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
let threads = 0
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, error } = JSON.parse(line)
  note({ method: method ?? 'reply', params, error })
  const reply = (result) => send({ id, result })
  if (method === 'initialize') reply({})
  if (method === 'config/read') reply({ config: { mcp_servers: { mail: {}, notes: {} } } })
  if (method === 'thread/start')
    reply({
      thread: { id: `thread-${++threads}` },
      approvalPolicy: 'never',
      sandbox: { type: mode === 'open-sandbox' ? 'dangerFullAccess' : 'readOnly' },
    })
  const { threadId } = params ?? {}
  const finish = (status, message) =>
    send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status, error: message ? { message } : null } } })
  if (method === 'turn/interrupt') {
    reply({})
    if (mode !== 'stuck') finish('interrupted')
  }
  if (method === 'turn/start') {
    // Both messages in one write, so the client reads the tool before it has handled the reply.
    if (mode === 'tool-at-once')
      return process.stdout.write(
        [
          { id, result: { turn: { id: 'turn-1' } } },
          { method: 'item/started', params: { threadId: params.threadId, item: { type: 'commandExecution', command: 'ls' } } },
        ].map((m) => `${JSON.stringify(m)}\n`).join(''),
      )
    reply({ turn: { id: 'turn-1' } })
    const answer = (text, thread = threadId) => {
      send({ method: 'item/agentMessage/delta', params: { threadId: thread, delta: text } })
      send({ method: 'item/completed', params: { threadId: thread, item: { type: 'agentMessage', text } } })
    }
    if (mode === 'hang' || mode === 'stuck') return
    if (mode === 'crash') process.exit(3)
    if (mode === 'garbage') return process.stdout.write('not json\n')
    if (mode === 'quota') return finish('failed', 'You have hit your usage limit.')
    if (mode === 'tool') return send({ method: 'item/started', params: { threadId, item: { type: 'commandExecution', command: 'ls' } } })
    if (mode === 'approval')
      return send({ id: 'srv-1', method: 'item/commandExecution/requestApproval', params: { threadId } })
    if (mode === 'prose') {
      answer('Looks right to me!')
      return finish('completed')
    }
    answer('{"late":true}', 'thread-of-someone-else')
    answer(JSON.stringify({ echo: JSON.parse(params.input[0].text), schema: params.outputSchema }))
    send({ method: 'thread/tokenUsage/updated', params: { threadId, tokenUsage: { last: { inputTokens: 12, outputTokens: 3 } } } })
    finish('completed')
  }
})
