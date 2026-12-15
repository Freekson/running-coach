vi.mock('@/lib/use-athlete-timezone', () => ({ useAthleteTimezone: () => 'Asia/Tokyo' }))
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const router = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/lib/use-browser-locale', () => ({ useBrowserLocale: () => 'en-GB' }))
import { PlanHistoryScreen } from './plan-history-screen'
import { PlanHistoryRoute } from './plan-history-route'
import {
  currentVersionId,
  historyFixture,
  historicalFixture,
  oldVersionId,
} from './plan-history.fixtures'

let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const click = async (element: HTMLElement) => {
  await act(async () => element.click())
}
it('distinguishes adaptive estimates, confirmed events and dated workouts', async () => {
  const macroPlan = {
    startDate: '2026-11-16',
    strategy: 'Reassess after recorded progress.',
    estimatedHorizon: null,
    confidence: 'low' as const,
    unknowns: ['More observations needed.'],
    phases: [
      {
        label: 'Build readiness',
        notes: '',
        estimatedDuration: null,
        readinessCriteria: 'Comfortable consistent training.',
      },
    ],
  }
  const data = {
    ...historyFixture,
    revision: {
      ...historyFixture.revision,
      macroPlan,
      constraints: { ...historyFixture.revision.constraints, eventDate: '2027-03-21' },
    },
  }
  await act(async () => root.render(<PlanHistoryScreen data={data} onSelectVersion={vi.fn()} />))
  expect(host.textContent).toContain('Estimated horizon')
  expect(host.textContent).toContain('Estimate unavailable')
  expect(host.textContent).toContain('Confirmed event21 Mar 2027')
  expect(host.textContent).toContain('Estimate confidence: low')
  expect(host.textContent).toContain('More observations needed.')
  expect(host.textContent).toContain('Saved workouts')
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{
          ...data,
          revision: {
            ...data.revision,
            macroPlan: { ...macroPlan, estimatedHorizon: { minWeeks: 12, maxWeeks: 18 } },
          },
        }}
        onSelectVersion={vi.fn()}
      />,
    ),
  )
  expect(host.textContent).toContain('Estimated 12–18 weeks')
})

it('shows readable local version dates, phases and collapsed narrative without raw identifiers or JSON', async () => {
  await act(async () =>
    root.render(<PlanHistoryScreen data={historyFixture} onSelectVersion={vi.fn()} />),
  )
  expect(host.querySelector('h1')?.textContent).toBe('Plan history')
  expect(host.querySelector('time')?.textContent).toBe('16 Nov 2026, 08:30')
  expect(host.textContent).toContain('Version 2 (current)')
  expect(host.textContent).toContain('3 sessions/week')
  expect(host.querySelector('[aria-labelledby="saved-plan-phases"] ol')).not.toBeNull()
  const strategy = [...host.querySelectorAll('details')].find(
    (el) => el.querySelector('summary')?.textContent === 'Read training strategy',
  )!
  expect(strategy.open).toBe(false)
  expect(host.querySelector('textarea')).toBeNull()
  for (const raw of [
    historyFixture.planId,
    currentVersionId,
    '2026-11-15T23:30',
    'Original approved snapshot JSON',
    'UTC',
  ])
    expect(host.textContent).not.toContain(raw)
})

it('only navigates to the selected saved version and resets the calendar to that version', async () => {
  await act(async () => root.render(<PlanHistoryRoute data={historyFixture} />))
  expect(router.push).not.toHaveBeenCalled()
  await click(host.querySelector('#plan-version')!)
  const options = host.querySelectorAll<HTMLElement>('[role="option"]')
  await act(async () =>
    options[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
  )
  expect(document.activeElement).toBe(options[1])
  await click(options[1])
  expect(router.push).toHaveBeenCalledWith(
    `/training/plan/${historyFixture.planId}?revisionId=${oldVersionId}`,
  )
  await act(async () => root.render(<PlanHistoryRoute data={historicalFixture} />))
  expect(host.textContent).toContain('Historical version')
  expect(host.querySelector('[aria-label="View Earlier saved easy run details"]')).not.toBeNull()
  expect(host.querySelector('a[href*="/refresh"]')).toBeNull()
})

it('allows reading historical session steps without exposing editing or publication', async () => {
  const before = structuredClone(historicalFixture)
  const publish = vi.fn()
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={historicalFixture}
        onSelectVersion={vi.fn()}
        publication={<button onClick={publish}>Publish</button>}
      />,
    ),
  )
  await click(host.querySelector('[aria-label="View Earlier saved easy run details"]')!)
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Earlier saved easy run')
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Free effort')
  expect(host.textContent).not.toContain('Move session')
  expect(host.textContent).not.toContain('Publish')
  expect(publish).not.toHaveBeenCalled()
  expect(historicalFixture).toEqual(before)
})

it('keeps version selection and download available when plan actions are not allowed', async () => {
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{ ...historyFixture, canUpdate: false }}
        onSelectVersion={vi.fn()}
        publication={<button>Publish</button>}
      />,
    ),
  )
  expect(host.querySelector<HTMLButtonElement>('#plan-version')?.disabled).toBe(false)
  expect(host.textContent).toContain('Download plan version')
  expect(host.textContent).not.toContain('Update plan')
  expect(host.textContent).not.toContain('Publish')
})

it('keeps publication outcomes inspectable on a terminal plan without offering a publish action', async () => {
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{ ...historyFixture, canUpdate: false, outcome: 'Completed' }}
        onSelectVersion={vi.fn()}
        publication={<button>Publish</button>}
        publicationHistory={
          <details>
            <summary>Intervals.icu publication outcomes</summary>
            <p>Published to Intervals.icu</p>
          </details>
        }
      />,
    ),
  )
  expect(host.textContent).toContain('Intervals.icu publication outcomes')
  expect(host.querySelector('button')?.textContent).not.toBe('Publish')
  expect(host.textContent).toContain('Completed plan')
})

it('downloads the exact selected snapshot only on request, without rendering it as a textarea', async () => {
  let captured: Blob | undefined
  const createUrl = vi.fn((blob: Blob) => {
    captured = blob
    return 'blob:synthetic-version'
  })
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createUrl
      static revokeObjectURL = vi.fn()
    },
  )
  let filename = ''
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filename = this.download
  })
  await act(async () =>
    root.render(<PlanHistoryScreen data={historicalFixture} onSelectVersion={vi.fn()} />),
  )
  expect(createUrl).not.toHaveBeenCalled()
  await click(
    [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Download plan version',
    )!,
  )
  expect(filename).toBe('training-plan-version-1.json')
  const json = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(captured!)
  })
  expect(json).toBe(historicalFixture.revision.downloadJson)
  expect(host.querySelector('textarea')).toBeNull()
})

it('disables version selection and snapshot actions while the next version is loading', async () => {
  await act(async () =>
    root.render(<PlanHistoryScreen data={historyFixture} onSelectVersion={vi.fn()} pending />),
  )
  expect(host.querySelector('main')?.getAttribute('aria-busy')).toBe('true')
  expect(host.querySelector<HTMLButtonElement>('#plan-version')?.disabled).toBe(true)
  const download = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Download plan version',
  )!
  expect(download.disabled).toBe(true)
})
