/**
 * Find an agent CLI that a person installed on `PATH`, for a status check that Settings starts while no plugin of the
 * CLI is loaded.
 */

import { posix, win32, type PlatformPath } from 'node:path'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

/** Where a lookup searches. */
export interface PathLookup {
  /** The service that checks each candidate file. */
  readonly subprocess: Pick<SubprocessRuntime, 'resolveExecutable'>
  /** The Host's operating system, whose path rules apply. */
  readonly platform: NodeJS.Platform
  /** dsh's own environment, whose `PATH` is searched. */
  readonly env: Readonly<NodeJS.ProcessEnv>
}

/** The Rust target names of the Windows architectures that Codex publishes a native CLI for. */
const CODEX_WINDOWS_TARGETS: Readonly<Partial<Record<string, string>>> = {
  x64: 'x86_64-pc-windows-msvc',
  arm64: 'aarch64-pc-windows-msvc',
}

function pathOf(platform: NodeJS.Platform): PlatformPath {
  return platform === 'win32' ? win32 : posix
}

/**
 * Look a bare command up in the absolute folders of dsh's `PATH`. An empty or relative entry would search the folder
 * dsh runs in, which can be an untrusted workspace, and Settings starts these checks without a request.
 * @param lookup - the service, platform, and environment.
 * @param command - a bare name, or an absolute path to check.
 * @param signal - ends the lookup.
 * @param pathext - on Windows, the extensions to try, such as `.COM;.EXE`; omitted for the service's default.
 * @returns the absolute path, or undefined when no folder holds an executable of that name.
 * @throws the lookup's failure other than a missing executable, or the signal's reason when it aborts.
 */
export async function findOnPath(
  lookup: PathLookup, command: string, signal: AbortSignal, pathext?: string,
): Promise<string | undefined> {
  const { subprocess, platform, env } = lookup
  const path = pathOf(platform)
  const isPath = (name: string): boolean => (platform === 'win32' ? name.toUpperCase() : name) === 'PATH'
  const folders = (Object.entries(env).find(([name]) => isPath(name))?.[1] ?? '')
    .split(path.delimiter).filter(folder => path.isAbsolute(folder))
  if (folders.length === 0 && !path.isAbsolute(command)) return undefined
  try {
    return await subprocess.resolveExecutable(
      command, { PATH: folders.join(path.delimiter), ...pathext === undefined ? {} : { PATHEXT: pathext } }, signal,
    )
  } catch (error: unknown) {
    signal.throwIfAborted()
    if (error instanceof SubprocessExecutableNotFoundError) return undefined
    throw error
  }
}

/**
 * Find the Codex CLI a person installed. On Windows dsh starts `.exe` and `.com` files only; npm installs `codex.cmd`,
 * whose package keeps the native CLI of the Host's architecture in a folder beside it, so the script is neither read
 * nor run.
 * @param lookup - the service, platform, and environment.
 * @param arch - the Host's architecture, which names the native package on Windows.
 * @param signal - ends the lookup.
 * @returns the absolute path, or undefined when Codex is not installed where dsh looks.
 * @throws the lookup's failure other than a missing executable, or the signal's reason when it aborts.
 */
export async function locateCodex(lookup: PathLookup, arch: string, signal: AbortSignal): Promise<string | undefined> {
  if (lookup.platform !== 'win32') return findOnPath(lookup, 'codex', signal)
  const found = await findOnPath(lookup, 'codex', signal, '.COM;.EXE')
  const target = CODEX_WINDOWS_TARGETS[arch]
  if (found !== undefined || target === undefined) return found
  const script = await findOnPath(lookup, 'codex', signal, '.CMD')
  if (script === undefined) return undefined
  const native = `node_modules/@openai/codex/node_modules/@openai/codex-win32-${arch}/vendor/${target}/bin/codex.exe`
  return findOnPath(lookup, win32.join(win32.dirname(script), native), signal)
}
