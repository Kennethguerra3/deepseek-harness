/** The Claude Code route resolves its configuration once and refuses values it cannot use. */
import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'

describe('Claude Code route configuration', () => {
  it('applies every default to an empty schema value and to an empty direct object alike', () => {
    const defaults = {
      displayName: 'Claude Code (subscription)',
      executable: undefined,
      env: {},
      thinkingDisplay: 'summarized',
      contextWindow: 200_000,
      extendedContextWindow: 1_000_000,
      modelsMaxAgeMs: 600_000,
      discoveryTimeoutMs: 30_000,
      streamIdleTimeoutMs: 300_000,
      disposeGraceMs: 2_000,
    }
    expect(resolveConfig(Config({}))).toEqual(defaults)
    expect(resolveConfig({})).toEqual(defaults)
  })

  it('keeps configured values and detaches the environment record', () => {
    const env = { HTTPS_PROXY: 'http://127.0.0.1:1' }
    const resolved = resolveConfig(Config({
      displayName: 'Claude', executable: 'C:/tools/claude.exe', env, thinkingDisplay: 'omitted',
      contextWindow: 100, extendedContextWindow: 200, modelsMaxAgeMs: 0,
      discoveryTimeoutMs: 5, streamIdleTimeoutMs: 6, disposeGraceMs: 7,
    }))
    expect(resolved).toEqual({
      displayName: 'Claude', executable: 'C:/tools/claude.exe', env, thinkingDisplay: 'omitted',
      contextWindow: 100, extendedContextWindow: 200, modelsMaxAgeMs: 0,
      discoveryTimeoutMs: 5, streamIdleTimeoutMs: 6, disposeGraceMs: 7,
    })
    expect(resolved.env).not.toBe(env)
  })

  it('marks every environment value as a secret, so settings reads never return one', () => {
    expect(Config.dict?.['env']?.inner?.meta.role).toBe('secret')
  })

  it.each([
    [{ contextWindow: 0 }, 'contextWindow must be a positive integer, got 0'],
    [{ extendedContextWindow: 1.5 }, 'extendedContextWindow must be a positive integer, got 1.5'],
    [{ modelsMaxAgeMs: -1 }, 'modelsMaxAgeMs must be a non-negative number, got -1'],
    [{ modelsMaxAgeMs: Number.NaN }, 'modelsMaxAgeMs must be a non-negative number, got NaN'],
    [{ discoveryTimeoutMs: 0 }, 'discoveryTimeoutMs must be a positive number no greater than 2147483647, got 0'],
    [{ streamIdleTimeoutMs: Number.POSITIVE_INFINITY }, 'streamIdleTimeoutMs must be a positive number no greater than 2147483647, got Infinity'],
    [{ disposeGraceMs: 2_147_483_648 }, 'disposeGraceMs must be a positive number no greater than 2147483647, got 2147483648'],
    [{ env: { ANTHROPIC_BASE_URL: 'https://proxy.example' } }, 'env must not set ANTHROPIC_BASE_URL: it would redirect requests away from the subscription or replace a value this route sets'],
    [{ env: { claude_code_disable_attachments: '0' } }, 'env must not set claude_code_disable_attachments: it would redirect requests away from the subscription or replace a value this route sets'],
    [{ env: { CLAUDE_AGENT_SDK_CLIENT_APP: 'custom' } }, 'env must not set CLAUDE_AGENT_SDK_CLIENT_APP: it would redirect requests away from the subscription or replace a value this route sets'],
    [{ env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '1' } }, 'env must not set CLAUDE_CODE_MAX_OUTPUT_TOKENS: it would redirect requests away from the subscription or replace a value this route sets'],
  ])('refuses %j', (config, message) => {
    expect(() => resolveConfig(config)).toThrow(`llm-claude-code: ${message}`)
  })
})
