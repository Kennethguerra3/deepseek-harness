/** The menu a command block's mark opens: copy its command or its output. */
import { useCallback, type ReactNode } from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TerminalBlock, TerminalBlockPart } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import type { TerminalBlockTarget } from './terminal-blocks.ts'

/** The clicked block, the copy action and localized copy. */
export interface TerminalBlockMenuProps extends PropsLocale<'sidebarTerminal'> {
  readonly target: TerminalBlockTarget
  /** Copy one part of the clicked block. */
  readonly onCopy: (block: TerminalBlock, part: TerminalBlockPart) => void
  readonly onClose: () => void
  /** The element that takes focus back when the menu closes. */
  readonly returnFocus: () => HTMLElement | null
}

/**
 * Offer to copy a block's command or output at the pointer. The command row is disabled when the shell marked no typed
 * command, for a command the Host kept only in part, and for a command of several lines: its text is read from the
 * screen with the shell's continuation prompts, and pasting a line that starts with `> ` would redirect output to a file.
 * The output row is disabled when the block's rows already left the screen history.
 * @param props - the clicked block, the copy action and translated copy.
 * @returns a context menu at the clicked point.
 */
export function TerminalBlockMenu({ target, onCopy, onClose, returnFocus, t }: TerminalBlockMenuProps): ReactNode {
  const { block } = target
  const items: MenuEntry[] = [
    { id: 'command', label: t('block.copyCommand'), disabled: block.command === undefined || block.command.truncated || block.command.text.includes('\n') },
    { id: 'output', label: t('block.copyOutput'), disabled: block.position === undefined },
  ]
  const select = useCallback((id: string): void => { onCopy(block, id === 'command' ? 'command' : 'output') }, [block, onCopy])
  return <Menu open anchor={null} portal autoFocus contextual anchorPoint={{ x: target.x, y: target.y }} items={items}
    returnFocus={returnFocus} onSelect={select} onClose={onClose} />
}
