/** Injected terminal commands and keyed observable state. */
import type { WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { TerminalView, TerminalViewState } from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TerminalBlockDirection } from './terminal-blocks.ts'

/** The terminal's React-free model is resolved by sidebar occurrence. */
export interface TerminalInjected {
  /** @param key - sidebar occurrence key. @returns its terminal commands. */
  readonly view: (key: string) => TerminalView
  readonly keyedHooks: { readonly terminal: (key: string) => HostObservable<TerminalViewState> }
  /** @returns whether a side browser page type is installed, so a web link can open beside the terminal. */
  readonly sidebarBrowser: () => boolean
  /**
   * The Session file address of a path printed in the terminal. A terminal runs where its Session executes: on the
   * Session's selected execution host, or on the Host when it selected none, so the address names that host.
   * @param path - absolute path, or a path relative to `directory`.
   * @param directory - the directory a relative path is read against, when known.
   * @returns a `dsh-resource://file/session/…` address, or `undefined` while the Session is not open in this window:
   * its execution host is then unknown, and a guess could name a file on another machine.
   */
  readonly fileAddress: (path: string, directory: string | undefined) => string | undefined
  /** Whether the primary modifier is Command, as on the shortcut registry's macOS platform. */
  readonly commandKey: boolean
  /**
   * Offer one terminal page's find bar to the find shortcut while the page is on screen.
   * @param key - sidebar occurrence key.
   * @param open - opens the find bar, or selects its term when it is open.
   * @returns a disposer that leaves a newer offer for the same page in place.
   */
  readonly registerFind: (key: string, open: () => void) => () => void
  /**
   * Offer one terminal page's step between command blocks to the block shortcuts while the page is on screen.
   * @param key - sidebar occurrence key.
   * @param step - scrolls to the previous or next block prompt; returns `false` when there is none.
   * @returns a disposer that leaves a newer offer for the same page in place.
   */
  readonly registerBlocks: (key: string, step: (direction: TerminalBlockDirection) => boolean) => () => void
  /**
   * Whether a key press is the current binding of a block shortcut, read from the shortcut catalog at each press.
   * @param event - key press inside the terminal.
   * @returns `false` for an unbound or conflicting command, so the shell keeps the key.
   */
  readonly isBlockKey: (event: KeyboardEvent) => boolean
}


declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** An existing Host terminal selected from the Session terminal list. */
    terminal: { terminalId: WebTerminalId } | { shellPath: string }
  }
}
