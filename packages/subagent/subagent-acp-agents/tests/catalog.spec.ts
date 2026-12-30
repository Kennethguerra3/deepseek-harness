import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ACP_AGENT_NAMES, ACP_AGENTS, READ_ONLY_PERMISSION } from '../src/catalog.ts'

/** Anything that would let a CLI act without asking, or act at all beyond reading. */
const FORBIDDEN = /--allow|--trust|--auto\b|--yolo|dangerously|skip-permissions|always-approve|--force|bypass/iu

const launches = ACP_AGENT_NAMES.flatMap(name => (
  [undefined, ...name === 'droid' ? [] : ['vendor/model-1']].map(model => ({
    name, model, ...ACP_AGENTS[name].launch(model),
  }))
))

/** The value of an argument that names a file of this package. */
function profilePath(args: readonly string[]): string {
  return args.find(arg => arg.startsWith('--agent-profile='))!.slice('--agent-profile='.length)
}

type Rules = Readonly<Record<string, string | Readonly<Record<string, string>>>>

/** OpenCode 1.19 merges configuration recursively, and a key that is already there keeps its place. */
function mergeRules(file: Rules, launch: Rules): Rules {
  const merged: Record<string, string | Readonly<Record<string, string>>> = { ...file }
  for (const [key, value] of Object.entries(launch)) {
    const before = merged[key]
    merged[key] = typeof value === 'object' && typeof before === 'object' ? { ...before, ...value } : value
  }
  return merged
}

/** OpenCode applies the last rule whose permission and pattern both match. */
function decide(rules: Rules, permission: string, path: string): string | undefined {
  const matches = (pattern: string, text: string): boolean => (
    new RegExp(`^${pattern.replaceAll('.', String.raw`\.`).replaceAll('*', '.*')}$`, 'u').test(text)
  )
  return Object.entries(rules)
    .filter(([name]) => matches(name, permission))
    .flatMap(([, rule]) => Object.entries(typeof rule === 'string' ? { '*': rule } : rule))
    .findLast(([pattern]) => matches(pattern, path))?.[1]
}

describe('the catalog', () => {
  it.each(launches)('starts $name (model $model) without any option that widens its permissions', ({ args, env }) => {
    for (const arg of args) expect(arg).not.toMatch(FORBIDDEN)
    for (const [key, value] of Object.entries(env)) {
      // A CLI can read the presence of such a variable as consent, whatever its value.
      expect(key).not.toMatch(/allow|approve|yolo/iu)
      // A variable that turns something on must be one that restricts.
      if (value === '1') expect(key).toMatch(/DISABLE|^GROK_FOLDER_TRUST$/u)
      else expect(`${key}=${value}`).not.toMatch(FORBIDDEN)
    }
  })

  it('refuses every permission request', () => {
    expect(READ_ONLY_PERMISSION).toBe('reject')
  })

  it.each(ACP_AGENT_NAMES)('asks %s for its state without a sign-in command', (name) => {
    expect(ACP_AGENTS[name].statusArgs).toEqual(['--version'])
  })

  it('fixes the command line and environment of each CLI', () => {
    const launch = (name: typeof ACP_AGENT_NAMES[number], model?: string) => ACP_AGENTS[name].launch(model)
    expect(launch('copilot', 'gpt-5')).toEqual({
      args: [
        '--acp', '--available-tools=view,grep,glob', '--deny-tool=write', '--deny-tool=shell', '--deny-tool=url',
        '--deny-tool=memory', '--disable-builtin-mcps', '--model=gpt-5',
      ],
      env: { COPILOT_AUTO_UPDATE: 'false' },
    })
    const grok = launch('grok', 'grok-code')
    expect(grok).toEqual({
      args: ['agent', '--no-leader', `--agent-profile=${profilePath(grok.args)}`, '--model=grok-code', 'stdio'],
      env: { GROK_DISABLE_AUTOUPDATER: '1', GROK_FOLDER_TRUST: '1' },
    })
    expect(launch('droid')).toEqual({ args: ['exec', '--output-format', 'acp', '--only-tools', 'Read,Grep,Glob'], env: {} })
    expect(launch('opencode')).toEqual({
      args: ['acp', '--pure'],
      env: {
        OPENCODE_CONFIG_CONTENT: expect.any(String) as string, OPENCODE_PERMISSION: expect.any(String) as string,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
        OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      },
    })
  })

  it('denies OpenCode every tool but the ones that read, last, under the agent it requires', () => {
    const config = (model?: string): unknown => JSON.parse(ACP_AGENTS.opencode.launch(model).env.OPENCODE_CONFIG_CONTENT!)
    const denied = [
      'bash', 'edit', 'task', 'webfetch', 'websearch', 'codesearch', 'skill', 'todowrite', 'question', 'lsp', 'list',
      'external_directory', 'doom_loop', 'plan_enter', 'plan_exit', 'execute', 'workflow_tool_approval',
    ]
    const permission = {
      '*': 'deny',
      'read': { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' },
      'grep': 'allow',
      'glob': 'allow',
      ...Object.fromEntries(denied.map(name => [name, 'deny'])),
    }
    const readOnly = { default_agent: 'dsh-read-only', lsp: false, agent: { 'dsh-read-only': { mode: 'primary', permission } } }
    expect(config()).toEqual(readOnly)
    expect(JSON.parse(ACP_AGENTS.opencode.launch(undefined).env.OPENCODE_PERMISSION!)).toEqual(permission)
    expect(config('anthropic/claude')).toEqual({ ...readOnly, model: 'anthropic/claude' })
    expect(ACP_AGENTS.opencode.requiredConfig).toEqual({ mode: 'dsh-read-only' })
  })

  it.each([
    ['by name after a wildcard', { '*': 'allow', 'bash': 'allow', 'edit': 'allow' }],
    ['by name alone', { bash: { '*': 'allow' }, edit: 'allow', webfetch: 'allow', task: 'allow', external_directory: 'allow' }],
    ['by a wildcard after the names', { bash: 'allow', edit: { 'src/*': 'allow' }, '*': 'allow' }],
  ])('stays read-only when a configuration file that OpenCode merges first allows tools %s', (_case, permission) => {
    const { default_agent: name, agent } = JSON.parse(
      ACP_AGENTS.opencode.launch(undefined).env.OPENCODE_CONFIG_CONTENT!,
    ) as { default_agent: string; agent: Record<string, { permission: Rules }> }
    const merged = mergeRules(permission, agent[name]!.permission)
    for (const tool of ['bash', 'edit', 'task', 'webfetch', 'websearch', 'skill', 'external_directory', 'mcp_tool']) {
      expect(decide(merged, tool, 'src/a.ts'), tool).toBe('deny')
    }
    expect(decide(merged, 'read', '.env')).toBe('deny')
  })

  it('ships a Grok profile that offers reading and searching only', () => {
    const profile = readFileSync(profilePath(ACP_AGENTS.grok.launch(undefined).args), 'utf8')
    expect(profile).toMatch(/^tools: Read, Grep$/mu)
    expect(profile).toMatch(/^disallowedTools: search_tool, use_tool$/mu)
    expect(profile).toMatch(/^permission_mode: default$/mu)
    expect(profile).toMatch(/^mcpInheritance: none$/mu)
  })
})
