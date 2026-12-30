/** Per-browser choice to show Session reminders as browser notifications; the permission it relies on is per site. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Stored browser reminder choice. */
export interface BrowserAttentionPreferences {
  /** Whether the person turned browser reminders on. */
  readonly enabled: boolean
}

/** Local storage key of the stored choice. */
const PREFERENCES_KEY = 'dsh.sessionAttention.preferences'

/**
 * Create the browser reminder preference, persisted in this browser's local storage and off until the person turns it
 * on in General settings. A stored value without a boolean `enabled` reads as off and is overwritten.
 * @returns a store that rehydrates the stored choice while it is constructed.
 */
export function createBrowserAttentionPreferences(): SnapshotStore<BrowserAttentionPreferences> {
  const store = createSnapshotStore<BrowserAttentionPreferences>({ enabled: false }, {
    persist: { name: PREFERENCES_KEY },
  })
  // The store rehydrates local storage without checking its shape, and another page or version may have written it.
  if (!hasPreferencesShape(store.getSnapshot())) store.set({ enabled: false })
  return store
}

/**
 * Check a rehydrated value.
 * @param value - value read back from local storage.
 * @returns whether it is an object with a boolean `enabled`.
 */
function hasPreferencesShape(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'enabled' in value && typeof value.enabled === 'boolean'
}
