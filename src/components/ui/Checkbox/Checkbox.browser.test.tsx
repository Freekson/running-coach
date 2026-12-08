// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Checkbox } from '.'

let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
it('uses a native checkbox with a clickable label, description and controlled state', async () => {
  function Example() {
    const [checked, setChecked] = useState(false)
    return (
      <Checkbox
        label="Recovery context"
        hint="Sleep and HRV"
        checked={checked}
        onChange={(event) => setChecked(event.target.checked)}
      />
    )
  }
  await act(async () => root.render(<Example />))
  const input = host.querySelector('input')!
  expect(input.type).toBe('checkbox')
  expect(input.labels?.[0].htmlFor).toBe(input.id)
  expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe(
    'Sleep and HRV',
  )
  await act(async () => host.querySelector('label')!.click())
  expect(input.checked).toBe(true)
  input.focus()
  expect(document.activeElement).toBe(input)
  await act(async () => input.click())
  expect(input.checked).toBe(false)
})
it('respects disabled state and independent form labels without duplicate IDs', async () => {
  const change = vi.fn()
  await act(async () =>
    root.render(
      <>
        <Checkbox label="First" disabled onChange={change} />
        <Checkbox label="Second" />
      </>,
    ),
  )
  const [first, second] = host.querySelectorAll('input')
  expect(first.id).not.toBe(second.id)
  await act(async () => host.querySelector('label')!.click())
  expect(first.checked).toBe(false)
  expect(change).not.toHaveBeenCalled()
})
