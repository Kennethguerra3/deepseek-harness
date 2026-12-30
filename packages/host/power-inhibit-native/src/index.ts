/**
 * Platform backends of the sleep hold: a Win32 power request on Windows, `caffeinate` on macOS, and `systemd-inhibit`
 * on Linux. Other systems register none, and the hold reports `unsupported`.
 *
 * @module @deepseek-ai/dsh-power-inhibit-native
 */
import type { Context } from '@deepseek-ai/cordis'
import { registerPlatformBackend } from './platform.ts'

/** The sleep hold service the backend registers with. */
export const inject = ['powerInhibit']

/**
 * Register this computer's backend.
 * @param ctx - plugin context with the sleep hold service.
 */
export function apply(ctx: Context): void {
  registerPlatformBackend(ctx, process.platform, process.pid, process.env)
}
