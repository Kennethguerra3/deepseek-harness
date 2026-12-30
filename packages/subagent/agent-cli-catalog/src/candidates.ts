/**
 * The catalog of agent CLIs that official bundles run: for each, the product, the read-only status command on the CLI
 * that an installed bundle ships or that a person installed, where its subscription's usage limits come from, and the
 * bundles and rows that turn its uses on.
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AgentCliAccountProvider, AgentCliActivation, AgentCliCandidate, AgentCliId, AgentCliRole,
} from '@deepseek-ai/dsh-agent-accounts'
import {
  ANTIGRAVITY_CONFIG_DIR_VARIABLE, ANTIGRAVITY_LOGIN_COMMAND, ANTIGRAVITY_PRODUCT, ANTIGRAVITY_STATUS_ARGS, ANTIGRAVITY_USAGE_ARGS,
  antigravityScriptOnly, readAntigravityQuota, readAntigravityStatus,
} from '@deepseek-ai/dsh-agent-accounts/antigravity'
import { ClaudeCodeAccount, claudeCodeExecutable } from '@deepseek-ai/dsh-agent-accounts/claude-code'
import {
  CODEX_HOME_VARIABLE, CODEX_LOGIN_COMMAND, CODEX_PRODUCT, CODEX_STATUS_ARGS, readCodexStatus, setsCodexHome,
} from '@deepseek-ai/dsh-agent-accounts/codex'
import { ON_DEMAND_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { AcpAgentAccount } from '@deepseek-ai/dsh-subagent-acp-agents/account'
import { ACP_AGENT_NAMES, ACP_AGENTS, type AcpAgentName } from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import { locateAgent } from '@deepseek-ai/dsh-subagent-acp-agents/executable'
import { findOnPath, locateCodex, type PathLookup } from './locate.ts'

/** The bundles that run a catalog CLI, by package name. */
export const CATALOG_BUNDLES = {
  claudeCodeRoute: '@deepseek-ai/dsh-llm-claude-code',
  claudeCodeSubagent: '@deepseek-ai/dsh-subagent-claude-code',
  codexRoute: '@deepseek-ai/dsh-llm-codex',
  codex: '@deepseek-ai/dsh-subagent-codex',
  antigravity: '@deepseek-ai/dsh-subagent-antigravity',
  acpAgentRoutes: '@deepseek-ai/dsh-llm-agent-cli',
  acpAgents: '@deepseek-ai/dsh-subagent-acp-agents',
} as const

/** What the catalog needs from the Host. */
export interface CatalogOptions extends PathLookup {
  /** The Host's architecture, which names a native package on Windows. */
  readonly arch: string
  /** Termination grace in milliseconds of each status command's process range. */
  readonly graceMs: number
  /** Finds the Claude Code CLI that a request of the Claude Code model route starts; undefined while none is installed. */
  readonly locateClaudeCode: () => string | undefined
}

/**
 * Locate the Claude Code CLI that a request of the model route starts: the Agent SDK beside the route's package, which
 * the installation ships even while the route is off.
 * @param resolve - module resolution anchored at this package.
 * @returns the absolute executable path, or undefined when the route's package or the SDK's platform package is absent.
 * @throws when the route's package resolves and the SDK it depends on does not.
 */
export function locateRouteClaudeCode(resolve: (specifier: string) => string): string | undefined {
  let anchor: string
  try {
    anchor = resolve(`${CATALOG_BUNDLES.claudeCodeRoute}/package.json`)
  } catch (_routeNotInstalled) {
    // An installation without the route reports Claude Code as not installed.
    return undefined
  }
  return claudeCodeExecutable(anchor)
}

const ON_DEMAND: ReadonlySet<string> = new Set(ON_DEMAND_BUNDLES)

/** The option that the model route passes before `auth status`: the CLI reads no user or project settings. */
const NO_SETTING_SOURCES = '--setting-sources='

function candidateId(cli: string): AgentCliId {
  return brandString<AgentCliId>(`catalog:${cli}`)
}

function activation(bundle: string, role: AgentCliRole, row?: string): AgentCliActivation {
  return { bundle, ...row === undefined ? {} : { row }, role, onDemand: ON_DEMAND.has(bundle) }
}

/** A provider's registration with the product's activations; `customConfigDir` is read from it at each read. */
function candidate(provider: AgentCliAccountProvider, activations: readonly AgentCliActivation[]): AgentCliCandidate {
  const { quota } = provider
  return {
    id: provider.id,
    product: provider.product,
    loginCommand: provider.loginCommand,
    configDirVariable: provider.configDirVariable,
    get customConfigDir() { return provider.customConfigDir },
    activations,
    statusCommand: signal => provider.statusCommand(signal),
    readStatus: output => provider.readStatus(output),
    ...quota === undefined ? {} : { quota },
  }
}

/**
 * The Claude Code CLI as a request of the model route starts it, with dsh's own environment. Its usage limits arrive
 * with the route's requests, so the candidate shows that they come once the route has sent one.
 */
