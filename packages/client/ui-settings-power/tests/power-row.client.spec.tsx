// @vitest-environment jsdom
/** The sleep hold row: the switch follows the accepted setting, and the hold state and a refused save show under the hint. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type PowerRowKey } from '../src/client/locales.ts'
import type { PowerStateSnapshot } from '../src/client/power-state.ts'
import { PowerRow, type PowerRowProps, type PowerWrite } from '../src/client/PowerRow.tsx'
import type { PowerInhibitSettings } from '../src/types.ts'

afterEach(cleanup)

function mount() {
  const form = stubConfigForm<PowerInhibitSettings>()
  const hold = createSnapshotStore<PowerStateSnapshot>({ state: null })
  const write = createSnapshotStore<PowerWrite>('saved')
  const setEnabled = vi.fn()
  const props = {
    useSetting: bindSnapshotSelector(form.scope),
    useHold: bindSnapshotSelector(hold),
    useWrite: bindSnapshotSelector(write),
    setEnabled,
    t: (key: PowerRowKey) => en[key],
  } as PowerRowProps
  const rendered = render(<PowerRow {...props} />)
  const toggle = () => rendered.getByRole('switch', { name: en.switchLabel })
  return { form, hold, write, setEnabled, rendered, toggle }
}

it('waits for the setting with the switch off and disabled, and names what it does', () => {
  const m = mount()
  expect(m.rendered.getByText(en.title)).toBeTruthy()
  const hint = m.rendered.getByText(en.hint)
  expect(m.toggle().getAttribute('aria-checked')).toBe('false')
  expect(m.toggle()).toHaveProperty('disabled', true)
  expect(m.toggle().getAttribute('aria-describedby')).toBe(hint.id)
  expect(m.rendered.queryByRole('status')).toBeNull()
  expect(m.rendered.queryByRole('alert')).toBeNull()
})

it('shows the accepted value and asks for the opposite one when clicked', () => {
  const m = mount()
  act(() => { m.form.publish({ status: 'ready', value: { enabled: true }, writable: true }) })
  expect(m.toggle().getAttribute('aria-checked')).toBe('true')
  expect(m.toggle()).toHaveProperty('disabled', false)
  fireEvent.click(m.toggle())
  expect(m.setEnabled).toHaveBeenCalledWith(false)
  act(() => { m.form.publish({ value: { enabled: false } }) })
  fireEvent.click(m.toggle())
  expect(m.setEnabled).toHaveBeenLastCalledWith(true)
})

it('keeps the switch disabled while a save runs and on a read-only document, and reports a refused save', () => {
  const m = mount()
  act(() => { m.form.publish({ status: 'ready', value: { enabled: false }, writable: false }) })
  expect(m.toggle()).toHaveProperty('disabled', true)
  act(() => { m.form.publish({ writable: true }) })
  act(() => { m.write.set('saving') })
  expect(m.toggle()).toHaveProperty('disabled', true)
  act(() => { m.write.set('refused') })
  expect(m.toggle()).toHaveProperty('disabled', false)
  expect(m.rendered.getByRole('alert').textContent).toBe(en.saveFailed)
})

it.each([
  ['active', en.active, 'on'],
  ['unsupported', en.unsupported, 'muted'],
  ['failed', en.failed, 'error'],
] as const)('shows the %s hold state with its tone', (state, text, tone) => {
  const m = mount()
  act(() => { m.hold.set({ state }) })
  const status = m.rendered.getByRole('status')
  expect(status.textContent).toBe(text)
  expect(status.dataset.tone).toBe(tone)
})

it.each(['idle', 'disabled'] as const)('adds no line while the hold is %s', (state) => {
  const m = mount()
  act(() => { m.hold.set({ state }) })
  expect(m.rendered.queryByRole('status')).toBeNull()
})
