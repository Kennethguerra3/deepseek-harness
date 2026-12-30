/**
 * Client Session status plugin: the `uiSession:sessionStatus` service, the `useSessionStatus` root hook, reading, and
 * Session reminders through the Desktop bridge or, in a browser, the Notification API.
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: declares the `sessions` Controller service.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: declares the `locale` service.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only service merge for ctx.slots.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: declares the General settings item slots.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DesktopSessionAttentionKind } from '../types.ts'
import { installReading } from './read.ts'
import { UiSessionStatus } from './status.ts'
import { desktopAttention, installAttention, SessionAttentionRelay } from './attention.ts'
import { createBrowserAttentionPreferences } from './attention-preference.ts'
import { BrowserAttention, currentBrowserEnvironment } from './browser-attention.ts'
import { BrowserAttentionRow, type BrowserAttentionRowInjected } from './BrowserAttentionRow.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type SessionAttentionKey } from './locales.ts'

export type { SessionAttentionSink } from './attention.ts'
export type { SessionStatus, SessionStatusSnapshot, UiSessionStatus, UseSessionStatus } from './status.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Browser Session reminder settings and notification copy. */
    sessionAttention: SessionAttentionKey
  }
}

/** Required Controller, Remote, generated reading namespace, access, renderer, Session UI, and locale services. */
export const inject = ['locale', 'remote', 'remote:sessionStatus', 'remoteAccess', 'sessions', 'slots', 'uiSession']

/** Locale namespace of the browser reminder copy. */
const NS = 'sessionAttention'

/** Notification body for each reported transition. */
const BODY: Readonly<Record<DesktopSessionAttentionKind, SessionAttentionKey>> = {
  completed: 'body.completed',
  failed: 'body.failed',
  'needs-input': 'body.needsInput',
}

/**
 * Install `ctx.uiSession.sessionStatus`, publish it through the `useSessionStatus` root hook, follow Host reading
 * records into it, and send Session reminders to the Desktop bridge or, without one, to browser notifications.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  const attention = new SessionAttentionRelay()
  const status = new UiSessionStatus(ctx, ctx.sessions, ctx.uiSession.pendingInteractions, attention)
  ctx.slots.provideRoot({ hooks: { sessionStatus: status } })
  installReading(ctx, status)
  installAttention(ctx, status, ctx.sessions, attention)
  const desktop = desktopAttention()
  if (desktop === undefined) installBrowserAttention(ctx, attention)
  else ctx.effect(() => attention.attach(desktop), 'session-status: desktop attention')
}

/**
 * Attach browser notifications to `relay` and register their switch in the General settings Notifications group once
 * that group's item slot exists.
 * @param ctx - Client root context.
 * @param relay - Sink the status observer and reminder clicks go through.
 */
function installBrowserAttention(ctx: Context, relay: SessionAttentionRelay): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'session-status: locale')
  const t = ctx.locale.bind(NS)
  const browser = new BrowserAttention(
    ctx, createBrowserAttentionPreferences(), kind => t(BODY[kind]), currentBrowserEnvironment(),
  )
  ctx.effect(() => relay.attach(browser), 'session-status: browser attention')
  ctx.slots.inject('settings.general.group.notifications.item', () => ctx.slots.register({
    name: 'settings.general.group.notifications.item', id: 'browser-notifications', order: 10, locale: NS,
    inject: (): BrowserAttentionRowInjected => ({
      hooks: { browserAttention: browser.state },
      setEnabled: (enabled) => { browser.setEnabled(enabled) },
    }),
  }, BrowserAttentionRow))
}
