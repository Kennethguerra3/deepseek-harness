/** Contract between the sleep hold service, its platform backend, and its readers. @module */

/**
 * What the sleep hold is doing now:
 * - `disabled` — the setting is off; no hold is taken.
 * - `unsupported` — no backend is registered, or the registered one reports no working way to prevent sleep.
 * - `idle` — the setting is on and no session is running, so no hold is taken.
 * - `active` — a session is running and the backend holds the computer awake.
 * - `failed` — the last attempt to take or keep the hold failed; sessions keep running and the computer may sleep.
 */
export type PowerInhibitState = 'disabled' | 'unsupported' | 'idle' | 'active' | 'failed'

/** One hold taken by a backend. */
export interface PowerInhibitLock {
  /** End the hold. Safe to call after the backend reported the hold lost. */
  release(): Promise<void>
}

/** Platform mechanism that keeps the computer out of automatic sleep. The display may still turn off. */
export interface PowerInhibitBackend {
  /** Short mechanism name used in logs, such as `win32-power-request`. */
  readonly name: string
  /**
   * Take one hold.
   * @param reason - text the operating system may show for the hold.
   * @param onLost - called at most once when the hold ends without {@link PowerInhibitLock.release}.
   * @returns the taken hold.
   * @throws PowerInhibitError with `POWER_INHIBIT_UNSUPPORTED` when this computer has no working mechanism, or any
   *   other failure when the hold could not be taken.
   */
  acquire(reason: string, onLost: (cause: Error) => void): Promise<PowerInhibitLock>
}
