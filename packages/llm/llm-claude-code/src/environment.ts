/**
 * Environment of the Claude Code process. The CLI authenticates itself with the session it stored; this module
 * only removes what would send its requests elsewhere and fixes the switches that keep the CLI from reading files
 * or rewriting the conversation on its own.
 */
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'

/**
 * Environment names that would send the CLI's requests to another endpoint, backend, or socket, make it sign in
 * with something other than its own session, or change the headers or body of its requests.
 */
const REDIRECTING_ENV = [
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_API_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_BEDROCK_MANTLE_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL', 'ANTHROPIC_AWS_BASE_URL', 'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'CLAUDE_CODE_HOST_CREDS_FILE', 'CLAUDE_CODE_HOST_AUTH_ENV_VAR',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL', 'CLAUDE_CODE_EXTRA_BODY', 'ANTHROPIC_PROFILE', 'ANTHROPIC_CONFIG_DIR',
] as const

/**
 * Switches this route sets on every process, after every other source.
 * `CLAUDE_CODE_DISABLE_ATTACHMENTS` stops the CLI from attaching the files that `@path` mentions in the prompt
 * name: the prompt carries tool results and pasted text, and a mention there must not read a file past the harness
 * permission checks. `DISABLE_AUTO_COMPACT` keeps the CLI from replacing the conversation it was sent with its
 * own summary, which would also spend a model request the harness did not ask for.
 */
export const FORCED_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
  DISABLE_AUTO_COMPACT: '1',
}

/** Names whose value this route computes for each process: the client identity and the request's output cap. */
const COMPUTED_ENV = ['CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS'] as const

const RESERVED = new Set<string>([...REDIRECTING_ENV, ...COMPUTED_ENV, ...Object.keys(FORCED_ENV)])

/**
 * Whether an environment name is one this route removes or sets itself. Windows environment names are
 * case-insensitive, so the comparison ignores case on every platform.
 * @param name - environment variable name.
 * @returns true for a redirecting name, a name this route computes, or a forced switch.
 */
export function reservedEnvironmentName(name: string): boolean {
  return RESERVED.has(name.toUpperCase())
}

/**
 * Environment of the CLI process: the parent's without credential-shaped and reserved names, then the configured
 * entries, then the values this route sets.
 * @param configured - validated `env` entries of the route configuration, none of them reserved.
 * @param maxTokens - response output cap, sent through the CLI's own variable; omitted to leave the CLI's default.
 * @returns the complete child environment.
 */
export function childEnvironment(configured: Readonly<Record<string, string>>, maxTokens?: number): Record<string, string> {
  const inherited = Object.entries(scrubbedParentEnv()).filter(([name]) => !reservedEnvironmentName(name))
  return {
    ...Object.fromEntries(inherited),
    ...configured,
    CLAUDE_AGENT_SDK_CLIENT_APP: `${APP_IDENTITY.product}/${APP_IDENTITY.version}`,
    ...maxTokens === undefined ? {} : { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxTokens) },
    ...FORCED_ENV,
  }
}

/**
 * Turn a complete child environment into the entries `ctx.subprocess` needs to reproduce it. The service layers its
 * entries over its own scrubbed copy of the parent environment, so every parent name the complete environment leaves
 * out is sent as a removal. The removals come first: on Windows the service applies entries in order and ignores letter
 * case, so a removal after a value for the same name in another letter case would delete that value.
 * @param complete - every variable the child process should see.
 * @returns the removals, then the complete environment.
 */
export function overlayEntries(complete: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const removed = Object.keys(scrubbedParentEnv()).filter(name => !(name in complete))
  return { ...Object.fromEntries(removed.map(name => [name, undefined])), ...complete }
}
