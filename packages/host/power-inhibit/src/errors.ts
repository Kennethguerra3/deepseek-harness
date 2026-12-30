/** Machine-routable failures of the sleep hold. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link PowerInhibitError} code:
 * - `POWER_INHIBIT_UNSUPPORTED` — the backend has no working way to prevent sleep on this computer, such as a Linux
 *   host without `systemd-inhibit`. The service stops asking that backend and reports `unsupported`.
 * - `POWER_INHIBIT_FAILED` — the backend could not take the hold. Sessions keep running; the service reports `failed`
 *   and tries again when the next run starts. The original failure is the error's `cause`.
 * - `POWER_INHIBIT_LOST` — a hold the backend had taken ended on its own, such as its helper process exiting.
 * - `POWER_INHIBIT_BACKEND_DUPLICATE` — a second backend registered while another one is registered.
 */
export const POWER_INHIBIT_ERROR_CODES = [
  'POWER_INHIBIT_UNSUPPORTED',
  'POWER_INHIBIT_FAILED',
  'POWER_INHIBIT_LOST',
  'POWER_INHIBIT_BACKEND_DUPLICATE',
] as const

/** One code from {@link POWER_INHIBIT_ERROR_CODES}. */
export type PowerInhibitErrorCode = typeof POWER_INHIBIT_ERROR_CODES[number]

/** Sleep hold failure carrying a stable {@link PowerInhibitErrorCode}. */
export class PowerInhibitError extends HarnessError {
  override readonly code: PowerInhibitErrorCode

  /**
   * @param message - names the backend, what failed, and what still works.
   * @param code - the failure class consumers route on.
   * @param options - the original failure as `cause`, when this error explains one.
   */
  constructor(message: string, code: PowerInhibitErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'PowerInhibitError'
    this.code = code
  }
}
