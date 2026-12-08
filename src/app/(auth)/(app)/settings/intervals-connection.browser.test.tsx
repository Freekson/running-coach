// @vitest-environment jsdom
import { act, StrictMode } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IntervalsConnection } from './intervals-connection'

const { notify, refresh } = vi.hoisted(() => ({ notify: vi.fn(), refresh: vi.fn() }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

let host: HTMLDivElement
let root: Root
const fetchMock = vi.fn()
const originalFetch = globalThis.fetch
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
const status = {
  provider: 'INTERVALS',
  status: 'KEY_SAVED',
  createdAt: null,
  updatedAt: null,
} as const

function button(label: string) {
  const result = [...host.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === label,
  )
  if (!result) throw new Error(`Missing button ${label}`)
  return result
}
async function typeKey(value: string) {
  const input = host.querySelector<HTMLInputElement>('#intervals-api-key')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function submit() {
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  globalThis.fetch = fetchMock
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root.render(<IntervalsConnection />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

it('keeps Connect and Replace focused on a credential with a truthful settings link', async () => {
  expect(host.querySelector('details')).toBeNull()
  expect(host.querySelector('dialog')).toBeNull()
  expect(host.textContent).toContain('Not connected')
  expect(host.textContent).not.toMatch(/Test connection|Prepare workout delivery|How it works/)
  expect(fetchMock).not.toHaveBeenCalled()
  await act(async () => button('Connect').click())
  const dialog = host.querySelector('dialog')!
  expect(dialog.hasAttribute('open')).toBe(true)
  expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
  expect(dialog.textContent).toContain(
    'Enter your Intervals.icu API key to connect your workout calendar.',
  )
  expect(dialog.textContent).toContain('Stored encrypted. Saved keys cannot be viewed again.')
  expect(dialog.querySelector('details, ol')).toBeNull()
  expect(dialog.textContent).not.toMatch(
    /Upload planned workouts|Setup & Garmin|Disconnect removes|Paste it below/,
  )
  expect(dialog.querySelector('a')?.href).toBe('https://intervals.icu/settings')
  expect(dialog.querySelector('a')?.textContent).toBe('Open Intervals.icu settings')
  await act(async () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
  expect(host.querySelector('dialog')).toBeNull()
  await act(async () =>
    root.render(
      <IntervalsConnection
        initial={{ ...status, status: 'CONNECTED', updatedAt: new Date().toISOString() }}
      />,
    ),
  )
  await act(async () => button('Replace key').click())
  expect(host.querySelector('dialog details, dialog ol')).toBeNull()
  expect(host.querySelector('dialog h2')?.textContent).toBe('Replace Intervals.icu API key')
  expect(button('Save key')).toBeTruthy()
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('')
  expect(fetchMock).not.toHaveBeenCalled()
})

it('validates on connect, clears the secret and confirms destructive disconnect', async () => {
  await act(async () => button('Connect').click())
  expect(host.querySelector<HTMLInputElement>('input')!.type).toBe('password')
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Show API key"]')!.click(),
  )
  expect(host.querySelector<HTMLInputElement>('input')!.type).toBe('text')
  await typeKey('synthetic-browser-key')
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...status, status: 'CONNECTED', updatedAt: new Date().toISOString() }),
  )
  await submit()
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/integrations/intervals',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ apiKey: 'synthetic-browser-key' }),
    }),
  )
  expect(host.querySelector('input')).toBeNull()
  expect(host.textContent).not.toContain('synthetic-browser-key')
  expect(host.textContent).toContain('Calendar access only')
  expect(host.textContent).toContain('watch delivery are not verified')
  expect(host.textContent).not.toContain('Retry')
  await act(async () => button('Disconnect').click())
  expect(host.querySelector('dialog')!.textContent).toContain('Previously published workouts')
  expect(fetchMock).toHaveBeenCalledOnce()
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('dialog .button--destructive')!.click(),
  )
  expect(host.textContent).toContain('Not connected')
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/integrations/intervals',
    expect.objectContaining({ method: 'DELETE' }),
  )
})

it.each([422, 429, 503])('retains a working connection after replacement HTTP %s', async (code) => {
  await act(async () =>
    root.render(
      <IntervalsConnection
        initial={{ ...status, status: 'CONNECTED', updatedAt: new Date().toISOString() }}
      />,
    ),
  )
  await act(async () => button('Replace key').click())
  await typeKey('synthetic-failed-replacement')
  fetchMock.mockResolvedValueOnce(Response.json({ code: 'PROVIDER_UNAVAILABLE' }, { status: code }))
  await submit()
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  expect(host.querySelector<HTMLInputElement>('input')!.getAttribute('aria-invalid')).toBe('true')
  await act(async () => button('Cancel').click())
  expect(host.querySelector('input')).toBeNull()
  expect(host.textContent).toContain('Connected')
  expect(host.textContent).not.toContain('synthetic-failed-replacement')
  expect(host.textContent).not.toContain('Retry')
  expect(fetchMock).toHaveBeenCalledOnce()
})

