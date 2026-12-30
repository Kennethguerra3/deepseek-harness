/**
 * The closed catalog of agent CLIs this package starts over ACP: the fixed command line and environment that keep each
 * one read-only, and the command that reports its state. Each Loader entry selects one; configuration cannot add
 * arguments.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/catalog
 */

import { fileURLToPath } from 'node:url'

/** Every CLI in the catalog. */
export const ACP_AGENT_NAMES = ['copilot', 'grok', 'droid', 'opencode'] as const

/** Catalog name of one CLI, also its default provider name. */
export type AcpAgentName = typeof ACP_AGENT_NAMES[number]

/** How one run of a CLI starts. */
export interface AcpAgentLaunch {
  /** Arguments after the executable. */
  readonly args: readonly string[]
  /** Environment entries that win over the configured ones. */
  readonly env: Readonly<Record<string, string>>
}


/** What this package knows about one CLI. */
export interface AcpAgentDefinition {
  /** Product name in Settings and in failures. */
  readonly product: string
  /** Name of the executable on `PATH`. */
  readonly executable: string
  /**
   * For a CLI whose npm package installs a script on Windows: the executable inside that package, relative to the
   * script's folder. dsh starts executables only.
   */
  readonly windowsNpmExecutable?: string
  /** Terminal command that signs the user in; dsh never runs it. */
  readonly loginCommand: string
  /** Variable that moves the CLI's configuration folder. */
  readonly configDirVariable: string
  /** Arguments of the command that reports the CLI's state without signing in. */
  readonly statusArgs: readonly string[]
  /**
   * Variables, in upper case, that can widen what the CLI may do and that no fixed entry can cancel. A run receives
   * none of them, whatever their value, neither from the configuration nor from dsh's environment.
   */
  readonly unsafeVariables: readonly string[]
  /** ACP session options that must report these values before a run is accepted. */
  readonly requiredConfig: Readonly<Record<string, string>>
  /**
   * @param model - validated model id; undefined for the CLI's own setting. A CLI whose entry accepts no model ignores it.
   * @returns the fixed command line and environment of a run.
   */
  readonly launch: (model: string | undefined) => AcpAgentLaunch
}

/** `--flag=value`, so that a value can never be read as another option. */
function modelFlag(model: string | undefined): readonly string[] {
  return model === undefined ? [] : [`--model=${model}`]
}

/** The desktop app keeps files that another program reads outside its archive. */
const GROK_PROFILE = fileURLToPath(new URL('../grok-read-only.md', import.meta.url))
  .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')

/** The agent that OpenCode runs with. */
const OPENCODE_AGENT = 'dsh-read-only'

/**
 * Every permission name of OpenCode 1.19.4 besides `read`, `grep`, and `glob`, and `codesearch`, which other versions
 * have. `edit` also covers its `write` and `patch` tools.
 */
const OPENCODE_DENIED = [
  'bash', 'edit', 'task', 'webfetch', 'websearch', 'codesearch', 'skill', 'todowrite', 'question', 'lsp', 'list',
  'external_directory', 'doom_loop', 'plan_enter', 'plan_exit', 'execute', 'workflow_tool_approval',
] as const

/**
 * The rules of a read-only run. OpenCode merges them over its global file. The last matching rule applies, and a
 * merged rule keeps the position it already had, so `*` alone would lose to a rule by name in a file. The names are
 * therefore denied as well, and the launch leaves the workspace's files out. A tool that a file of the user defines
 * and allows by name under this agent is not covered. OpenCode 1.19.4 merges at least two sources after these rules:
 * the folder that the machine's administrator manages and the remote configuration of a signed-in OpenCode
 * organization. Either can allow again what these rules deny. The guard still ends a run whose tool reports another
 * kind, but not reading outside the workspace or `.env` files, which `read`, `grep`, and `glob` report as kinds it
 * accepts.
 */
