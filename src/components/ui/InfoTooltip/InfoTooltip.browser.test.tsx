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

it('keeps the larger tooltip within its containing dialog', () => {
  const previousShowPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
  const previousHidePopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover')
  Object.defineProperty(HTMLElement.prototype, 'showPopover', {
    configurable: true,
    value() {},
  })
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
    configurable: true,
    value() {},
  })

  act(() =>
    root.render(
      <dialog>
        <InfoTooltip label="About duration">Longer duration guidance.</InfoTooltip>
      </dialog>,
    ),
  )
  const dialog = host.querySelector('dialog')!
  const button = host.querySelector('button')!
  const dialogRect = vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 80,
    right: 700,
    bottom: 500,
    width: 600,
    height: 420,
    x: 100,
    y: 80,
    toJSON: () => ({}),
  })
  const buttonRect = vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
    left: 600,
    top: 170,
    right: 628,
    bottom: 198,
    width: 28,
    height: 28,
    x: 600,
    y: 170,
    toJSON: () => ({}),
  })
  const tooltipRect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.matches('[role="tooltip"]'))
        return {
          left: 0,
          top: 0,
          right: 420,
          bottom: 72,
          width: 420,
          height: 72,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      return DOMRect.fromRect()
    })
  try {
    act(() => button.focus())
    const tooltip = host.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(Number.parseFloat(tooltip.style.left)).toBeGreaterThanOrEqual(116)
    expect(
      Number.parseFloat(tooltip.style.left) + Number.parseFloat(tooltip.style.width),
    ).toBeLessThanOrEqual(684)
    expect(Number.parseFloat(tooltip.style.top)).toBeGreaterThanOrEqual(96)
    expect(
      Number.parseFloat(tooltip.style.top) + Number.parseFloat(tooltip.style.maxHeight),
    ).toBeLessThanOrEqual(484)
  } finally {
    dialogRect.mockRestore()
    buttonRect.mockRestore()
    tooltipRect.mockRestore()
    act(() => root.render(null))
    if (previousShowPopover)
      Object.defineProperty(HTMLElement.prototype, 'showPopover', previousShowPopover)
    else delete (HTMLElement.prototype as { showPopover?: () => void }).showPopover
    if (previousHidePopover)
      Object.defineProperty(HTMLElement.prototype, 'hidePopover', previousHidePopover)
    else delete (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover
  }
})
