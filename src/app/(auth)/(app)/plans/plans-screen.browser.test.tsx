// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlansOverview } from '@/lib/plans-overview'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import { PlansScreen } from './plans-screen'
import { PlanCard } from './plan-card'
import { AthleteTimezoneProvider } from '@/lib/use-athlete-timezone'
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
import {
  browserDrafts,
  browserDraftChanged,
  deletedDraftKey,
  removeBrowserDrafts,
} from './browser-drafts'
import {
  emptyWizard,
  wizardStorageKey,
  wizardGoalStorageKey,
  wizardDraftStorageKey,
} from '../training/plan/new/wizard-state'
const { notify } = vi.hoisted(() => ({ notify: vi.fn() }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
let host: HTMLDivElement, root: Root
const onDelete = vi.fn<LifecycleActions['onDelete']>()
const onEnd = vi.fn<LifecycleActions['onEnd']>()
const onCleanup = vi.fn<LifecycleActions['onCleanup']>()
const refresh = vi.fn()
const plan: PlansOverview['plans'][number] = {
  id: 'plan',
  goalId: 'goal',
  goalName: 'Synthetic goal',
  archived: false,
  status: 'ACTIVE',
  endedAt: null,
  revisionId: 'revision',
  cleanup: 'kept',
  publication: 'unsent',
  nextSession: { name: 'Easy run', date: '2027-01-02' },
  revisionNumber: 2,
  detailWindow: { startDate: '2027-01-01', endDate: '2027-01-28' },
}
const draft: PlansOverview['drafts'][number] = {
  id: '00000000-0000-4000-8000-000000000001',
  goalId: 'goal',
  goalName: 'Synthetic draft',
  planId: null,
  state: 'DRAFT',
  version: 2,
  resumable: true,
  recoveryJson: '{}',
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  onDelete.mockReset().mockResolvedValue({ success: true })
  onEnd.mockReset().mockResolvedValue({ success: true })
  onCleanup.mockReset().mockResolvedValue({ success: true })
  refresh.mockReset()
  notify.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
async function render(
  data: Omit<PlansOverview, 'assessments'> & Partial<Pick<PlansOverview, 'assessments'>> = {
    plans: [plan],
    drafts: [draft],
  },
) {
  await act(async () =>
    root.render(
      <PlansScreen
        data={{ assessments: [], ...data }}
        ownerId="owner"
        actions={{ onDelete, onEnd, onCleanup }}
        onChanged={refresh}
      />,
    ),
  )
}
async function button(name: string, scope: ParentNode = host) {
  const target = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name + ' for Synthetic goal',
  )
  expect(target).toBeDefined()
  await act(async () => target!.click())
}
function browserCopy() {
  return JSON.stringify({
    ...emptyWizard,
    goalId: 'goal',
    text: 'generated text',
    setup: {
      draftId: draft.id,
      version: 2,
      goalName: draft.goalName,
      goalDate: null,
      constraints: {
        sessionsPerWeek: 3,
        availableWeekdays: [1, 3, 5],
        maxSessionMinutes: 60,
        startDate: null,
        timezone: 'UTC',
      },
      measurementSystem: 'METRIC',
      today: '2027-01-01',
    },
  })
}

const assessment: PlansOverview['assessments'][number] = {
  goalId: 'goal',
  goalName: 'Synthetic goal',
  scheduledDate: '2027-01-02',
  datePassed: false,
  stage: 'scheduled',
  draftId: draft.id,
}

it('shows one in-progress assessment and keeps its linked draft and browser data recoverable', async () => {
  const raw = browserCopy()
  localStorage.setItem(wizardStorageKey('owner'), raw)
  localStorage.setItem(wizardGoalStorageKey('owner', 'goal'), raw)
  localStorage.setItem(wizardDraftStorageKey('owner', draft.id, draft.version), raw)
  await render({ plans: [], drafts: [draft], assessments: [assessment] })
  expect(host.textContent).toContain('Plans in progress')
  expect(host.textContent).toContain('Assessment scheduled')
  expect(host.textContent).not.toContain('No active plans')
  expect(
    host.querySelector('a[href="/goals/goal/assessment?draftId=' + draft.id + '"]'),
  ).not.toBeNull()
  await button('Drafts')
  expect(host.textContent).toContain('No drafts')
  expect(host.textContent).not.toContain('Continue draft')
  expect(localStorage.getItem(wizardDraftStorageKey('owner', draft.id, draft.version))).toBe(raw)
  expect(onDelete).not.toHaveBeenCalled()
})

it('labels an overdue assessment as missed without prompting a move', async () => {
  await render({ plans: [], drafts: [], assessments: [{ ...assessment, datePassed: true }] })
  expect(host.textContent).toContain('Assessment missed')
  expect(host.textContent).not.toContain('Assessment scheduled')
  expect(host.textContent).not.toMatch(/reschedule|change the date/i)
  expect(host.querySelector('a[href^="/goals/goal/assessment"]')).not.toBeNull()
})

it('keeps a goal-only browser draft available through the same assessment process', async () => {
  const raw = JSON.stringify({ ...emptyWizard, goalId: 'goal', text: 'unsaved response' })
  localStorage.setItem(wizardGoalStorageKey('owner', 'goal'), raw)
  await render({
    plans: [],
    drafts: [],
    assessments: [{ ...assessment, draftId: null, stage: 'ready' }],
  })
  expect(host.querySelector('a[href="/training/plan/new?goalId=goal"]')).not.toBeNull()
  await button('Drafts')
  expect(host.textContent).toContain('No drafts')
  expect(localStorage.getItem(wizardGoalStorageKey('owner', 'goal'))).toBe(raw)
})

it('offers recovery for a different goal-only browser copy instead of opening the wrong one', async () => {
  const current = JSON.stringify({ ...emptyWizard, goalId: 'goal', text: 'current response' })
  const older = JSON.stringify({ ...emptyWizard, goalId: 'goal', text: 'older response' })
  localStorage.setItem(wizardStorageKey('owner'), current)
  localStorage.setItem(wizardGoalStorageKey('owner', 'goal'), older)
  await render({ plans: [], drafts: [], assessments: [{ ...assessment, draftId: null }] })
  await button('Drafts')
  expect(host.textContent).toContain('Download draft')
  expect(host.textContent).not.toContain('Continue draft')
  expect(localStorage.getItem(wizardStorageKey('owner'))).toBe(current)
  expect(localStorage.getItem(wizardGoalStorageKey('owner', 'goal'))).toBe(older)
})

it.each([
  ['record', 'Record assessment', 'Record assessment'],
  ['needs_attention', 'Assessment needs attention', 'Review assessment'],
  ['ready', 'Ready to create plan', 'Create training plan'],
] as const)('shows the %s stage with its next action', async (stage, label, action) => {
  await render({ plans: [], drafts: [draft], assessments: [{ ...assessment, stage }] })
  expect(host.textContent).toContain(label)
  const link = [...host.querySelectorAll<HTMLAnchorElement>('a')].find((item) =>
    item.textContent?.includes(action),
  )!
  expect(link.getAttribute('href')).toBe(
    stage === 'ready'
      ? `/training/plan/new?goalId=goal&draftId=${draft.id}`
      : `/goals/goal/assessment?draftId=${draft.id}`,
  )
})

it('preserves divergent browser copies and does not mark the linked server draft deleted', async () => {
  const current = browserCopy()
  const older = JSON.stringify({ ...JSON.parse(current), text: 'older response' })
  localStorage.setItem(wizardDraftStorageKey('owner', draft.id, draft.version), current)
  localStorage.setItem(wizardStorageKey('owner'), older)
  await render({ plans: [], drafts: [draft], assessments: [assessment] })
  await button('Drafts')
  expect(host.textContent).toContain('Download')
  await button('Delete draft')
  await button('Delete draft', host.querySelector('dialog')!)
  expect(localStorage.getItem(wizardDraftStorageKey('owner', draft.id, draft.version))).toBe(
    current,
  )
  expect(localStorage.getItem(deletedDraftKey('owner', draft.id))).toBeNull()
  expect(onDelete).not.toHaveBeenCalled()
})

it('replaces the assessment card with the saved plan after approval', async () => {
  await render({ plans: [], drafts: [draft], assessments: [{ ...assessment, stage: 'ready' }] })
  expect(host.textContent).toContain('Ready to create plan')
  await render({ plans: [plan], drafts: [], assessments: [] })
  expect(host.textContent).not.toContain('Ready to create plan')
  expect(host.querySelector('a[href="/training/plan/plan"]')).not.toBeNull()
})

it('offers view, update, history and confirmed cancellation, with remote removal unchecked', async () => {
  await render()
  expect(host.querySelector('[aria-label*="Complete plan"]')).toBeNull()
  expect(host.querySelector('a[aria-label="Update plan for Synthetic goal"]')).not.toBeNull()
  expect(host.querySelector('a[aria-label="Plan history for Synthetic goal"]')).not.toBeNull()
  await button('Cancel plan')
  expect(onEnd).not.toHaveBeenCalled()
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Recorded activities and saved versions stay intact')
  const checkbox = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!
  expect(checkbox.checked).toBe(false)
  await button('Cancel plan', dialog)
  expect(onEnd).toHaveBeenCalledWith({
    planId: 'plan',
    expectedRevisionId: 'revision',
    confirm: true,
    removeRemoteWorkouts: false,
    status: 'CANCELED',
  })
  expect(refresh).toHaveBeenCalledOnce()
})
it('submits remote cleanup only after explicit selection and retains failure for retry', async () => {
  onEnd.mockResolvedValue({ success: false, error: 'Reload Plans before trying again.' })
  await render()
  expect(host.textContent).not.toContain('Mark as completed')
  expect(host.querySelector('article .badge')).toBeNull()
  await button('Cancel plan')
  const checkbox = host.querySelector<HTMLInputElement>('dialog input[type=checkbox]')!
  await act(async () => checkbox.click())
  await button('Cancel plan', host.querySelector('dialog')!)
  expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ removeRemoteWorkouts: true }))
  expect(notify).toHaveBeenCalledWith('error', 'Reload Plans before trying again.')
  expect(host.querySelector('dialog[open]')).not.toBeNull()
  expect(refresh).not.toHaveBeenCalled()
})
it('filters past outcomes, separates history, and never offers terminal update/publication', async () => {
  await render({
    plans: [
      plan,
      {
        ...plan,
        id: 'completed',
        goalName: 'Completed goal',
        status: 'COMPLETED',
        endedAt: '2027-01-04T23:30:00Z',
      },
      {
        ...plan,
        id: 'canceled',
        goalName: 'Canceled goal',
        status: 'CANCELED',
        endedAt: '2027-01-03T01:00:00Z',
        cleanup: 'pending',
      },
    ],
    drafts: [],
  })
  expect(host.textContent).not.toContain('Completed goal')
  await button('Past')
  expect(host.textContent).toContain('Completed goal')
  expect(host.textContent).toContain('Canceled goal')
  expect(host.textContent).not.toContain('Update plan')
  expect(host.textContent).not.toContain('Cancel plan')
  expect(
    Array.from(host.querySelectorAll('button')).some((button) => button.textContent === 'Publish'),
  ).toBe(false)
  expect(host.querySelector('a[aria-label^="Plan history"]')).not.toBeNull()
  expect(host.textContent).toContain('Goal achieved from recorded activities')
  await act(async () => host.querySelector<HTMLButtonElement>('#past-plan-status')!.click())
  await button('Canceled', host.querySelector('[role=listbox]')!)
  expect(host.textContent).not.toContain('Completed goal')
  expect(host.textContent).toContain('Canceled goal')
  await button('Retry remote cleanup')
  expect(onCleanup).not.toHaveBeenCalled()
  await button('Confirm remote cleanup', host.querySelector('dialog')!)
  expect(onCleanup).toHaveBeenCalledWith({
    planId: 'canceled',
    expectedRevisionId: 'revision',
    confirm: true,
  })
})
it('deletes all matching browser aliases and the server draft immediately without touching another owner or changed local draft', async () => {
  const raw = browserCopy(),
    key = wizardStorageKey('owner'),
    goalKey = wizardGoalStorageKey('owner', 'goal')
  localStorage.setItem(key, raw)
  localStorage.setItem(goalKey, raw)
  localStorage.setItem(wizardStorageKey('different-owner'), raw)
  await render()
  await button('Drafts')
  expect(host.textContent).toContain('Continue draft')
  expect(host.querySelector('a[href*="draftId="]')?.getAttribute('href')).toBe(
    `/training/plan/new?goalId=${draft.goalId}&draftId=${draft.id}`,
  )
  await button('Delete draft')
  expect(host.querySelector('dialog')?.textContent).toContain('Synthetic draft')
  await button('Delete draft', host.querySelector('dialog')!)
  expect(onDelete).toHaveBeenCalledWith({ draftId: draft.id, expectedVersion: 2, confirm: true })
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(goalKey)).toBeNull()
  expect(localStorage.getItem(wizardStorageKey('different-owner'))).toBe(raw)
  expect(localStorage.getItem(deletedDraftKey('owner', draft.id))).toBe('deleted')
  expect(host.textContent).not.toContain('Continue draft')
  expect(host.textContent).not.toContain('Continue draft')
  await render({ plans: [plan], drafts: [] })
  await button('Drafts')
  expect(host.textContent).not.toContain('Continue draft')
})
it('removes browser-only work with compare-and-delete and responds to other-tab storage changes', async () => {
  const key = wizardStorageKey('owner')
  const old = JSON.stringify({ ...emptyWizard, goalId: 'goal', text: 'old work' })
  localStorage.setItem(key, old)
  await render({ plans: [], drafts: [] })
  await button('Drafts')
  await button('Delete draft')
  const replacement = JSON.stringify({
    ...emptyWizard,
    goalId: 'another',
    text: 'new draft from another tab',
  })
  localStorage.setItem(key, replacement)
  await button('Delete draft', host.querySelector('dialog')!)
  expect(localStorage.getItem(key)).toBe(replacement)
  expect(onDelete).not.toHaveBeenCalled()
  await act(async () => {
    localStorage.removeItem(key)
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  expect(host.textContent).not.toContain('Continue draft')
})
it('preserves browser recovery when deletion fails or a newer local value replaces a captured alias', async () => {
  localStorage.setItem(wizardStorageKey('owner'), browserCopy())
  await render()
  await button('Drafts')
  onDelete.mockResolvedValue({ success: false, error: 'Changed on another device.' })
  await button('Delete draft')
  await button('Delete draft', host.querySelector('dialog')!)
  expect(host.textContent).toContain('Continue draft')
  expect(notify).toHaveBeenCalledWith('error', 'Changed on another device.')
  const captured = browserDrafts(localStorage, 'owner')
  localStorage.setItem(captured[0].key, 'different recovery payload')
  await act(async () => removeBrowserDrafts(localStorage, 'owner', captured, draft.id))
  expect(localStorage.getItem(captured[0].key)).toBe('different recovery payload')
  await act(async () => window.dispatchEvent(new Event(browserDraftChanged)))
  expect(host.textContent).toContain('Recoverable browser draft')
})
it('paginates large histories and keeps empty lists readable', async () => {
  await render({
    plans: Array.from({ length: 10 }, (_, i) => ({
      ...plan,
      id: String(i),
      goalName: 'Plan ' + i,
    })),
    drafts: [],
  })
  expect(host.querySelectorAll('article')).toHaveLength(9)
  await button('Next')
  expect(host.querySelectorAll('article')).toHaveLength(1)
  await button('Past')
  expect(host.textContent).toContain('No past plans')
  await button('Drafts')
  expect(host.textContent).toContain('No drafts')
})

it('preserves explicit recovery of an older remote cleanup after automatic completion', async () => {
  await render({
    plans: [{ ...plan, status: 'COMPLETED', cleanup: 'pending', endedAt: '2027-01-04T12:00:00Z' }],
    drafts: [],
  })
  await button('Past')
  expect(onCleanup).not.toHaveBeenCalled()
  await button('Retry remote cleanup')
  expect(onCleanup).not.toHaveBeenCalled()
  await button('Confirm remote cleanup', host.querySelector('dialog')!)
  expect(onCleanup).toHaveBeenCalledOnce()
})

it.each(['sent', 'partial', 'attention'] as const)(
  'offers first-time cleanup for an automatically completed Plan with %s publications',
  async (publication) => {
    await render({
      plans: [
        {
          ...plan,
          status: 'COMPLETED',
          publication,
          cleanup: 'kept',
          endedAt: '2027-01-04T12:00:00Z',
        },
      ],
      drafts: [],
    })
    await button('Past')
    expect(host.querySelector('[aria-label^="Cancel plan"]')).toBeNull()
    expect(onCleanup).not.toHaveBeenCalled()
    await button('Remove future workouts from Intervals.icu')
    expect(onCleanup).not.toHaveBeenCalled()
    await button('Confirm remote cleanup', host.querySelector('dialog')!)
    expect(onCleanup).toHaveBeenCalledWith({
      planId: plan.id,
      expectedRevisionId: plan.revisionId,
      confirm: true,
    })
    expect(onEnd).not.toHaveBeenCalled()
  },
)

it('shows cancellation in the athlete zone across the year boundary without changing date-only detail', async () => {
  const ended = { ...plan, status: 'CANCELED' as const, endedAt: '2026-12-31T23:30:00Z' }
  await act(async () =>
    root.render(
      <AthleteTimezoneProvider preferredTimezone="Europe/Warsaw" serverZone="Europe/Warsaw">
        <PlanCard plan={ended} locale="en-US" pending={false} />
      </AthleteTimezoneProvider>,
    ),
  )
  expect(host.querySelector('time')?.textContent).toBe('Jan 1, 2027, 00:30')
  expect(host.textContent).toContain('Jan 28, 2027')
  expect(ended.endedAt).toBe('2026-12-31T23:30:00Z')
})
