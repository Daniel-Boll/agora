import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { BridgeClient } from './client.ts'
import { TOOL_NAMES, TOOLS } from './protocol.ts'

export const SERVER_INFO = { name: 'agora-brain', version: '0.1.0' }

const INSTRUCTIONS = `Agorá keeps a record of what its learner has shown they understand. You can look up concepts and progress, and mention that the learner met or struggled with a topic.
A mention is only a hint. Only a checked answer inside Agorá changes a level, and nothing here can record a check, correct one, settle a misconception or edit the map.`

/** Offers the six approved tools. Each call is one request to the daemon, which checks the grant and the input again. */
export function createServer(client: Pick<BridgeClient, 'call'>): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS })
  for (const name of TOOL_NAMES) {
    const { title, description, input, output, scope } = TOOLS[name]
    const writes = scope === 'write:signal'
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: input,
        outputSchema: output,
        annotations: { readOnlyHint: !writes, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      // A thrown error becomes a failed tool result that carries only its message.
      async (args: unknown) => {
        const result = await client.call(name, args)
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result }
      },
    )
  }
  return server
}
