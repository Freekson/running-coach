// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfirmDialog, Dialog } from '.'

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterEach(() => act(() => root.render(null)))

it('closes a modal before detaching it so the browser can restore opener focus', () => {
  const connectedAtClose: boolean[] = []
  const close = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    connectedAtClose.push(this.isConnected)
    this.removeAttribute('open')
  })
  try {
    act(() =>
      root.render(
        <Dialog open title="Credential" onClose={vi.fn()}>
          Key form
        </Dialog>,
      ),
    )
    act(() => root.render(null))
    expect(connectedAtClose).toEqual([true])
  } finally {
    close.mockRestore()
  }
})

it('keeps body content separate from the header and footer in body-scroll mode', () => {
  act(() =>
    root.render(
      <Dialog
        open
        title="Long request"
        scroll="body"
        onClose={vi.fn()}
        actions={<button>Close preview</button>}
      >
        <pre>Request content</pre>
      </Dialog>,
    ),
  )
  const dialog = host.querySelector('dialog')!
  const body = dialog.querySelector('pre')!.parentElement!
  expect(body.closest('header')).toBeNull()
  expect(body.closest('footer')).toBeNull()
  expect(dialog.querySelector('footer')?.textContent).toBe('Close preview')
  expect(dialog.querySelector('header')?.textContent).toBe('Long request')
})

it('wraps Tab in both directions and skips disabled controls', () => {
  const rect = new DOMRect(0, 0, 100, 40)
  const visible = vi
    .spyOn(HTMLElement.prototype, 'getClientRects')
    .mockReturnValue(
      Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) }),
    )
  try {
    act(() =>
      root.render(
        <Dialog
          open
          title="Connection"
          onClose={vi.fn()}
          actions={
            <>
              <button id="last">Connect</button>
              <button disabled>Unavailable</button>
            </>
          }
        >
          <input aria-label="API key" />
        </Dialog>,
      ),
    )
    const first = host.querySelector<HTMLButtonElement>('[aria-label="Close dialog"]')!
    const last = host.querySelector<HTMLButtonElement>('#last')!
    last.focus()
    act(() =>
      last.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      ),
    )
    expect(document.activeElement).toBe(first)
    act(() =>
      first.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(document.activeElement).toBe(last)
  } finally {
    visible.mockRestore()
  }
})

function pointer(
  target: Element,
  type: 'pointerdown' | 'pointerup',
  x: number,
  y: number,
  button = 0,
) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button }))
}

it('labels the dialog and cancels without confirming', () => {
  const close = vi.fn()
  const confirm = vi.fn()
  act(() =>
    root.render(
      <ConfirmDialog
        open
        title="Delete?"
        className="custom-dialog"
        description="This is permanent."
        confirmText="Delete"
        variant="destructive"
        onClose={close}
        onConfirm={confirm}
      />,
    ),
  )
  const dialog = host.querySelector('dialog')!
  expect(dialog.open).toBe(true)
  expect(dialog.classList.contains('custom-dialog')).toBe(true)
  expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
  expect(dialog.getAttribute('aria-describedby')).toBeTruthy()
  expect(dialog.querySelector('.button--destructive')?.textContent).toBe('Delete')
  act(() => dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })))
  expect(close).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

it('prevents Escape, backdrop, and duplicate confirmation while pending', () => {
  const close = vi.fn()
  const confirm = vi.fn()
  act(() =>
    root.render(
      <ConfirmDialog
        open
        title="Delete?"
        confirmText="Delete"
        pending
        onClose={close}
        onConfirm={confirm}
      />,
    ),
  )
  const dialog = host.querySelector('dialog')!
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 300, 200))
  act(() => {
    dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }))
    pointer(dialog, 'pointerdown', 50, 50)
    pointer(dialog, 'pointerup', 50, 50)
  })
  expect(close).not.toHaveBeenCalled()
  expect(host.querySelector<HTMLButtonElement>('button[aria-busy]')?.disabled).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
})

it('closes only when a pointer press and release both happen on the backdrop', () => {
  const close = vi.fn()
  act(() =>
    root.render(
      <ConfirmDialog
        open
        title="Delete?"
        confirmText="Delete"
        onClose={close}
        onConfirm={vi.fn()}
      />,
    ),
  )
  const dialog = host.querySelector('dialog')!
  const content = dialog.firstElementChild!
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 300, 200))

  act(() => {
    pointer(content, 'pointerdown', 200, 150)
    pointer(dialog, 'pointerup', 50, 50)
    dialog.click()
    pointer(dialog, 'pointerdown', 50, 50)
    pointer(content, 'pointerup', 200, 150)
    pointer(dialog, 'pointerdown', 110, 110)
    pointer(dialog, 'pointerup', 50, 50)
    pointer(dialog, 'pointerdown', 50, 50, 2)
    pointer(dialog, 'pointerup', 50, 50, 2)
    pointer(dialog, 'pointerdown', 50, 50)
    dialog.dispatchEvent(new Event('pointercancel', { bubbles: true }))
    pointer(dialog, 'pointerup', 50, 50)
  })
  expect(close).not.toHaveBeenCalled()

  act(() => {
    pointer(dialog, 'pointerdown', 50, 50)
    pointer(dialog, 'pointerup', 50, 50)
  })
  expect(close).toHaveBeenCalledOnce()
})

it('keeps root overflow unchanged while dialogs open and close', () => {
  const originalBodyOverflow = document.body.style.overflow
  const originalRootOverflow = document.documentElement.style.overflow
  document.body.style.overflow = 'auto'
  document.documentElement.style.overflow = 'scroll'
  const first = (
    <ConfirmDialog open title="First" confirmText="Confirm" onClose={vi.fn()} onConfirm={vi.fn()} />
  )
  const second = (
    <ConfirmDialog
      open
      title="Second"
      confirmText="Confirm"
      onClose={vi.fn()}
      onConfirm={vi.fn()}
    />
  )

  act(() => root.render(<>{first}</>))
  expect(document.body.style.overflow).toBe('auto')
  expect(document.documentElement.style.overflow).toBe('scroll')

  act(() =>
    root.render(
      <>
        {first}
        {second}
      </>,
    ),
  )
  act(() => root.render(<>{second}</>))
  expect(document.body.style.overflow).toBe('auto')
  expect(document.documentElement.style.overflow).toBe('scroll')

  act(() => root.render(null))
  expect(document.body.style.overflow).toBe('auto')
  expect(document.documentElement.style.overflow).toBe('scroll')
  document.body.style.overflow = originalBodyOverflow
  document.documentElement.style.overflow = originalRootOverflow
})
