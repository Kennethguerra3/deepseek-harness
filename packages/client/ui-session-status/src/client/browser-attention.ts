/**
 * Browser Notification API presentation of Session reminders for windows without the Desktop bridge. The person turns
 * it on from General settings; the permission prompt opens only from that switch, never on load.
 */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DesktopSessionAttentionKind, DesktopSessionAttentionRequest } from '../types.ts'
import type { SessionAttentionSink } from './attention.ts'
import type { BrowserAttentionPreferences } from './attention-preference.ts'

/** Maximum title length, in Unicode code points, shown in a notification; the Desktop shell applies the same limit. */
const MAX_SESSION_TITLE_LENGTH = 100
/** Maximum live notifications; a new one past this count closes the oldest, as the Desktop shell does. */
const MAX_LIVE_REMINDERS = 8

/** One presented browser notification. */
export interface BrowserNotification {
  onclick: ((event: Event) => void) | null
  onclose: ((event: Event) => void) | null
  onerror: ((event: Event) => void) | null
  close(): void
}

/** Members of the browser `Notification` constructor this sink uses. */
export interface BrowserNotificationApi {
  readonly permission: NotificationPermission
  requestPermission(): Promise<NotificationPermission>
  new (title: string, options: NotificationOptions): BrowserNotification
}

/** Window facts and operations the browser sink reads; {@link currentBrowserEnvironment} supplies the real ones. */
export interface BrowserAttentionEnvironment {
  /** Notification API; undefined where the browser has none. */
  readonly notifications: BrowserNotificationApi | undefined
  /** Whether the page runs in a secure context (HTTPS or localhost), which the Notification API requires. */
  readonly secure: boolean
  /** @returns whether this tab is visible and has focus. */
  focused(): boolean
  /** Ask the browser to bring this tab forward. */
  focus(): void
  /**
   * Observe this window gaining focus.
   * @param listener - called on each window focus.
   * @returns unsubscribe.
   */
  onFocus(listener: () => void): () => void
}

/** Why browser reminders can or cannot be offered in this window. */
export type BrowserAttentionAvailability = 'available' | 'insecure' | 'unsupported'

/** Browser reminder state shown by the General settings row. */
export interface BrowserAttentionState {
  /** `insecure` takes precedence: insecure origins cannot use notifications even where the API exists. */
  readonly availability: BrowserAttentionAvailability
  /** Site permission last read from the browser; `default` while reminders are unavailable. */
  readonly permission: NotificationPermission
  /** Stored preference; reminders appear only while it is on and the permission is `granted`. */
  readonly enabled: boolean
  /** Whether a permission prompt opened by the switch still waits for the person. */
  readonly requesting: boolean
}

interface LiveReminder {
  readonly kind: DesktopSessionAttentionKind
  readonly notification: BrowserNotification
}

/**
 * Read the current window's Notification API, secure-context flag, and focus.
 * @returns the environment of this window.
 */
export function currentBrowserEnvironment(): BrowserAttentionEnvironment {
  return {
    notifications: 'Notification' in globalThis ? globalThis.Notification : undefined,
    secure: globalThis.isSecureContext,
    focused: () => document.visibilityState === 'visible' && document.hasFocus(),
    focus: () => { window.focus() },
    onFocus: (listener) => {
      window.addEventListener('focus', listener)
      return () => { window.removeEventListener('focus', listener) }
    },
  }
}

/**
 * Session reminder sink over the browser Notification API. A reminder appears only while the stored preference is on,
 * the site permission is `granted`, and this tab is hidden or unfocused. Each Session keeps at most one notification,
 * tagged with its id: a reminder of another kind replaces it and one of the same kind is skipped. Window focus and
 * plugin disposal close every live notification; a click closes them all, focuses this tab, and reports the Session.
 */
export class BrowserAttention implements SessionAttentionSink {
  private readonly live = new Map<SessionId, LiveReminder>()
  private readonly openListeners = new Set<(sessionId: SessionId) => void>()
  private readonly store: SnapshotStore<BrowserAttentionState>
  private requesting = false
  /** Row state; the reference changes only when a field changes. */
  readonly state: HostObservable<BrowserAttentionState>

  /**
   * @param ctx - Client plugin whose disposal closes live notifications and stops following focus.
   * @param preferences - Stored per-browser choice.
   * @param body - Localized notification body for each transition, read when a notification appears.
   * @param environment - Window facts and operations.
   */
  constructor(
    ctx: Context,
    private readonly preferences: SnapshotStore<BrowserAttentionPreferences>,
    private readonly body: (kind: DesktopSessionAttentionKind) => string,
    private readonly environment: BrowserAttentionEnvironment,
  ) {
    const store = createSnapshotStore(this.read())
    this.store = store
    this.state = { getSnapshot: () => store.getSnapshot(), subscribe: listener => store.subscribe(listener) }
    ctx.effect(() => {
      const disposePreferences = preferences.subscribe(() => { this.refresh() })
      // A person returning from the browser's site settings focuses the window, so focus also re-reads the permission.
      const disposeFocus = this.api() === undefined ? () => {} : environment.onFocus(() => {
        this.clear()
        this.refresh()
      })
      return () => {
        disposePreferences()
        disposeFocus()
        this.clear()
      }
    }, 'session-status: browser attention')
  }

