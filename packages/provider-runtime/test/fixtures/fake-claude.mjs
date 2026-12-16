// Stands in for the `claude` binary. FAKE_MODE travels in USER and the log path in SHELL, because the adapter filters the environment.
import { appendFileSync, readdirSync } from 'node:fs'
import { text } from 'node:stream/consumers'

const mode = process.env.USER ?? 'ok'
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)')
  process.exit(0)
}
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: mode !== 'signed-out' }))
  process.exit(mode === 'signed-out' ? 1 : 0)
}
const input = await text(process.stdin)
if (process.env.SHELL)
  appendFileSync(
    process.env.SHELL,
    `${JSON.stringify({ args, input, pid: process.pid, cwd: process.cwd(), files: readdirSync('.'), env: Object.keys(process.env).sort() })}\n`,
  )
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
send({
  type: 'system',
  subtype: 'init',
  tools: mode === 'tools' ? ['Bash', 'StructuredOutput'] : ['StructuredOutput'],
  mcp_servers: [],
  claude_code_version: '9.9.9',
})
if (mode === 'hang') setInterval(() => {}, 1000)
else if (mode === 'crash') {
  process.stderr.write('segfault\n')
  process.exitCode = 139
} else if (mode === 'garbage') process.stdout.write('oops\n')
else if (mode === 'login') send({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' })
else if (mode === 'prose') send({ type: 'result', subtype: 'success', is_error: false, result: 'All good' })
else {
  send({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput', input: {} }] } })
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    structured_output: { echo: JSON.parse(input) },
    usage: { input_tokens: 2, cache_creation_input_tokens: 10, output_tokens: 5 },
  })
}