class ClaudeCodeCandidateAccount extends ClaudeCodeAccount {
  protected override readonly cliOptions = [NO_SETTING_SOURCES]
  readonly quota = { kind: 'requests' } as const
}

function codex({ arch, graceMs, ...lookup }: CatalogOptions): AgentCliAccountProvider {
  return {
    id: candidateId('codex'),
    product: CODEX_PRODUCT,
    loginCommand: CODEX_LOGIN_COMMAND,
    configDirVariable: CODEX_HOME_VARIABLE,
    get customConfigDir() { return setsCodexHome({}) },
    statusCommand: async (signal) => {
      const executable = await locateCodex(lookup, arch, signal)
      return executable === undefined ? undefined : { argv: [executable, ...CODEX_STATUS_ARGS], env: {}, graceMs }
    },
    readStatus: readCodexStatus,
  }
}

/**
 * The Antigravity CLI. `agy usage` prints the quota only when the user asks for it in Settings; on Windows its lookup
 * takes only `.com` and `.exe` files, so no script runs for it, and an installation that has only `agy.cmd` or
 * `agy.bat` fails with `AGENT_ACCOUNT_SCRIPT_ONLY`, which the registry logs.
 */
function antigravity({ graceMs, ...lookup }: CatalogOptions): AgentCliAccountProvider {
  const windows = lookup.platform === 'win32'
  return {
    id: candidateId('antigravity'),
    product: ANTIGRAVITY_PRODUCT,
    loginCommand: ANTIGRAVITY_LOGIN_COMMAND,
    configDirVariable: ANTIGRAVITY_CONFIG_DIR_VARIABLE,
    customConfigDir: false,
    statusCommand: async (signal) => {
      const executable = await findOnPath(lookup, 'agy', signal)
      return executable === undefined ? undefined : { argv: [executable, ...ANTIGRAVITY_STATUS_ARGS], env: {}, graceMs }
    },
    readStatus: readAntigravityStatus,
    quota: {
      kind: 'command',
      command: async (signal) => {
        const executable = await findOnPath(lookup, 'agy', signal, windows ? '.COM;.EXE' : undefined)
        if (executable !== undefined) return { argv: [executable, ...ANTIGRAVITY_USAGE_ARGS], env: {}, graceMs }
        if (windows && await findOnPath(lookup, 'agy', signal, '.CMD;.BAT') !== undefined) throw antigravityScriptOnly()
        return undefined
      },
      read: readAntigravityQuota,
    },
  }
}

/** An ACP CLI as its provider with the default configuration checks it: the same lookup, environment, and command. */
function acpAgent(name: AcpAgentName, { subprocess, platform, graceMs }: CatalogOptions): AgentCliAccountProvider {
  const agent = ACP_AGENTS[name]
  return new AcpAgentAccount({
    providerName: candidateId(name),
    agent: name,
    configuredEnv: {},
    env: agent.launch(undefined).env,
    graceMs,
    locate: signal => locateAgent(subprocess, { agent, configured: undefined, env: {} }, signal, platform),
  })
}

/**
 * Build the catalog's candidates: Claude Code, Codex, Antigravity, and the ACP CLIs, in that order. Each has the id
 * `catalog:<cli>` and checks its CLI with dsh's own environment: Claude Code with the CLI of the model route's Agent
 * SDK, the ACP CLIs with their provider's lookup, and Codex and Antigravity on the absolute folders of `PATH`. Claude
 * Code, Codex, and the ACP CLIs list their model route before their subagent. Antigravity has no model route because
 * its terms forbid using it as a model for another app. Claude Code reports its usage limits with the route's requests
 * and Antigravity with `agy usage`; the others report none that dsh reads.
 * @param options - the Host's lookup, platform, environment, architecture, and termination grace.
 * @returns one candidate per CLI, each with at least one activation.
 */
export function agentCliCandidates(options: CatalogOptions): AgentCliCandidate[] {
  const { graceMs, locateClaudeCode } = options
  return [
    candidate(new ClaudeCodeCandidateAccount(candidateId('claude-code'), () => ({}), graceMs, locateClaudeCode), [
      activation(CATALOG_BUNDLES.claudeCodeRoute, 'route'),
      activation(CATALOG_BUNDLES.claudeCodeSubagent, 'subagent'),
    ]),
    candidate(codex(options), [
      activation(CATALOG_BUNDLES.codexRoute, 'route', 'llm-codex'),
      activation(CATALOG_BUNDLES.codex, 'subagent'),
    ]),
    candidate(antigravity(options), [activation(CATALOG_BUNDLES.antigravity, 'subagent')]),
    ...ACP_AGENT_NAMES.map(name => candidate(acpAgent(name, options), [
      activation(CATALOG_BUNDLES.acpAgentRoutes, 'route', `llm-agent-cli-${name}`),
      activation(CATALOG_BUNDLES.acpAgents, 'subagent', `subagent-${name}`),
    ])),
  ]
}
