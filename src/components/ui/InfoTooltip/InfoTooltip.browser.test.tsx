// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { InfoTooltip } from '.'

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterEach(() => act(() => root.render(null)))

it('opens from keyboard focus, describes the icon and consumes Escape without losing focus', () => {
  act(() => root.render(<InfoTooltip label="About duration">Duration guidance.</InfoTooltip>))
  const button = host.querySelector('button')!
  expect(host.querySelector('[role=tooltip]')).toBeNull()
  act(() => button.focus())
  const tooltip = host.querySelector('[role=tooltip]')!
  expect(tooltip.textContent).toBe('Duration guidance.')
  expect(button.getAttribute('aria-describedby')).toBe(tooltip.id)
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => button.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(host.querySelector('[role=tooltip]')).toBeNull()
  expect(document.activeElement).toBe(button)
})

it('supports tapping to toggle, closes outside and never submits the surrounding form', () => {
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault())
  act(() =>
    root.render(
      <form onSubmit={submit}>
        <InfoTooltip label="About duration">Guidance.</InfoTooltip>
        <button>Submit</button>
      </form>,
    ),
  )
  const button = host.querySelector('button')!
  act(() => button.click())
  expect(host.querySelector('[role=tooltip]')).not.toBeNull()
  act(() => button.click())
  expect(host.querySelector('[role=tooltip]')).toBeNull()
  act(() => button.click())
  act(() => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
  expect(host.querySelector('[role=tooltip]')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})