it('checks stale status once across StrictMode and rerenders, then offers Retry after an outage', async () => {
  let resolve!: (response: Response) => void
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done
    }),
  )
  const initial = { ...status, status: 'CONNECTED' as const, updatedAt: '2020-01-01T00:00:00Z' }
  await act(async () =>
    root.render(
      <StrictMode>
        <IntervalsConnection initial={initial} />
      </StrictMode>,
    ),
  )
  expect(host.textContent).toContain('Checking')
  await act(async () =>
    root.render(
      <StrictMode>
        <IntervalsConnection initial={{ ...initial }} />
      </StrictMode>,
    ),
  )
  expect(fetchMock).toHaveBeenCalledOnce()
  await act(async () => resolve(Response.json({ code: 'PROVIDER_UNAVAILABLE' }, { status: 503 })))
  expect(host.textContent).toContain('Connection issue')
  expect(host.textContent).toContain('saved key is preserved')
  expect(button('Retry').disabled).toBe(false)
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...initial, updatedAt: new Date().toISOString() }),
  )
  await act(async () => button('Retry').click())
  expect(host.textContent).toContain('Connected')
  expect(host.textContent).not.toContain('Retry')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('does not check a recently verified snapshot or request anything on rerender', async () => {
  const initial = { ...status, status: 'CONNECTED' as const, updatedAt: new Date().toISOString() }
  await act(async () => root.render(<IntervalsConnection initial={initial} />))
  await act(async () => root.render(<IntervalsConnection initial={{ ...initial }} />))
  expect(fetchMock).not.toHaveBeenCalled()
})

it('refreshes a legacy saved key once and classifies rejected saved credentials', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 422 }))
  await act(async () => root.render(<IntervalsConnection initial={status} />))
  expect(host.textContent).toContain('Connection issue')
  expect(host.textContent).toContain('invalid or revoked')
  expect(button('Retry')).toBeTruthy()
  await act(async () => button('Disconnect').click())
  await act(async () => button('Cancel').click())
  expect(host.textContent).toContain('Connection issue')
  expect(fetchMock).toHaveBeenCalledOnce()
})

it('clears a cancelled key and restores a masked empty field on reopen', async () => {
  await act(async () => button('Connect').click())
  await typeKey('synthetic-cancelled-key')
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Show API key"]')!.click(),
  )
  await act(async () =>
    host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })),
  )
  await act(async () => button('Connect').click())
  const input = host.querySelector<HTMLInputElement>('input')!
  expect(input.type).toBe('password')
  expect(input.value).toBe('')
  expect(host.querySelector('label')!.htmlFor).toBe(input.id)
})

it.each([-2000, 2000])(
  'hydrates without mismatch across the TTL boundary with browser offset %s ms',
  async (offset) => {
    await act(async () => root.unmount())
    const time = Date.parse('2026-12-08T12:00:00Z')
    const now = vi.spyOn(Date, 'now').mockReturnValue(time)
    const initial = {
      ...status,
      status: 'CONNECTED' as const,
      updatedAt: new Date(time - 299_999).toISOString(),
    }
    host.innerHTML = renderToString(<IntervalsConnection initial={initial} />)
    expect(host.textContent).toContain('Checking')
    now.mockReturnValue(time + offset)
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...initial, updatedAt: new Date(time + offset).toISOString() }),
    )
    const recover = vi.fn()
    await act(async () => {
      root = hydrateRoot(host, <IntervalsConnection initial={initial} />, {
        onRecoverableError: recover,
      })
    })
    expect(recover).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Connected')
    expect(fetchMock).toHaveBeenCalledTimes(offset > 0 ? 1 : 0)
  },
)

it.each(['committed', 'not committed', 'reconciliation unavailable'])(
  'reports an uncertain save and safely reconciles after a lost response: %s',
  async (outcome) => {
    const initial = { ...status, status: 'CONNECTED' as const, updatedAt: new Date().toISOString() }
    await act(async () => root.render(<IntervalsConnection initial={initial} />))
    await act(async () => button('Replace key').click())
    await typeKey('synthetic-new-key')
    let savedKey = 'synthetic-old-key'
    fetchMock.mockImplementationOnce(async () => {
      if (outcome === 'committed') savedKey = 'synthetic-new-key'
      throw new TypeError('Private raw network failure')
    })
    if (outcome === 'reconciliation unavailable')
      fetchMock.mockRejectedValueOnce(new TypeError('Private status error'))
    else
      fetchMock.mockResolvedValueOnce(
        Response.json({
          ...initial,
          updatedAt:
            outcome === 'committed' ? new Date(Date.now() + 1000).toISOString() : initial.updatedAt,
          apiKey: 'must-never-enter-client-state',
        }),
      )
    await submit()
    expect(savedKey).toBe(outcome === 'committed' ? 'synthetic-new-key' : 'synthetic-old-key')
    expect(host.textContent).toContain('The key may have been saved')
    expect(host.textContent).not.toContain('previous saved key is preserved')
    expect(host.textContent).not.toMatch(/Private|must-never-enter-client-state/)
    expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('')
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/integrations/intervals',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    )
    await act(async () => button('Cancel').click())
    expect(host.textContent).toContain('Connection issue')
    fetchMock.mockResolvedValueOnce(Response.json(initial))
    await act(async () => button('Retry').click())
    expect(host.textContent).toContain('Connected')
    expect(host.textContent).not.toContain('Retry')
  },
)
