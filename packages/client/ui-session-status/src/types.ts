/** Browser-safe Session reading state, Remote requests, and the Desktop Session reminder bridge. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Session transition a Desktop reminder reports. */
export type DesktopSessionAttentionKind = 'completed' | 'failed' | 'needs-input'

/** Renderer facts the Desktop shell validates before it presents a Session reminder. */
export interface DesktopSessionAttentionRequest {
  readonly kind: DesktopSessionAttentionKind
  readonly sessionId: SessionId
  /** Session display title; the system notification shows it, including on a lock screen. */
  readonly title: string
}

/** Desktop preload operations for Session reminders; Web clients have no such bridge. */
export interface DesktopSessionAttentionBridge {
  /**
   * Ask the shell for a native reminder; the shell validates the sender and every field.
   * @param request - Session transition to present.
   * @returns settles once the shell has presented or skipped the reminder; rejects an invalid request.
   */
  notify(request: DesktopSessionAttentionRequest): Promise<void>
  /**
   * Observe reminder clicks that activated this application window.
   * @param listener - receives the Session whose reminder was clicked.
   * @returns unsubscribe.
   */
  subscribe(listener: (sessionId: SessionId) => void): () => void
}

/** Host-confirmed reading state for one Session; turn numbers survive log-format migrations. */
export interface SessionReadState {
  readonly sessionId: SessionId
  /** Latest turn that ended while this Host served the Session; 0 when none did. */
  readonly completedTurn: number
  /** Whether {@link SessionReadState.completedTurn} ended with an execution error; older history reads as success. */
  readonly failed: boolean
  readonly readTurn: number
  readonly manualUnread: boolean
}

/** Explicit marks replace the manual reminder; automatic acknowledgements only advance the read position. */
export type SessionReadAction =
  | { readonly type: 'unread' }
  | { readonly type: 'read' | 'acknowledge'; readonly throughTurn: number }

/** Reconnect baseline followed by complete replacement records. */
export type SessionReadFrame =
  | { readonly type: 'baseline'; readonly items: readonly SessionReadState[] }
  | { readonly type: 'changed'; readonly state: SessionReadState }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested Session does not exist. */
    'session-status/not-found': { readonly sessionId: SessionId }
    /** Reading state could not be updated; the previous value remains visible. */
    'session-status/unavailable': {}
  }
}
