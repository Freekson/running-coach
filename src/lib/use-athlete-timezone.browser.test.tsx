// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  AthleteTimezoneProvider,
  useAthleteTimezone,
  useAthleteTimezoneReady,
} from './use-athlete-timezone'
import { formatLocalDateTime } from './local-time'
import { activityTimezoneCookie } from './activity-history'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
let host: HTMLDivElement
let root: Root | undefined
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  refresh.mockClear()
  document.cookie = `${activityTimezoneCookie}=; Path=/; Max-Age=0`
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function Time({ dataZone }: { dataZone?: string }) {
  const timezone = useAthleteTimezone()
  const ready = useAthleteTimezoneReady(dataZone)
  return (
    <time data-ready={ready}>
      {timezone ? formatLocalDateTime('2026-12-31T23:30:00Z', timezone) : 'Loading local time'}
    </time>
  )
}
function Scene({
  preferred,
  serverZone,
  dataZone,
}: {
  preferred: string | null
  serverZone: string
  dataZone?: string
}) {
  return (
    <AthleteTimezoneProvider preferredTimezone={preferred} serverZone={serverZone}>
      <Time dataZone={dataZone} />
    </AthleteTimezoneProvider>
  )
}

it.each([
  ['Asia/Tokyo', 'Jan 1, 2027, 08:30'],
  ['Europe/Warsaw', 'Jan 1, 2027, 00:30'],
  ['America/New_York', 'Dec 31, 2026, 18:30'],
  ['UTC', 'Dec 31, 2026, 23:30'],
])('hydrates in the saved %s zone regardless of browser timezone', async (zone, expected) => {
  const scene = <Scene preferred={zone} serverZone={zone} />
  const errors: unknown[] = []
  host.innerHTML = renderToString(scene)
  expect(host.textContent).toBe(expected)
  await act(async () => {
    root = hydrateRoot(host, scene, { onRecoverableError: (error) => errors.push(error) })
  })
  expect(host.textContent).toBe(expected)
  expect(errors).toEqual([])
  expect(refresh).not.toHaveBeenCalled()
})

it('recovers stale view data when the shell already has the correct preference without repeating refreshes', async () => {
  root = createRoot(host)
  await act(async () =>
    root!.render(<Scene preferred="Asia/Tokyo" serverZone="Asia/Tokyo" dataZone="UTC" />),
  )
  expect(host.querySelector('time')?.dataset.ready).toBe('false')
  expect(refresh).toHaveBeenCalledOnce()
  await act(async () =>
    root!.render(<Scene preferred="Asia/Tokyo" serverZone="Asia/Tokyo" dataZone="UTC" />),
  )
  expect(refresh).toHaveBeenCalledOnce()
  await act(async () =>
    root!.render(<Scene preferred="Asia/Tokyo" serverZone="Asia/Tokyo" dataZone="Asia/Tokyo" />),
  )
  expect(host.querySelector('time')?.dataset.ready).toBe('true')
  expect(refresh).toHaveBeenCalledOnce()
})

it('hydrates a missing preference with a placeholder, remembers the browser and refreshes server filters once', async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const other = zone === 'UTC' ? 'Asia/Tokyo' : 'UTC'
  const scene = <Scene preferred={null} serverZone={other} />
  host.innerHTML = renderToString(scene)
  expect(host.textContent).toBe('Loading local time')
  const errors: unknown[] = []
  await act(async () => {
    root = hydrateRoot(host, scene, { onRecoverableError: (error) => errors.push(error) })
  })
  expect(host.textContent).toBe(formatLocalDateTime('2026-12-31T23:30:00Z', zone))
  expect(document.cookie).toContain(`${activityTimezoneCookie}=${encodeURIComponent(zone)}`)
  expect(refresh).toHaveBeenCalledOnce()
  expect(host.querySelector('time')?.dataset.ready).toBe('false')
  await act(async () => root!.render(<Scene preferred={null} serverZone={zone} />))
  expect(refresh).toHaveBeenCalledOnce()
  expect(host.querySelector('time')?.dataset.ready).toBe('true')
  expect(errors).toEqual([])
})

it('refreshes date-based server data at athlete midnight and on returning to a stale tab', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T14:59:40Z'))
  root = createRoot(host)
  await act(async () => root!.render(<Scene preferred="Asia/Tokyo" serverZone="Asia/Tokyo" />))
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(refresh).toHaveBeenCalledOnce()
  vi.setSystemTime(new Date('2027-01-02T00:00:00Z'))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(refresh).toHaveBeenCalledTimes(2)
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(refresh).toHaveBeenCalledTimes(2)
})
