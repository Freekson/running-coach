// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/Toast'
import { incrementalStreamIds, type IncrementalSyncSnapshot } from '@/lib/garmin-incremental-sync'
import { AssessmentGarminSync } from './assessment-garmin-sync'

const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

it('keeps the import notice visible when navigating to settings', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const snapshot: IncrementalSyncSnapshot = {
    connection: 'connected',
    streams: incrementalStreamIds.map((streamId) => ({
      streamId,
      status: streamId === 'activities' ? 'skipped' : 'idle',
      reason: streamId === 'activities' ? 'INITIAL_IMPORT_REQUIRED' : null,
      lastSuccessAt: null,
      retryAt: null,
    })),
  }
  try {
    await act(async () =>
      root.render(
        <ToastProvider>
          <AssessmentGarminSync initial={snapshot} hasActivities={false} />
        </ToastProvider>,
      ),
    )
    expect(host.querySelector('[aria-label="Notifications"]')?.textContent).toBe('')
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
    expect(push).toHaveBeenCalledWith('/settings#garmin-data-import-heading')
    expect(host.querySelector('[aria-label="Notifications"]')?.textContent).toContain(
      'Import your Garmin activities',
    )
    await act(async () =>
      root.render(
        <ToastProvider>
          <p>Settings</p>
        </ToastProvider>,
      ),
    )
    expect(host.querySelector('[aria-label="Notifications"]')?.textContent).toContain(
      'Import your Garmin activities',
    )
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
