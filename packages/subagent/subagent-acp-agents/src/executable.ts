/**
 * Find the executable of an agent CLI.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/executable
 */

import { dirname, extname, join, posix, win32, type PlatformPath } from 'node:path'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { AcpAgentDefinition } from './catalog.ts'
import { AcpAgentError } from './failure.ts'

/** Where to look for one CLI. */
export interface ExecutableLookup {
  readonly agent: AcpAgentDefinition
  /** Configured path or name; undefined for the CLI's usual name. */
  readonly configured: string | undefined
  /** The provider's explicit environment entries, whose `PATH` the lookup uses instead of dsh's own. */
  readonly env: Readonly<Record<string, string>>
}

/** The path rules of the Host, which a test can name instead of running on it. */
function pathOf(platform: NodeJS.Platform): PlatformPath {
  return platform === 'win32' ? win32 : posix
}

/**
 * The environment of a lookup, whose `PATH` holds absolute folders only: an empty or relative entry would search the
 * folder dsh runs in, which can be an untrusted workspace.
 * @returns undefined when no folder is left; a name must then not be looked up at all.
 */
function searchEnvironment(
  env: Readonly<Record<string, string>>, platform: NodeJS.Platform,
): Readonly<Record<string, string>> | undefined {
  const path = pathOf(platform)
  const isPath = (name: string): boolean => (platform === 'win32' ? name.toUpperCase() : name) === 'PATH'
  const value = Object.entries(env).findLast(([name]) => isPath(name))?.[1]
    ?? Object.entries(process.env).find(([name]) => isPath(name))?.[1]
  const folders = (value ?? '').split(path.delimiter).filter(folder => path.isAbsolute(folder))
  if (folders.length === 0) return undefined
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !isPath(name))), PATH: folders.join(path.delimiter) }
}

type Resolve = (command: string, env: Readonly<Record<string, string>>) => Promise<string | undefined>

/**
 * On Windows dsh starts `.exe` and `.com` files only, and npm installs a script; the package's own executable is
 * beside it, so the script is neither read nor run.
 */
async function resolveOnWindows({ agent, configured, env }: ExecutableLookup, resolve: Resolve): Promise<string | undefined> {
  const found = await resolve(configured ?? agent.executable, { ...env, PATHEXT: '.COM;.EXE' })
  if (found !== undefined || configured !== undefined || agent.windowsNpmExecutable === undefined) return found
  const script = await resolve(agent.executable, { ...env, PATHEXT: '.CMD' })
  return script === undefined ? undefined : resolve(join(dirname(script), agent.windowsNpmExecutable), env)
}

/**
 * Look a CLI up, for each run and each status check, so that installing it needs no restart.
 * @param subprocess - the service that searches the path the run would use.
 * @param lookup - the CLI and its configuration.
 * @param signal - ends the lookup.
 * @param platform - the Host's operating system.
 * @returns the absolute path.
 * @throws {@link AcpAgentError} when the CLI is not found, cannot be started on Windows, or the lookup fails; the
 * signal's reason when it aborts.
 */
export async function locateAgent(
  subprocess: Pick<SubprocessRuntime, 'resolveExecutable'>, lookup: ExecutableLookup, signal: AbortSignal,
  platform: NodeJS.Platform,
): Promise<string> {
  const { agent, configured, env } = lookup
  const resolve: Resolve = async (command, environment) => {
    const search = searchEnvironment(environment, platform)
    if (search === undefined && !pathOf(platform).isAbsolute(command)) return undefined
    try {
      return await subprocess.resolveExecutable(command, search ?? environment, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      if (error instanceof SubprocessExecutableNotFoundError) return undefined
      throw new AcpAgentError(
        `subagent-acp-agents: the lookup of the ${agent.product} CLI failed.`, 'ACP_AGENT_LOOKUP_FAILED', { cause: error },
      )
    }
  }
  const found = await (platform === 'win32'
    ? resolveOnWindows(lookup, resolve)
    : resolve(configured ?? agent.executable, env))
  if (found === undefined) {
    throw new AcpAgentError(
      `subagent-acp-agents: the ${agent.product} CLI is not installed where dsh looks for it. `
      + 'Ask the user to install it; do not install it yourself.',
      'ACP_AGENT_NOT_INSTALLED',
    )
  }
  if (platform === 'win32' && !['.exe', '.com'].includes(extname(found).toLowerCase())) {
    throw new AcpAgentError(
      `subagent-acp-agents: the configured ${agent.product} CLI is neither an .exe nor a .com file. `
      + 'Ask the user to correct `executable`; do not change it yourself.',
      'ACP_AGENT_NOT_EXECUTABLE',
    )
  }
  return found
}
