vi.mock('@/lib/use-athlete-timezone', () => ({ useAthleteTimezone: () => 'Asia/Tokyo' }))
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('@/lib/use-browser-locale', () => ({ useBrowserLocale: () => 'en-GB' }))
const lifecycleActions = vi.hoisted(() => ({
  pause: vi.fn(),
  finish: vi.fn(),
  rename: vi.fn(),
  retry: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: lifecycleActions.refresh }) }))
vi.mock('../../../plans/actions', () => ({
  pausePlanAction: lifecycleActions.pause,
  endPlanAction: lifecycleActions.finish,
  renamePlanAction: lifecycleActions.rename,
  retryPlanCleanupAction: lifecycleActions.retry,
}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => lifecycleActions.toast }))
import { PlanLifecycleRoute } from '../../../plans/plan-lifecycle-route'
import { PlanHistoryScreen } from './plan-history-screen'
import { PlanHistoryRoute } from './plan-history-route'
import { currentVersionId, historyFixture, historicalFixture } from './plan-history.fixtures'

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
it.each(['Pause plan', 'Finish plan'] as const)(
  'confirms %s from the plan details and reloads its status',
  async (label) => {
    lifecycleActions.pause.mockResolvedValue({ success: true })
    lifecycleActions.finish.mockResolvedValue({ success: true })
    await act(async () =>
      root.render(
        <PlanHistoryScreen
          data={historyFixture}
          lifecycle={
            <PlanLifecycleRoute
              name="Synthetic plan"
              fallbackName="Synthetic goal"
              planId={historyFixture.planId}
              revisionId={currentVersionId}
              canPause
              canFinish
              cleanupPending={false}
            />
          }
        />,
      ),
    )
    const button = (scope: ParentNode) =>
      [...scope.querySelectorAll('button')].find(
        (control) => control.textContent?.trim() === label,
      )!
    await click(host.querySelector('button[aria-label="Plan actions for Synthetic plan"]')!)
    await click(button(host))
    const dialog = host.querySelector('dialog[open]')!
    expect(dialog.textContent).toContain('Intervals.icu')
    expect(lifecycleActions.pause).not.toHaveBeenCalled()
    expect(lifecycleActions.finish).not.toHaveBeenCalled()
    await click(button(dialog))
    const command = {
      planId: historyFixture.planId,
      expectedRevisionId: currentVersionId,
      confirm: true,
    }
    if (label === 'Pause plan')
      expect(lifecycleActions.pause).toHaveBeenCalledExactlyOnceWith(command)
    else
      expect(lifecycleActions.finish).toHaveBeenCalledExactlyOnceWith({
        ...command,
        status: 'CANCELED',
        removeRemoteWorkouts: true,
      })
    expect(lifecycleActions.refresh).toHaveBeenCalledOnce()
    expect(host.querySelector('dialog[open]')).toBeNull()
  },
)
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
  await act(async () => root.render(<PlanHistoryScreen data={data} />))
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
      />,
    ),
  )
  expect(host.textContent).toContain('Estimated 12–18 weeks')
})

