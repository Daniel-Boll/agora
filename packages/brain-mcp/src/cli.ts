#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { BridgeClient } from './client.ts'
import { createServer } from './server.ts'

/** Standard output carries protocol messages only. Everything for people goes to standard error, without secrets. */

const socketPath = process.env['AGORA_MCP_SOCKET'] ?? ''
const token = process.env['AGORA_MCP_TOKEN'] ?? ''

function log(message: string): void {
  process.stderr.write(`agora-brain-mcp: ${message}\n`)
}

function stop(message: string): never {
  log(message)
  process.exit(1)
}

/** An error's own message can quote the conversation or the token, so only its kind is shown. */
const kindOf = (error: unknown) =>
  error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'unknown error'

if (socketPath === '' || token === '')
  stop('Set AGORA_MCP_SOCKET and AGORA_MCP_TOKEN. Agorá shows both when you create a connection.')

process.on('uncaughtException', (error) => stop(`stopped: ${kindOf(error)}`))
process.on('unhandledRejection', (reason) => stop(`stopped: ${kindOf(reason)}`))
process.stdout.on('error', () => process.exit(0))

const server = createServer(new BridgeClient({ socketPath, token }))
server.server.onerror = (error) => log(`ignored a bad message: ${kindOf(error)}`)
await server.connect(new StdioServerTransport())
