---
description: "Open, recover and control interactive shell tabs in the Web right sidebar."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-terminal

English | [中文](README.zh.md)

## Summary

Choose an installed shell from the right sidebar's Start page to run commands in the Session's current working directory. Rename terminals in their tabs and recover retained processes after reloading the page. Find text in the output, and follow the web addresses and file paths it prints. See how each marked command ended, jump between commands, and copy a command or its output. Collapse the sidebar to keep commands running; close a terminal tab to request process termination. Tab completion follows the shell configuration. Commands use the execution environment’s system-user permissions independently of Agent permissions; see [user-terminal execution](../../api/terminal-controller/README.md#use-this-package).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Terminal tab titles reuse the shared 16px Regular terminal prompt glyph.

The `terminal.new` command creates a separate terminal in the focused dock pane, replacing a guide and retaining existing content pages. From the conversation or a floating content page, it uses the active dock pane. The guide card right-aligns the current effective shortcut as unboxed text without a duplicate tooltip. Windows and macOS Web use the [shortcut service’s platform defaults](../shortcuts/README.md); Linux Web leaves the command unbound by default.

Open the right sidebar and click **New terminal** to open the remembered available shell immediately. The separate arrow beside the title opens the installed-shell menu; selecting an item remembers it and opens that shell directly. Discovery runs when the menu opens and does not allocate a terminal. A failed lookup offers Retry in the menu. Use **New tab** to return to the guide and open another terminal.

Double-click the terminal's tab title to rename it. **Take control** makes the current attachment writable when another page owns input. A temporary disconnect preserves the screen and offers **Reconnect**, without exposing transport diagnostics. An exited shell remains visible with its exit code and offers **New terminal**; it never restarts automatically. Exited terminals count toward the Session limit; close unused tabs when the limit is reached.

Closing or replacing a terminal tab removes it immediately and ends its process in the background. Cleanup failures have no notification or manual retry action; saved unfinished close requests are retried when the Client plugin starts. Collapsing, switching tabs or Sessions, floating and fullscreen presentation preserve the process.

After reload, the [sidebar restores its layout](../../client/ui-sidebar-right/README.md#state) and each terminal reconnects to its saved Host identity in the original tab. Collapsed and inactive tabs do not create recovery duplicates or change selection. Host terminals absent from the saved layout do not reopen automatically and have no UI recovery entry; they remain subject to the controller's unattended idle reclamation and Session/Host disposal. A missing saved process shows a localized unavailable panel with **New terminal**. Clicking it replaces the unavailable tab in place with a fresh terminal; recovery never creates that replacement automatically.

Terminals an Agent opens appear by themselves. While a Session's header is displayed, the provider watches that Session's terminals and opens one tab per running Agent terminal not yet shown in this window, which expands a collapsed sidebar. It saves the tab's terminal association at once, so a reload reattaches even if the tab never mounted. A Session that is not displayed receives its tabs the next time it is. While the Agent controls a terminal, its title shows an **Agent** badge. Your first keystroke, paste, IME commit, drop, or click or touch that the running program receives in such a terminal takes it over and removes the **Agent** badge; scrolling, focus changes and other terminal-protocol replies from the emulator do not. A terminal you took over shows **Hand back to agent** over the top-right corner of its screen until the Agent stops using it. The action returns input to the Agent and restores the badge; typing again takes the terminal over once more. When a program other than the shell holds the foreground, or the Host cannot tell, a confirmation first states that the Agent's input will reach that program. When a terminal leaves the Session while the Agent still controls it, because the Agent closed it or its Session ended, this window closes its tab, including a terminal you handed back; a terminal you control keeps its tab. Commands you type in an Agent terminal run in its sandbox, so a terminal started in a confined sandbox mode then shows a **Sandbox** badge. Hovering the badge of a confined terminal names its sandbox mode.

The terminal background, default text, cursor, and selection follow the DSH theme, including system preference and theme-token overrides. Theme changes preserve the running shell, output, and application OSC color overrides. Reset commands restore colors to the current DSH defaults. The screen uses the Settings terminal font size and places the Settings terminal font ahead of its built-in monospace stack; changing either keeps the shell and output, and a visible writable screen refits the Host grid to the new cell size. xterm adjusts text toward 4.5:1 contrast; the cursor keeps at least 3:1 contrast against its cell background, including Vim colorschemes. On Linux desktop, Edit → Select All selects the focused terminal’s contents without sending Ctrl+A to the shell.

The `terminal.find` command opens a find bar over the top-right corner of a terminal, below **Hand back to agent** when that action shows. It works from anywhere in the window and targets the terminal page the sidebar would act on: the focused page, or else the active page of the on-screen dock. When that page is not a terminal on screen, or a dialog is open, the command does nothing. Its default is Primary+Shift+F on Desktop and Primary+Alt+F on Windows and macOS Web; Linux Web leaves it unbound. Primary+F stays with the code viewer's fixed find and, on Windows and Linux, with the shell, where Control-F moves the cursor forward; on the Web, Primary+Shift+F belongs to session fork. Windows and macOS Desktop take a bound key before the page sees it, so Primary+Shift+F does not reach text fields, the code viewer, or the side browser there. Typing a term searches the output and scrollback, highlights every match in the theme's document-selection color, outlines the current match, and shows its position, such as “3 of 12”. Enter and Shift+Enter step to the next and previous match. The **Aa** toggle matches case. The **.\*** toggle reads the term as a JavaScript regular expression, which runs only on Enter or the step buttons; until then the bar shows **Press Enter to search**, and an expression that does not compile shows **No results**. Escape or the close button clears the highlights and returns focus to the terminal. The shortcut reopens the bar with the last term and its matches, or selects the term while the bar is open.

Commands the shell marks, which the [terminal controller](../../api/terminal-controller/README.md#command-blocks) arranges for the default PowerShell and bash profiles, show a narrow bar on the left edge of their prompt row, in the theme's state color for running, exit code 0, another exit code, or no reported code. Hovering the bar names that state with the exit code and duration. Clicking it opens a menu: **Copy command** copies the typed command, and is unavailable for a command longer than the Host keeps and for a command of several lines, whose screen text includes the shell's continuation prompts; **Copy output** reads the command's output from the Host and copies it. A notice reports output that already left the terminal history, a clipboard the browser refused, or a failed request. The `terminal.previousBlock` and `terminal.nextBlock` commands scroll the terminal page the sidebar would act on to the nearest command prompt above or below the top row of its view. Their defaults are Primary+Alt+Up Arrow and Primary+Alt+Down Arrow on Windows and macOS Desktop, and Primary+Shift with the same arrows on Windows and macOS Web; Linux leaves them unbound, because arrow keys with one modifier are reserved there. With a dialog open, or without a terminal page on screen, they do nothing. On the Web and Linux, a full-screen program such as an editor keeps these keys.

Web addresses and file paths in the output are links. Control-click follows one, or Command-click on Apple devices, where Control-click opens the context menu; a plain click still places the cursor and selects text, and hovering a link names the modifier. An `http` or `https` address opens in the side browser, or in a new browser tab when no side browser is installed. A file path opens in the side panel at the line it names. Links cover absolute POSIX paths, Windows drive paths, and relative paths with a separator and a file extension, each optionally followed by `:line`, `:line:column`, or `(line,column)`; the preview opens at the line and ignores the column. A relative path is read against the directory the terminal started in, on the Session's execution host. When the Session is not open in this window, its execution host is unknown and a file link opens nothing. Links never check the disk, so the preview reports a file that does not exist.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This plugin registers the `terminal` type and body/title seats with the right sidebar. The guide reuses the Plugins page’s blue terminal artwork; tab titles use the line glyph. The React-free terminal model belongs to `api-terminal-controller`; keyed framework hooks expose its state. `ui-primitives` Menu and Button provide the shell picker and startup controls, including keyboard navigation and the selected-item marker. The body loads its package-local `client.terminal.js` chunk when a terminal view mounts, keeping xterm.js and FitAddon out of the startup `client.js`; they then render the screen and measure the viewport. The body reserves an 8px gap below the tab strip within the pane height. Input, including Tab and control characters, travels unchanged to the PTY. A character that a composition-aware input method commits after reporting the composition key reaches the PTY even when the emulator's own commit path drops it; composing text stays with the emulator.

The terminal chunk also carries xterm's search and web links addons. The find bar asks the search addon for decorated matches: their fill comes from the screen stylesheet's `.xterm-find-result-decoration` rule, and the current match's outline from the `--dsw-alias-state-business-primary` token, because the addon parses a decoration fill as an opaque `#RRGGBB` color that could not follow a theme change. Changing only an option clears the decorations before searching again, because the addon compares the new options with the ones it has just stored. A regular expression clears them on every edit and waits for Enter, because a pattern such as `(a+)+$` backtracks exponentially: against the real addon, one line of 26 `a` characters and `!` took about 0.8 s per search, four times longer for each two more characters. While a terminal page is on screen, its screen offers its find bar through the injected `registerFind`, keyed by Session and page; the command resolves the page from `sidebarRight.commandTarget` and is blocked without one. Windows and macOS Desktop bindings take priority over regions, so the command lists every region and does something useful in each. The block commands resolve their page the same way through `registerBlocks`. Block bars are xterm decorations, which xterm still lists as proposed API, so the screen enables `allowProposedApi`; the same option lets the search addon register its match decorations. Each frame's changed blocks are applied in the callback of the write that carries them, because their rows are absolute rows of the Host's normal buffer and hold only once that text is on screen; a snapshot clears every bar first, and xterm drops a bar with its row when the row is cleared or trimmed. **Copy command** copies the text the block already carries, so the clipboard write follows the click without a Host request; **Copy output** waits for `blockText`. xterm consumes arrow keys before the window sees them, so the screen's key handler declines the keys that the shortcut catalog currently binds to the block commands, and they bubble to the shortcut service. Links follow the primary modifier of the shortcut registry's platform. File links come from a link provider that joins wrapped rows into the line the program printed, maps each character to its cell, and opens the path through the tab's `openResource` with a Session file address that names the Session's execution host, read from its `workingDirectoryHost` projection.

The terminal controller saves each globally unique content identity's Host association independently and owns content recovery; the sidebar owns layout persistence. A recovered view cannot allocate a replacement process. The sidebar's close handler schedules cleanup through the [terminal controller](../../api/terminal-controller/README.md#understand-the-implementation) and returns synchronously. Browser component cleanup and the tab's abort signal only detach browser work.

At plugin startup, terminal-kind entries in the sidebar's complete open-tab inventory retain matching saved Host identities, including dormant Sessions. This window hold remains independent of React mounts and screen subscriptions. Removing the last matching occurrence releases it; collapsing or switching views does not. The [terminal controller](../../api/terminal-controller/README.md#use-this-package) owns unattended idle reclamation and long-command protection.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Subprocess](../../subprocess/subprocess/README.md)
- [Right Sidebar](../../client/ui-sidebar-right/README.md)

<a id="model-experience"></a>
## Model Experience

None, as this package handles user terminal interaction without adding model input.

#### KV Cache effect

None; terminal output travels only between the browser and Host.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Shell discovery or native PTY startup can fail. The tab reports the failure without launching a different shell.
- Completion menus and inline suggestions depend on shell configuration. The Web UI adds no independent completion engine.
- Application OSC color overrides are retained by the mounted renderer; a newly opened renderer cannot recover them from the Host screen snapshot.
- Terminal history is bounded. The feature does not send terminal output to the Agent itself, provide split terminal panes inside a tab, or restore processes after Host restart; an Agent reads terminals only through a terminal tool package.
- A failed terminal chunk load requires a page reload because React caches a rejected lazy import for the page lifetime.
- File links skip paths with spaces, paths under `~`, and paths that end in a separator. A relative path is read against the terminal's starting directory, so after `cd` it can name a different file.
- File links read a wrapped line from its first row and stop after the row that passes 2,048 characters, so paths past that point in a longer wrapped line do not link.
- Search highlights and counts at most 1,000 matches; past that, the count shows `1000+`.
- A regular expression that backtracks without end still blocks the page once Enter runs it, and the addon runs it again after new output while its highlights show. Closing the bar or editing the term stops those runs.
- On Windows and macOS Desktop, the find key reaches no text field, code viewer, or side browser page, even where the command does nothing. The same holds for the block command keys.
- The command text comes from the screen, so with a prompt that prints a right-aligned part on the input line, **Copy command** also copies that part.
- The block bar takes pointer input only: the block commands reach prompts from the keyboard, but the copy menu needs a click. A screen opened without the Host's scrollback setting keeps no history, so its block bars can land on the wrong rows.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
