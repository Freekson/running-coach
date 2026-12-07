// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AthleteTimezoneProvider } from '@/lib/use-athlete-timezone'
import { WeightHistoryPanel } from './weight-history-panel'
import type { WeightReading } from './weight-history'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

it('advances the chart at athlete midnight and reconciles refreshed readings while retaining local additions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T14:59:00Z'))
  const reading = (date: string, valueKg: number): WeightReading => ({
    id: date,
    measuredOn: date,
    measuredAt: `${date}T02:00:00Z`,
    createdAt: `${date}T02:00:00Z`,
    valueKg,
  })
  const initial = [reading('2026-12-31', 70), reading('2026-12-25', 69)]
  const added = [reading('2026-12-30', 72)]
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const scene = (readings: WeightReading[]) => (
    <AthleteTimezoneProvider preferredTimezone="Asia/Tokyo" serverZone="Asia/Tokyo">
      <WeightHistoryPanel
        initialPeriod="7D"
        initialChartWeights={readings}
        recentWeights={readings}
        addedWeights={added}
        system="METRIC"
        notice=""
        onAdd={() => {}}
      />
    </AthleteTimezoneProvider>
  )
  try {
    await act(async () => root.render(scene(initial)))
    expect(host.querySelector('[class*="trendDates"]')?.textContent).toContain('Dec 31, 2026')
    expect(host.querySelector('button[aria-label*="69.0 kg on Dec 25"]')).not.toBeNull()
    vi.setSystemTime(new Date('2026-12-31T15:01:00Z'))
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(refresh).toHaveBeenCalledOnce()
    expect(host.querySelector('[class*="trendDates"]')?.textContent).toContain('Jan 1, 2027')
    expect(host.querySelector('button[aria-label*="69.0 kg on Dec 25"]')).toBeNull()

    const updated = [reading('2027-01-01', 71), ...initial]
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ items: updated }))
    vi.stubGlobal('fetch', fetchMock)
    await act(async () => root.render(scene(updated)))
    expect(host.querySelector('button[aria-label*="71.0 kg on Jan 1"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label*="72.0 kg on Dec 30"]')).not.toBeNull()
    let finishStaleRequest!: (response: Response) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishStaleRequest = resolve
        }),
    )
    await act(async () => {
      ;[...host.querySelectorAll<HTMLButtonElement>('[aria-label="Chart period"] button')]
        .find((button) => button.textContent === '30D')!
        .click()
    })
    const refreshed = [reading('2027-01-01', 73), ...initial]
    fetchMock.mockResolvedValue(Response.json({ items: refreshed }))
    await act(async () => root.render(scene(refreshed)))
    await act(async () => finishStaleRequest(Response.json({ items: initial })))
    expect(host.querySelector('button[aria-label*="73.0 kg on Jan 1"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label*="72.0 kg on Dec 30"]')).not.toBeNull()
    expect(
      fetchMock.mock.calls.every(([url]) => String(url).startsWith('/api/athlete/weight?')),
    ).toBe(true)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
