/** Native reminders for Session transitions observed by the Desktop client. */
import { app, ipcMain, Notification, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  DesktopSessionAttentionKind, DesktopSessionAttentionRequest,
} from '@deepseek-ai/dsh-client-ui-session-status/types'
import { DESKTOP_IPC } from './ipc.ts'
import type { DesktopLocale, DesktopMessages } from './locale.ts'

type SessionId = DesktopSessionAttentionRequest['sessionId']

/** Maximum title length, in Unicode code points, accepted from the renderer before native presentation. */
const MAX_SESSION_TITLE_LENGTH = 100
/** Maximum opaque Session identifier length accepted over IPC. */
const MAX_SESSION_ID_LENGTH = 256
/**
 * Maximum live reminders. A live reminder keeps its native notification and click listener until click, focus, or
 * dismissal; a new reminder past this count closes the oldest one.
 */
const MAX_LIVE_REMINDERS = 8

/** Notification body for each reported transition. */
const BODY: Readonly<Record<DesktopSessionAttentionKind, keyof DesktopMessages>> = {
  completed: 'sessionAttentionCompleted',
  failed: 'sessionAttentionFailed',
  'needs-input': 'sessionAttentionNeedsInput',
}

interface LiveReminder {
  readonly kind: DesktopSessionAttentionKind
  readonly notification: Notification
}

/** Owns live Session reminders and the IPC handler for the primary application frame. */
export class DesktopSessionAttention {
  private readonly live = new Map<SessionId, LiveReminder>()
  private parent: BrowserWindow | undefined
  private bounce: number | undefined

  /**
   * @param locale - Current shell language, read when each reminder appears.
   * @param activate - Applies the shell's primary-window focus policy when a reminder is clicked; returns the main
   *   workspace window only when that policy activated it.
   * @param platform - Native attention target.
   */
  constructor(
    private readonly locale: () => DesktopLocale,
    private readonly activate: () => BrowserWindow | undefined,
    private readonly platform: string = process.platform,
  ) {}

  /**
   * Accept reminder requests from the primary application frame.
   * @param owner - Rejects a sender other than the main frame of the current primary window, then returns that window.
   * @returns disposer for the IPC handler and native reminders.
   */
  install(owner: (event: IpcMainInvokeEvent) => BrowserWindow): () => void {
    ipcMain.handle(DESKTOP_IPC.sessionAttentionNotify, (event, request: unknown) => {
      this.notify(owner(event), request)
    })
    return () => {
      ipcMain.removeHandler(DESKTOP_IPC.sessionAttentionNotify)
      this.clear()
    }
  }

  /**
   * Present a reminder for one Session while the primary window lacks focus. A reminder of another kind replaces that
   * Session's live reminder; one of the same kind is skipped.
   * @param parent - Owned primary window.
   * @param value - Untrusted IPC payload.
   * @throws HarnessError when the payload is not a valid request.
   */
  notify(parent: BrowserWindow, value: unknown): void {
    const request = validateRequest(value)
    if (parent.isFocused()) return
    this.watch(parent)
    const previous = this.live.get(request.sessionId)
    if (previous?.kind === request.kind) return
    if (previous !== undefined) this.close(request.sessionId, previous.notification)
    try {
      if (this.platform === 'win32') parent.flashFrame(true)
      if (this.platform === 'darwin' && this.bounce === undefined) this.bounce = app.dock?.bounce('informational')
    } catch (error) { console.warn('desktop session: attention unavailable', error) }
    try {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: request.title, body: this.locale().messages[BODY[request.kind]] })
      for (const [sessionId, entry] of this.live) {
        if (this.live.size < MAX_LIVE_REMINDERS) break
        this.close(sessionId, entry.notification)
      }
      this.live.set(request.sessionId, { kind: request.kind, notification })
      notification.once('click', () => { this.open(request.sessionId) })
      notification.on('close', (details) => {
        // A Windows toast that times out stays in the Action Center and still accepts a click.
        if (this.platform === 'win32' && details.reason === 'timedOut') return
        this.retire(request.sessionId, notification)
      })
      notification.once('failed', () => { this.retire(request.sessionId, notification) })
      notification.show()
    } catch (error) {
      const current = this.live.get(request.sessionId)
      if (current !== undefined) this.retire(request.sessionId, current.notification)
      console.warn('desktop session: notification unavailable', error)
    }
  }

  /** Close all reminders and release window attention. */
  clear(): void {
    for (const [sessionId, entry] of this.live) this.close(sessionId, entry.notification)
    const parent = this.parent
    this.parent = undefined
    if (parent === undefined) return
    parent.off('focus', this.clearAll)
    parent.off('closed', this.clearAll)
    try {
      if (this.platform === 'win32' && !parent.isDestroyed()) parent.flashFrame(false)
      if (this.bounce !== undefined) app.dock?.cancelBounce(this.bounce)
    } catch (error) { console.warn('desktop session: could not clear attention', error) }
    this.bounce = undefined
  }

  private readonly clearAll = (): void => { this.clear() }

  private watch(parent: BrowserWindow): void {
    if (this.parent === parent) return
    this.clear()
    this.parent = parent
    parent.on('focus', this.clearAll)
    parent.on('closed', this.clearAll)
  }

  /** Clear every reminder, then reveal the Session only in the window that raised it and the focus policy activated. */
  private open(sessionId: SessionId): void {
    const parent = this.parent
    this.clear()
    try {
      const window = this.activate()
      if (window === undefined || window !== parent || window.isDestroyed()) return
      window.webContents.send(DESKTOP_IPC.sessionAttentionOpen, sessionId)
    } catch (error) { console.warn('desktop session: could not open notification', error) }
  }

  /** Forget a reminder; without listeners, a later native click or close of it does nothing. */
  private retire(sessionId: SessionId, notification: Notification): void {
    if (this.live.get(sessionId)?.notification !== notification) return
    this.live.delete(sessionId)
    notification.removeAllListeners()
  }

  private close(sessionId: SessionId, notification: Notification): void {
    this.retire(sessionId, notification)
    try { notification.close() }
    catch (error) { console.warn('desktop session: could not close notification', error) }
  }
}

function validateRequest(value: unknown): DesktopSessionAttentionRequest {
  if (typeof value !== 'object' || value === null || !('kind' in value) || !('sessionId' in value) || !('title' in value)
    || !isAttentionKind(value.kind)
    || typeof value.sessionId !== 'string' || value.sessionId.length === 0 || value.sessionId.length > MAX_SESSION_ID_LENGTH
    || typeof value.title !== 'string' || value.title.trim().length === 0) {
    throw new HarnessError('desktop session: invalid attention request', 'DESKTOP_SESSION_ATTENTION_INVALID')
  }
  // Code points keep a surrogate pair whole at the cut.
  const title = Array.from(value.title.trim()).slice(0, MAX_SESSION_TITLE_LENGTH).join('')
  return { kind: value.kind, sessionId: value.sessionId as SessionId, title }
}

function isAttentionKind(kind: unknown): kind is DesktopSessionAttentionKind {
  return typeof kind === 'string' && Object.hasOwn(BODY, kind)
}