it('shows readable local version dates, phases and collapsed narrative without raw identifiers or JSON', async () => {
  await act(async () => root.render(<PlanHistoryScreen data={historyFixture} />))
  expect(host.querySelector('h1')?.textContent).toBe('Training plan')
  expect(host.querySelector('time')?.textContent).toBe('16 Nov 2026, 08:30')
  expect(host.textContent).toContain('Version 2')
  expect(host.querySelector('#plan-version')).toBeNull()
  expect(host.textContent).toContain('Sun, Mon, Tue, Wed, Thu, Fri, Sat')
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

it('marks completed workouts in the saved schedule calendar', async () => {
  const completedData = {
    ...historyFixture,
    revision: {
      ...historyFixture.revision,
      workouts: historyFixture.revision.workouts.map((workout, index) =>
        index === 0 ? { ...workout, completed: true } : workout,
      ),
    },
  }
  await act(async () => root.render(<PlanHistoryScreen data={completedData} />))
  expect(host.querySelector('[data-status="completed"]')).not.toBeNull()
})

it('shows the current plan without a version selector and retains read-only historical links', async () => {
  await act(async () => root.render(<PlanHistoryRoute data={historyFixture} />))
  expect(host.querySelector('#plan-version')).toBeNull()
  expect(host.textContent).not.toContain('Plan version')
  await act(async () => root.render(<PlanHistoryRoute data={historicalFixture} />))
  expect(host.textContent).toContain('Historical version')
  expect(
    host.querySelector(`a[href="/training/plan/${historyFixture.planId}"]`)?.textContent,
  ).toContain('View current plan')
  expect(host.querySelector('[aria-label="View Earlier saved easy run details"]')).not.toBeNull()
  expect(host.querySelector('a[href*="/refresh"]')).toBeNull()
})

it('groups the four management actions in the header menu and renames through it', async () => {
  const publish = vi.fn()
  lifecycleActions.rename.mockResolvedValue({ success: true })
  const updateHref = `/training/plan/refresh?planId=${historyFixture.planId}`
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={historyFixture}
        publication={<button onClick={publish}>Publish workouts</button>}
        lifecycle={
          <PlanLifecycleRoute
            name="Synthetic plan"
            fallbackName="Synthetic goal"
            planId={historyFixture.planId}
            revisionId={currentVersionId}
            updateHref={updateHref}
            canPause
            canFinish
            cleanupPending={false}
          />
        }
      />,
    ),
  )
  const actions = host.querySelector('[aria-label="Plan actions"]')!
  expect(actions.textContent).toContain('Publish to Intervals.icu')
  expect(host.textContent).not.toContain('Manage plan')
  expect(actions.querySelector('a[href*="/refresh"]')).toBeNull()
  expect(actions.textContent).not.toContain('Download plan')
  expect(actions.textContent).not.toContain('Rename plan')
  const header = host.querySelector('h1')!.closest('header')!
  const trigger = header.querySelector<HTMLButtonElement>(
    'button[aria-label="Plan actions for Synthetic plan"]',
  )!
  await click(trigger)
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!
  expect([...menu.children].map((action) => action.textContent)).toEqual([
    'Update plan',
    'Rename plan',
    'Pause plan',
    'Finish plan',
  ])
  expect(menu.querySelector('a')?.getAttribute('href')).toBe(updateHref)
  await click(menu.querySelector('button')!)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Rename plan')
  const save = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent === 'Save name',
  )!
  await click(save)
  expect(lifecycleActions.rename).toHaveBeenCalledExactlyOnceWith({
    planId: historyFixture.planId,
    name: 'Synthetic plan',
  })
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(lifecycleActions.refresh).toHaveBeenCalledOnce()
  expect(publish).not.toHaveBeenCalled()
})

it('keeps resume and cleanup visible in the header of a paused plan', async () => {
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{ ...historyFixture, canUpdate: false, paused: true, canResume: true }}
        lifecycle={
          <PlanLifecycleRoute
            name={null}
            fallbackName="Synthetic goal"
            planId={historyFixture.planId}
            revisionId={currentVersionId}
            canPause={false}
            canFinish
            cleanupPending
          />
        }
      />,
    ),
  )
  const header = host.querySelector('h1')!.closest('header')!
  expect(header.querySelector('a[href*="/refresh"]')?.textContent).toBe('Resume plan')
  expect(header.textContent).toContain('Retry workout removal')
  const trigger = header.querySelector<HTMLButtonElement>(
    'button[aria-label="Plan actions for Synthetic goal"]',
  )!
  await click(trigger)
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!
  expect([...menu.children].map((action) => action.textContent)).toEqual([
    'Rename plan',
    'Finish plan',
  ])
})

it('allows reading historical session steps without exposing editing or publication', async () => {
  const before = structuredClone(historicalFixture)
  const publish = vi.fn()
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={historicalFixture}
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

it('does not render an empty actions card for a read-only plan', async () => {
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{ ...historyFixture, canUpdate: false }}
        publication={<button>Publish</button>}
      />,
    ),
  )
  expect(host.querySelector('#plan-version')).toBeNull()
  expect(host.querySelector('[aria-label="Plan actions"]')).toBeNull()
  expect(host.textContent).not.toContain('Update plan')
  expect(host.textContent).not.toContain('Publish')
})

it('keeps publication outcomes inspectable on a terminal plan without offering a publish action', async () => {
  await act(async () =>
    root.render(
      <PlanHistoryScreen
        data={{ ...historyFixture, canUpdate: false, outcome: 'Completed' }}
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
