// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SegmentedControl } from '.'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterEach(() => act(() => root.render(null)))
function Example({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState('week')
  return (
    <SegmentedControl
      label="Calendar view"
      value={value}
      onChange={setValue}
      disabled={disabled}
      options={[
        { value: 'week', label: 'Week' },
        { value: 'month', label: 'Month' },
      ]}
    />
  )
}
it('uses one tab stop and arrow/Home/End keys to select and focus a segment', async () => {
  await act(async () => root.render(<Example />))
  const [week, month] = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  expect(week.tabIndex).toBe(0)
  expect(month.tabIndex).toBe(-1)
  const key = async (element: HTMLElement, value: string) =>
    act(async () =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
      ),
    )
  await key(week, 'ArrowRight')
  expect(month.getAttribute('aria-checked')).toBe('true')
  expect(document.activeElement).toBe(month)
  await key(month, 'Home')
  expect(week.getAttribute('aria-checked')).toBe('true')
  await key(week, 'End')
  expect(month.getAttribute('aria-checked')).toBe('true')
  await key(month, 'ArrowRight')
  expect(week.getAttribute('aria-checked')).toBe('true')
  expect(month.tabIndex).toBe(-1)
})
it('supports pointer selection and native disabled controls', async () => {
  await act(async () => root.render(<Example />))
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button')[1].click())
  expect(host.querySelector('[aria-checked="true"]')?.textContent).toBe('Month')
  await act(async () => root.render(<Example disabled />))
  expect([...host.querySelectorAll<HTMLButtonElement>('button')].every((b) => b.disabled)).toBe(
    true,
  )
})
