/** The CLI process never inherits a credential or a redirection, and always carries this route's isolation switches. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import { childEnvironment, FORCED_ENV, reservedEnvironmentName } from '../src/environment.ts'

afterEach(() => { vi.unstubAllEnvs() })

describe('Claude Code child environment', () => {
  it('drops credentials and every redirection from the parent, whatever the letter case', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-parent')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'token')
    vi.stubEnv('Anthropic_Base_Url', 'https://proxy.example')
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'x-route: elsewhere')
    for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE']) {
      vi.stubEnv(name, '1')
    }
    const signIn = [
      'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'CLAUDE_CODE_HOST_CREDS_FILE', 'CLAUDE_CODE_HOST_AUTH_ENV_VAR',
      'CLAUDE_CODE_CUSTOM_OAUTH_URL', 'CLAUDE_CODE_EXTRA_BODY', 'ANTHROPIC_PROFILE', 'ANTHROPIC_CONFIG_DIR',
    ]
    for (const name of signIn) vi.stubEnv(name, 'parent')
    vi.stubEnv('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '1')
    vi.stubEnv('LLM_CLAUDE_CODE_KEPT', 'kept')
    const env = childEnvironment({})
    const names = Object.keys(env).map(name => name.toUpperCase())
    for (const absent of signIn) expect(names).not.toContain(absent)
    for (const absent of [
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
    ]) expect(names).not.toContain(absent)
    expect(env).toMatchObject({
      LLM_CLAUDE_CODE_KEPT: 'kept', CLAUDE_AGENT_SDK_CLIENT_APP: `${APP_IDENTITY.product}/${APP_IDENTITY.version}`,
    })
  })

  it('layers configured entries over the parent and the values this route sets over everything', () => {
    vi.stubEnv('EXTRA', 'parent')
    vi.stubEnv('CLAUDE_CODE_DISABLE_ATTACHMENTS', '')
    vi.stubEnv('DISABLE_AUTO_COMPACT', '0')
    const env = childEnvironment({ EXTRA: 'configured' }, 4096)
    expect(env).toMatchObject({
      EXTRA: 'configured', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
      CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', DISABLE_AUTO_COMPACT: '1',
    })
    expect(FORCED_ENV).toEqual({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', DISABLE_AUTO_COMPACT: '1' })
    expect(Object.keys(env).filter(name => name.toUpperCase() === 'DISABLE_AUTO_COMPACT')).toEqual(['DISABLE_AUTO_COMPACT'])
  })

  it('reserves redirecting names, computed names, and forced switches without regard to case', () => {
    for (const name of [
      'ANTHROPIC_BASE_URL', 'anthropic_unix_socket', 'Claude_Code_Use_Gateway', 'disable_auto_compact', 'CLAUDE_CODE_DISABLE_ATTACHMENTS',
      'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'claude_agent_sdk_client_app',
    ]) {
      expect(reservedEnvironmentName(name)).toBe(true)
    }
    for (const name of ['HTTPS_PROXY', 'PATH']) expect(reservedEnvironmentName(name)).toBe(false)
  })
})
