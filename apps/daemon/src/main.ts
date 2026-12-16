import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createAdaptorServer } from '@hono/node-server'
import { createDaemonApp, type Daemon } from './app.ts'

const HOST = '127.0.0.1'
const { env } = process

const port = Number(env.PORT || 4190)
const dbPath = env.AGORA_DB_PATH || join(homedir(), '.agora', 'brain.sqlite')
// `pnpm dev` pairs by itself unless told not to. Anything else needs the secret.
const devAutoPair = env.AGORA_DEV_AUTO_PAIR ? env.AGORA_DEV_AUTO_PAIR === '1' : env.npm_lifecycle_event === 'dev'
const gradingTimeout = Number(env.AGORA_GRADING_TIMEOUT_MS)

let daemon: Daemon | null = null

const server = createAdaptorServer({
  hostname: HOST,
  fetch: (request, bindings) =>
    daemon ? daemon.app.fetch(request, bindings) : new Response('Agorá is starting.', { status: 503 }),
})

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(
    error.code === 'EADDRINUSE'
      ? `Port ${port} is in use. Agorá may already be running. Set PORT to use another one.`
      : error,
  )
  process.exit(1)
})

// The database opens only once the port is ours, so a second daemon never touches a running one's work.
server.listen(port, HOST, () => {
  try {
    daemon = createDaemonApp({
      dbPath: dbPath === ':memory:' ? dbPath : resolve(dbPath),
      provider: env.AGORA_PROVIDER,
      pairingSecret: env.AGORA_PAIRING_SECRET || undefined,
      devAutoPair,
      mcpSocket: env.AGORA_MCP_SOCKET || undefined,
      onPairingSecret: (secret) => {
        if (!devAutoPair) console.log(`Pair a browser with this single-use secret: ${secret}`)
      },
      ...(gradingTimeout > 0 ? { engine: { assessTimeoutMs: gradingTimeout } } : {}),
    })
  } catch (error) {
    console.error('Agorá could not open its database.', error)
    process.exit(1)
  }
  daemon.ready.catch((error: unknown) => console.error('Could not recover unfinished answers.', error))
  void daemon.ready.then(() => daemon?.mcpSocket && console.log(`External agents connect at ${daemon.mcpSocket}`), () => {})
  console.log(`Agorá is on http://${HOST}:${port} with ${dbPath}`)
})

let stopping = false
async function stop(): Promise<void> {
  if (stopping) process.exit(1)
  stopping = true
  setTimeout(() => process.exit(1), 15_000).unref()
  server.close()
  await daemon?.close()
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
