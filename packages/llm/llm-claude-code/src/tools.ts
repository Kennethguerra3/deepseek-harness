/**
 * Declaration of the harness tools to Claude Code through an in-process MCP server. The server only declares:
 * the harness loop runs every tool, so a call that reaches this server is answered as an error.
 */
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { declaredToolName, TOOL_SERVER } from './tool-names.ts'

/** Result text of a tool call Claude Code tried to run itself. */
export const TOOL_NOT_RUN = 'This tool was not run. The application runs tool calls after your reply ends.'

/**
 * Build the MCP server that declares one request's tools.
 * @param tools - harness tool schemas; each `parameters` object is sent as the tool's JSON Schema unchanged.
 * @returns the Agent SDK server entry, named {@link TOOL_SERVER}.
 */
export function createToolServer(tools: readonly ToolSchema[]): McpSdkServerConfigWithInstance {
  const instance = new McpServer({ name: TOOL_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(tool => ({
      name: declaredToolName(tool.name),
      description: tool.description,
      inputSchema: { ...tool.parameters, type: 'object' as const },
    })),
  }))
  instance.server.setRequestHandler(CallToolRequestSchema, () => ({
    content: [{ type: 'text' as const, text: TOOL_NOT_RUN }],
    isError: true,
  }))
  return { type: 'sdk', name: TOOL_SERVER, instance }
}
