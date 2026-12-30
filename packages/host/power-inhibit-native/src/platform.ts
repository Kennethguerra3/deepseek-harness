/** Choice of the sleep hold backend per operating system, and its registration. @module */

import type { Context } from '@deepseek-ai/cordis'
import type { PowerInhibitBackend } from '@deepseek-ai/dsh-power-inhibit'
import { caffeinateCommand, commandBackend, systemdInhibitCommand } from './command.ts'
import { win32Backend } from './win32.ts'

/**
 * Choose the backend of one operating system.
 * @param platform - Node platform name.
 * @param pid - dsh process id, which the macOS helper waits on.
 * @param env - dsh's environment, whose `PATH` the Linux helper is looked up in.
 * @returns the backend, or undefined where none is supported.
 */
export function platformBackend(
  platform: NodeJS.Platform, pid: number, env: Readonly<NodeJS.ProcessEnv>,
): PowerInhibitBackend | undefined {
  switch (platform) {
    case 'win32': return win32Backend()
    case 'darwin': return commandBackend(caffeinateCommand(pid))
    case 'linux': return commandBackend(systemdInhibitCommand(env))
    default: return undefined
  }
}

/**
 * Register a platform's backend for as long as this plugin runs.
 * @param ctx - plugin context with the sleep hold service.
 * @param platform - Node platform name.
 * @param pid - dsh process id.
 * @param env - dsh's environment.
 */
export function registerPlatformBackend(
  ctx: Context, platform: NodeJS.Platform, pid: number, env: Readonly<NodeJS.ProcessEnv>,
): void {
  const backend = platformBackend(platform, pid, env)
  if (backend !== undefined) ctx.effect(() => ctx.powerInhibit.registerBackend(backend), 'power-inhibit-native: backend')
}