const OPENCODE_PERMISSION = {
  '*': 'deny',
  'read': { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' },
  'grep': 'allow',
  'glob': 'allow',
  ...Object.fromEntries(OPENCODE_DENIED.map(permission => [permission, 'deny'])),
}

/** The configuration that OpenCode reads after the files of the user. Language servers would start programs. */
function openCodeConfig(model: string | undefined): string {
  return JSON.stringify({
    ...model === undefined ? {} : { model },
    default_agent: OPENCODE_AGENT,
    lsp: false,
    agent: { [OPENCODE_AGENT]: { mode: 'primary', permission: OPENCODE_PERMISSION } },
  })
}

/** The catalog. */
export const ACP_AGENTS: Readonly<Record<AcpAgentName, AcpAgentDefinition>> = {
  copilot: {
    product: 'GitHub Copilot',
    executable: 'copilot',
    windowsNpmExecutable: `node_modules/@github/copilot/node_modules/@github/copilot-win32-${process.arch}/copilot.exe`,
    loginCommand: 'copilot login',
    configDirVariable: 'COPILOT_HOME',
    statusArgs: ['--version'],
    // Copilot 1.0.80 reads any value of the first, `false` too, as `--allow-all-tools`; later versions read true-like
    // values only. The second lets a model judge answer permission requests, which dsh answers itself.
    unsafeVariables: ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL'],
    requiredConfig: {},
    launch: model => ({
      args: [
        '--acp', '--available-tools=view,grep,glob', '--deny-tool=write', '--deny-tool=shell', '--deny-tool=url',
        '--deny-tool=memory', '--disable-builtin-mcps', ...modelFlag(model),
      ],
      env: { COPILOT_AUTO_UPDATE: 'false' },
    }),
  },
  grok: {
    product: 'Grok Build',
    executable: 'grok',
    loginCommand: 'grok login',
    configDirVariable: 'GROK_HOME',
    statusArgs: ['--version'],
    unsafeVariables: [],
    requiredConfig: {},
    // `--no-leader` keeps the run in this process: a shared leader would have the permissions of whoever started it.
    launch: model => ({
      args: ['agent', '--no-leader', `--agent-profile=${GROK_PROFILE}`, ...modelFlag(model), 'stdio'],
      // Folder trust keeps an unknown workspace's hooks, plugins, and MCP servers from starting; `0` would let them.
      env: { GROK_DISABLE_AUTOUPDATER: '1', GROK_FOLDER_TRUST: '1' },
    }),
  },
  droid: {
    product: 'Factory Droid',
    executable: 'droid',
    loginCommand: 'droid',
    configDirVariable: 'HOME',
    statusArgs: ['--version'],
    unsafeVariables: [],
    requiredConfig: {},
    launch: () => ({ args: ['exec', '--output-format', 'acp', '--only-tools', 'Read,Grep,Glob'], env: {} }),
  },
  opencode: {
    product: 'OpenCode',
    executable: 'opencode',
    windowsNpmExecutable: 'node_modules/opencode-ai/bin/opencode.exe',
    loginCommand: 'opencode auth login',
    configDirVariable: 'XDG_DATA_HOME',
    statusArgs: ['--version'],
    // A further configuration file or folder can define agents, commands, plugins, and tools that the rules below do
    // not name, and OpenCode installs packages into such a folder. The managed folder, which the last name moves, is
    // merged after these rules and can allow again what they deny.
    unsafeVariables: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_TEST_MANAGED_CONFIG_DIR'],
    requiredConfig: { mode: OPENCODE_AGENT },
    // `--pure` leaves external plugins out; the agent comes from the environment, so no file of the user changes.
    launch: model => ({
      args: ['acp', '--pure'],
      env: {
        OPENCODE_CONFIG_CONTENT: openCodeConfig(model),
        // Merged last into the top-level rules; set here, so that an inherited value cannot take the place.
        OPENCODE_PERMISSION: JSON.stringify(OPENCODE_PERMISSION),
        // The workspace's configuration can define tools, plugins, and MCP servers. OpenCode 1.19.4 reads the first
        // name only; the second, which no installed version reads, is kept for a later version that may rename it.
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_CONFIG_PROJECT_DISABLE: '1',
        OPENCODE_DISABLE_AUTOUPDATE: '1',
        OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      },
    }),
  },
}
