// @vitest-environment jsdom
/** The General settings switch for browser reminders: its state, its explanations, and when it asks for permission. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserAttentionRow } from '../src/client/BrowserAttentionRow.tsx'
import type { BrowserAttentionState } from '../src/client/browser-attention.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
type Props = Parameters<typeof BrowserAttentionRow>[0]

function fixture(state: Partial<BrowserAttentionState> = {}) {
  const store = createSnapshotStore<BrowserAttentionState>({
    availability: 'available', permission: 'default', enabled: false, requesting: false, ...state,
  })
  const setEnabled = vi.fn<(enabled: boolean) => void>()
  const props = { useBrowserAttention: bindSnapshotSelector(store), setEnabled, t: makeTranslate(en) } as Props
  render(<BrowserAttentionRow {...props} />)
  return { store, setEnabled, toggle: () => screen.getByRole('switch', { name: en['row.switch'] }) }
}

it('asks for reminders only when the person turns the switch on', () => {
  const b = fixture()
  expect(screen.getByText(en['row.title'])).toBeTruthy()
  expect(screen.getByText(en['row.hint'])).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  expect(b.toggle().getAttribute('aria-checked')).toBe('false')
  expect(b.setEnabled).not.toHaveBeenCalled()

  fireEvent.click(b.toggle())
  expect(b.setEnabled).toHaveBeenCalledExactlyOnceWith(true)
  act(() => { b.store.set({ availability: 'available', permission: 'default', enabled: false, requesting: true }) })
  expect((b.toggle() as HTMLButtonElement).disabled).toBe(true)

  act(() => { b.store.set({ availability: 'available', permission: 'granted', enabled: true, requesting: false }) })
  expect(b.toggle().getAttribute('aria-checked')).toBe('true')
  fireEvent.click(b.toggle())
  expect(b.setEnabled).toHaveBeenLastCalledWith(false)
})

it('explains a blocked permission and keeps the switch off but usable', () => {
  const b = fixture({ permission: 'denied', enabled: true })
  expect(screen.getByRole('status').textContent).toBe(en['row.denied'])
  expect(b.toggle().getAttribute('aria-checked')).toBe('false')
  expect((b.toggle() as HTMLButtonElement).disabled).toBe(false)
})

it.each([
  ['unsupported', en['row.unsupported']],
  ['insecure', en['row.insecure']],
] as const)('explains an unavailable browser and disables the switch: %s', (availability, text) => {
  const b = fixture({ availability })
  expect(screen.getByRole('status').textContent).toBe(text)
  expect((b.toggle() as HTMLButtonElement).disabled).toBe(true)
})