  /**
   * Present a reminder; never rejects. A browser whose Notification constructor throws, as mobile browsers do, skips
   * the reminder and reports it to the console.
   * @param request - Session transition to present.
   * @returns settles after the reminder is presented or skipped.
   */
  notify(request: DesktopSessionAttentionRequest): Promise<void> {
    this.present(request)
    return Promise.resolve()
  }

  /**
   * Observe notification clicks.
   * @param listener - receives the Session whose notification was clicked.
   * @returns unsubscribe.
   */
  subscribe(listener: (sessionId: SessionId) => void): () => void {
    this.openListeners.add(listener)
    return () => { this.openListeners.delete(listener) }
  }

  /**
   * Turn browser reminders on or off. Turning them on without the `granted` permission asks the browser for it, so
   * call this only from the person's click; a refused or dismissed prompt leaves reminders off.
   * @param enabled - requested preference.
   */
  setEnabled(enabled: boolean): void {
    if (!enabled) {
      this.preferences.set({ enabled: false })
      return
    }
    const api = this.api()
    if (api === undefined || this.requesting) return
    if (api.permission === 'granted') {
      this.preferences.set({ enabled: true })
      return
    }
    this.requesting = true
    this.refresh()
    void api.requestPermission().then((permission) => {
      if (permission === 'granted') this.preferences.set({ enabled: true })
    }, (error: unknown) => {
      console.warn('session-status: notification permission request failed', error)
    }).finally(() => {
      this.requesting = false
      this.refresh()
    })
  }

  private present(request: DesktopSessionAttentionRequest): void {
    const api = this.api()
    if (api === undefined || api.permission !== 'granted' || !this.preferences.getSnapshot().enabled) return
    if (this.environment.focused()) return
    const previous = this.live.get(request.sessionId)
    if (previous?.kind === request.kind) return
    if (previous !== undefined) this.close(request.sessionId, previous.notification)
    let notification: BrowserNotification
    try {
      // Code points keep a surrogate pair whole at the cut.
      const title = Array.from(request.title.trim()).slice(0, MAX_SESSION_TITLE_LENGTH).join('')
      notification = new api(title, { body: this.body(request.kind), tag: request.sessionId })
    } catch (error) {
      console.warn('session-status: browser notification unavailable', error)
      return
    }
    for (const [sessionId, entry] of this.live) {
      if (this.live.size < MAX_LIVE_REMINDERS) break
      this.close(sessionId, entry.notification)
    }
    this.live.set(request.sessionId, { kind: request.kind, notification })
    notification.onclick = () => { this.open(request.sessionId) }
    notification.onclose = () => { this.retire(request.sessionId, notification) }
    notification.onerror = () => { this.retire(request.sessionId, notification) }
  }

  private open(sessionId: SessionId): void {
    this.clear()
    this.environment.focus()
    for (const listener of [...this.openListeners]) listener(sessionId)
  }

  /** The Notification API when this window may use it. */
  private api(): BrowserNotificationApi | undefined {
    return this.environment.secure ? this.environment.notifications : undefined
  }

  private read(): BrowserAttentionState {
    const api = this.api()
    let availability: BrowserAttentionAvailability = 'available'
    if (!this.environment.secure) availability = 'insecure'
    else if (api === undefined) availability = 'unsupported'
    return {
      availability,
      permission: api?.permission ?? 'default',
      enabled: this.preferences.getSnapshot().enabled,
      requesting: this.requesting,
    }
  }

  private refresh(): void {
    const next = this.read()
    const current = this.store.getSnapshot()
    if (next.availability === current.availability && next.permission === current.permission
      && next.enabled === current.enabled && next.requesting === current.requesting) return
    this.store.set(next)
  }

  private clear(): void {
    for (const [sessionId, entry] of this.live) this.close(sessionId, entry.notification)
  }

  /**
   * Forget the live notification of `sessionId`; a later click or close of it does nothing. Only the live notification
   * keeps handlers, so its own events are the only callers besides {@link BrowserAttention.close}.
   */
  private retire(sessionId: SessionId, notification: BrowserNotification): void {
    this.live.delete(sessionId)
    notification.onclick = null
    notification.onclose = null
    notification.onerror = null
  }

  private close(sessionId: SessionId, notification: BrowserNotification): void {
    this.retire(sessionId, notification)
    notification.close()
  }
}
