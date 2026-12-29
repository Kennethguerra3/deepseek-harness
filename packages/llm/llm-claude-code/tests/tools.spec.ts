/** The in-process MCP server declares the harness tools to Claude Code and runs none of them. */
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { declaredToolName } from '../src/tool-names.ts'
import { createToolServer, TOOL_NOT_RUN } from '../src/tools.ts'

const clients: Client[] = []
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close()
})

describe('Claude Code tool declarations', () => {
  it('lists each tool with its JSON Schema unchanged, a long name under its alias, and answers a call as not run', async () => {
    const long = 'n'.repeat(64)
    const parameters = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false }
    const server = createToolServer([
      { name: 'get_weather', description: 'Get the weather.', parameters },
      { name: 'status', description: 'Report status.', parameters: {} },
      { name: long, description: 'Long.', parameters: {} },
    ])
    expect(server).toMatchObject({ type: 'sdk', name: 'dsh' })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.instance.connect(serverSide)
    const client = new Client({ name: 'test', version: '1.0.0' })
    clients.push(client)
    await client.connect(clientSide)
    expect((await client.listTools()).tools).toEqual([
      { name: 'get_weather', description: 'Get the weather.', inputSchema: parameters },
      { name: 'status', description: 'Report status.', inputSchema: { type: 'object' } },
      { name: declaredToolName(long), description: 'Long.', inputSchema: { type: 'object' } },
    ])
    expect(await client.callTool({ name: 'get_weather', arguments: { city: 'Lima' } })).toEqual({
      content: [{ type: 'text', text: TOOL_NOT_RUN }],
      isError: true,
    })
  })
})
