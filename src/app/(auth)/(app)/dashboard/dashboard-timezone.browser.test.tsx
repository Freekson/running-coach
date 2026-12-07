// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AthleteTimezoneProvider } from '@/lib/use-athlete-timezone'
import { DashboardContent } from './dashboard-content'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

it('reloads and recovers Dashboard after a preference change between its data and shell reads', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const scene = (timezone: string) => (
    <AthleteTimezoneProvider preferredTimezone="Asia/Tokyo" serverZone="Asia/Tokyo">
      <DashboardContent
        asOfInstant="2026-12-31T23:30:00Z"
        timezone={timezone}
        system="METRIC"
        overview={null}
        recent={[]}
        health={null}
        sync={null}
      />
    </AthleteTimezoneProvider>
  )
  try {
    await act(async () => root.render(scene('UTC')))
    expect(host.textContent).toContain('Loading dashboard')
    expect(refresh).toHaveBeenCalledOnce()
    await act(async () => root.render(scene('Asia/Tokyo')))
    expect(host.querySelector('h1')).not.toBeNull()
    expect(host.querySelector('time')?.textContent).toContain('Jan 1, 2027')
    expect(host.textContent).not.toContain('Loading dashboard')
    expect(refresh).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
