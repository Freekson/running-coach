// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { incrementalStreamIds, type IncrementalSyncSnapshot } from '@/lib/garmin-incremental-sync'
import { AssessmentGarminSync } from './assessment-garmin-sync'

const { refresh, push, toast } = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => toast }))

const initial: IncrementalSyncSnapshot = {
  connection: 'connected',
  connectionKey: 'owner-connection',
  streams: incrementalStreamIds.map((streamId) => ({
    streamId,
    status: 'idle',
    reason: null,
    lastSuccessAt: null,
    retryAt: null,
  })),
}
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  refresh.mockReset()
  push.mockReset()
  toast.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('syncs only activities on click and refreshes the selectable runs', async () => {
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) =>
    options?.method === 'POST'
      ? json({
          ...initial.streams[0],
          status: 'completed',
          lastSuccessAt: new Date().toISOString(),
        })
      : json(initial),
  )
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={initial} hasActivities={false} />),
  )
  expect(fetchMock).not.toHaveBeenCalled()
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  const posts = fetchMock.mock.calls.filter((call) => call[1]?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({
    streamId: 'activities',
    connectionKey: 'owner-connection',
  })
  expect(refresh).toHaveBeenCalledOnce()
  expect(host.textContent).toContain('No eligible runs found yet.')
  await act(async () => root.render(<AssessmentGarminSync initial={initial} hasActivities />))
  expect(host.textContent).toContain('Choose your run below.')
})

it('prevents duplicate clicks and shows progress while syncing', async () => {
  let finish: (response: Response) => void = () => {}
  const posted = new Promise<Response>((resolve) => {
    finish = resolve
  })
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) =>
    options?.method === 'POST' ? posted : json(initial),
  )
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={initial} hasActivities={false} />),
  )
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button')!.click()
  })
  expect(host.textContent).toContain('Syncing activities')
  expect(host.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button')!.click()
  })
  expect(fetchMock.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(1)
  await act(async () =>
    finish(
      json({ ...initial.streams[0], status: 'completed', lastSuccessAt: new Date().toISOString() }),
    ),
  )
})

it.each([
  [
    'disconnected',
    { ...initial, connection: 'disconnected' as const },
    'Connect Garmin',
    '/settings#connections-heading',
  ],
  [
    'connection error',
    { ...initial, connection: 'error' as const },
    'Check Garmin settings',
    '/settings#connections-heading',
  ],
])('offers Settings for %s without contacting Garmin', async (_name, snapshot, label, href) => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={snapshot} hasActivities={false} />),
  )
  expect(host.querySelector('a')?.textContent).toBe(label)
  expect(host.querySelector('a')?.getAttribute('href')).toBe(href)
  expect(fetchMock).not.toHaveBeenCalled()
})

it('shows a toast and opens import settings when initial import is required', async () => {
  const snapshot: IncrementalSyncSnapshot = {
    ...initial,
    streams: initial.streams.map((stream) =>
      stream.streamId === 'activities'
        ? { ...stream, status: 'skipped', reason: 'INITIAL_IMPORT_REQUIRED' }
        : stream,
    ),
  }
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={snapshot} hasActivities={false} />),
  )
  expect(host.textContent).not.toContain('Import your Garmin activities')
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(toast).toHaveBeenCalledWith(
    'info',
    expect.stringContaining('Import your Garmin activities'),
    'assessment-garmin-import',
  )
  expect(push).toHaveBeenCalledWith('/settings#garmin-data-import-heading')
  expect(fetchMock).not.toHaveBeenCalled()
})

it('opens import settings if the requirement appears after the page loads', async () => {
  const snapshot: IncrementalSyncSnapshot = {
    ...initial,
    streams: initial.streams.map((stream) =>
      stream.streamId === 'activities'
        ? { ...stream, status: 'skipped', reason: 'INITIAL_IMPORT_REQUIRED' }
        : stream,
    ),
  }
  const fetchMock = vi.fn().mockResolvedValue(json(snapshot))
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={initial} hasActivities={false} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(toast).toHaveBeenCalledWith(
    'info',
    expect.stringContaining('Import your Garmin activities'),
    'assessment-garmin-import',
  )
  expect(push).toHaveBeenCalledWith('/settings#garmin-data-import-heading')
  expect(refresh).not.toHaveBeenCalled()
})

it('reports a failed sync and refreshes any activities already saved', async () => {
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) =>
    options?.method === 'POST'
      ? json({ ...initial.streams[0], status: 'failed', reason: 'SYNC_FAILED' })
      : json(initial),
  )
  vi.stubGlobal('fetch', fetchMock)
  await act(async () => root.render(<AssessmentGarminSync initial={initial} hasActivities />))
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('did not finish')
  expect(host.textContent).not.toContain('Activities synced.')
  expect(refresh).toHaveBeenCalledOnce()
})

it('does not send a sync request when Garmin disconnects after the page loads', async () => {
  const disconnected = {
    ...initial,
    connection: 'disconnected',
    streams: initial.streams.map((stream) => ({
      ...stream,
      status: 'skipped',
      reason: 'NOT_CONNECTED',
    })),
  }
  const fetchMock = vi.fn().mockResolvedValue(json(disconnected))
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={initial} hasActivities={false} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/settings#connections-heading')
  expect(host.textContent).not.toContain('Activities synced.')
})

it('rechecks Garmin status on an explicit click when the initial read was unavailable', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', fetchMock)
  await act(async () => root.render(<AssessmentGarminSync initial={null} hasActivities={false} />))
  expect(fetchMock).not.toHaveBeenCalled()
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not finish')
})

it('shows a rate-limit wait and stops retries when the page is left', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) =>
    options?.method === 'POST'
      ? new Response(null, { status: 429, headers: { 'Retry-After': '5' } })
      : json(initial),
  )
  vi.stubGlobal('fetch', fetchMock)
  await act(async () =>
    root.render(<AssessmentGarminSync initial={initial} hasActivities={false} />),
  )
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button')!.click()
  })
  expect(host.textContent).toContain('Waiting to retry')
  await act(async () => root.render(<p>Left assessment</p>))
  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(fetchMock.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(1)
  expect(refresh).not.toHaveBeenCalled()
})
