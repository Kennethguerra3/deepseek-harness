/** Harness tool names map to names Claude Code can declare within the API limit, and back. */
import { describe, expect, it } from 'vitest'
import { declaredToolName, harnessToolName, indexToolNames, modelToolName, TOOL_PREFIX, TOOL_SERVER } from '../src/tool-names.ts'

const tool = (name: string) => ({ name, description: '', parameters: {} })

describe('Claude Code tool names', () => {
  it('declares a name that fits unchanged and prefixes it for the model', () => {
    expect(TOOL_SERVER).toBe('dsh')
    expect(TOOL_PREFIX).toBe('mcp__dsh__')
    expect(declaredToolName('read')).toBe('read')
    expect(modelToolName('read')).toBe('mcp__dsh__read')
    const longestUnchanged = 'a'.repeat(54)
    expect(modelToolName(longestUnchanged)).toBe(`mcp__dsh__${longestUnchanged}`)
    expect(modelToolName(longestUnchanged)).toHaveLength(64)
  })

  it('shortens a longer name to a stable alias within 64 characters and maps it back', () => {
    const long = `${'a'.repeat(63)}b`
    const other = `${'a'.repeat(63)}c`
    const alias = modelToolName(long)
    expect(alias).toHaveLength(64)
    expect(alias).toMatch(/^mcp__dsh__a{37}_[0-9a-f]{16}$/u)
    expect(modelToolName(long)).toBe(alias)
    expect(modelToolName(other)).not.toBe(alias)
    const index = indexToolNames([tool('read'), tool(long), tool(other), tool('read')])
    expect(harnessToolName(alias, index)).toBe(long)
    expect(harnessToolName(modelToolName(other), index)).toBe(other)
    expect(harnessToolName('mcp__dsh__read', index)).toBe('read')
  })

  it('strips only the prefix from a name the request did not declare', () => {
    const index = indexToolNames([])
    expect(harnessToolName('mcp__dsh__gone', index)).toBe('gone')
    expect(harnessToolName('Read', index)).toBe('Read')
  })

  it('refuses two tools that would be declared under one name', () => {
    const long = 'b'.repeat(60)
    expect(() => indexToolNames([tool(long), tool(declaredToolName(long))])).toThrow(expect.objectContaining({
      code: 'INVALID_REQUEST',
      message: `Tools "${long}" and "${declaredToolName(long)}" would both be declared to Claude Code as "${modelToolName(long)}"`,
    }))
  })
})
