/**
 * Names of the harness tools as Claude Code declares them. The CLI puts the MCP server prefix before every tool,
 * and the Messages API caps a tool name at 64 characters, so a long harness name is declared under a shorter alias
 * that the same request maps back.
 */
import { createHash } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'

/** Name of the in-process MCP server that declares the harness tools to Claude Code. */
export const TOOL_SERVER = 'dsh'

/** Prefix Claude Code puts before every tool of {@link TOOL_SERVER}. */
export const TOOL_PREFIX = `mcp__${TOOL_SERVER}__`

/** Longest tool name the Messages API accepts. */
const MAX_TOOL_NAME_LENGTH = 64

/** Hexadecimal digest characters that tell two shortened names apart. */
const ALIAS_DIGEST_LENGTH = 16

const MAX_DECLARED_LENGTH = MAX_TOOL_NAME_LENGTH - TOOL_PREFIX.length

/**
 * The name the MCP server declares a harness tool under.
 * @param name - harness tool name.
 * @returns the name itself when it fits after the prefix; otherwise its start, an underscore, and a digest of the
 *   whole name, which is the same in every request.
 */
export function declaredToolName(name: string): string {
  if (name.length <= MAX_DECLARED_LENGTH) return name
  const digest = createHash('sha256').update(name).digest('hex').slice(0, ALIAS_DIGEST_LENGTH)
  return `${name.slice(0, MAX_DECLARED_LENGTH - ALIAS_DIGEST_LENGTH - 1)}_${digest}`
}

/**
 * The name the model sees a harness tool under.
 * @param name - harness tool name.
 * @returns the declared name with the {@link TOOL_PREFIX}.
 */
export function modelToolName(name: string): string {
  return `${TOOL_PREFIX}${declaredToolName(name)}`
}

/** Model-visible tool names of one request and the harness tool each stands for. */
export type ToolNameIndex = ReadonlyMap<string, string>

/**
 * Index the tools of one request by the name the model sees.
 * @param tools - harness tool schemas of the request.
 * @returns the harness name behind every model-visible name.
 * @throws {LlmError} `INVALID_REQUEST` when two tools would be declared under one name.
 */
export function indexToolNames(tools: readonly ToolSchema[]): ToolNameIndex {
  const index = new Map<string, string>()
  for (const { name } of tools) {
    const visible = modelToolName(name)
    const taken = index.get(visible)
    if (taken !== undefined && taken !== name) {
      throw new LlmError(`Tools "${taken}" and "${name}" would both be declared to Claude Code as "${visible}"`, 'INVALID_REQUEST')
    }
    index.set(visible, name)
  }
  return index
}

/**
 * The harness tool a model-emitted tool name refers to.
 * @param name - tool name from a `tool_use` block.
 * @param index - tools of the request that produced the block.
 * @returns the indexed harness name; a name the request did not declare loses only its {@link TOOL_PREFIX}, so the
 *   harness reports the unknown tool under the name the model used.
 */
export function harnessToolName(name: string, index: ToolNameIndex): string {
  const known = index.get(name)
  if (known !== undefined) return known
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name
}
