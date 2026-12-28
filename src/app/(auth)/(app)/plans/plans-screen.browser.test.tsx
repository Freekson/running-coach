// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlansOverview } from '@/lib/plans-overview'
import type { LifecycleActions } from '@/lib/plan-lifecycle'
import { calendarDefinition } from '@/components/training/TrainingCalendar/TrainingCalendar.fixtures'
import type { PublicationActions } from '../training/plan/revision-publication'
import { publicationPreviewFixture } from '../training/plan/revision-publication.fixtures'
import { PlansScreen } from './plans-screen'
import { PlanCard } from './plan-card'
import { AthleteTimezoneProvider } from '@/lib/use-athlete-timezone'
import { unavailableGarminSyncState, type GarminSyncState } from '@/lib/garmin-sync-state'
const { routerRefresh } = vi.hoisted(() => ({ routerRefresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: routerRefresh }) }))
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
const onPause = vi.fn<NonNullable<LifecycleActions['onPause']>>()
const onCleanup = vi.fn<LifecycleActions['onCleanup']>()
const onDeleteAssessment = vi.fn<LifecycleActions['onDeleteAssessment']>()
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
  nextSession: {
    id: 'next-workout',
    name: 'Easy run',
    date: '2027-01-02',
    timezone: 'UTC',
    definition: { ...calendarDefinition, name: 'Easy run' },
  },
  progress: { completed: 2, total: 8 },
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
  onPause.mockReset().mockResolvedValue({ success: true })
  onCleanup.mockReset().mockResolvedValue({ success: true })
  onDeleteAssessment.mockReset().mockResolvedValue({ success: true, draftId: draft.id })
  refresh.mockReset()
  routerRefresh.mockReset()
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
  publicationActions?: PublicationActions,
  publicationDisconnected = false,
  trainingSync?: GarminSyncState,
) {
  await act(async () =>
    root.render(
      <PlansScreen
        data={{ assessments: [], ...data }}
        ownerId="owner"
        actions={{ onDelete, onEnd, onPause, onCleanup, onDeleteAssessment }}
        onChanged={refresh}
        publicationActions={publicationActions}
        publicationDisconnected={publicationDisconnected}
        trainingSync={trainingSync}
      />,
    ),
  )
}

it('does not show the plan rename control on the plans list', async () => {
  await render({ plans: [{ ...plan, name: 'My plan' }], drafts: [] })
  expect(host.querySelector('a[href="/training/plan/plan"]')?.textContent).toContain('My plan')
  expect(host.querySelector('[aria-label="Rename plan My plan"]')).toBeNull()
})

it('reviews the active plan publication and sends only after confirmation', async () => {
  const change = {
    ...publicationPreviewFixture.changes[0],
    operation: 'CREATE' as const,
    status: null,
  }
  const preview = {
    ...publicationPreviewFixture,
    planId: plan.id,
    revisionId: plan.revisionId!,
    workouts: [{ ...publicationPreviewFixture.workouts[0], status: null, unavailableReason: null }],
    changes: [change],
  }
  const onPreview = vi
    .fn()
    .mockResolvedValueOnce({ success: true, value: preview })
    .mockResolvedValue({
      success: true,
      value: {
        ...preview,
        workouts: [
          {
            ...preview.workouts[0],
            status: 'SUCCESS',
            operation: 'CREATE',
            fromEarlierRevision: false,
            cancelled: false,
          },
        ],
        changes: [],
      },
    })
  const onSend = vi.fn().mockResolvedValue({
    success: true,
    value: {
      id: 'receipt',
      localWorkoutId: change.workoutId,
      approvedRevisionId: plan.revisionId,
      publishRevision: 1,
      operation: 'CREATE',
      status: 'SUCCESS',
      remoteEventId: 1,
      attemptCount: 1,
      errorCode: null,
      publishedAt: null,
      garminConnect: 'UNVERIFIED',
      watch: 'UNVERIFIED',
    },
  })
  await render({ plans: [plan], drafts: [] }, { onPreview, onSend })
  const badge = host.querySelector('[role="status"].badge')!
  expect(badge.textContent).toContain('Not published')
  expect(badge.closest('footer')).toBeNull()
  await button('Publish workouts')
  expect(onPreview).toHaveBeenCalledWith({ planId: plan.id, expectedRevisionId: plan.revisionId })
  expect(onSend).not.toHaveBeenCalled()
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Publish to Intervals.icu')
  await button('Publish 1 change', dialog)
  expect(onSend).toHaveBeenCalledWith(
    expect.objectContaining({
      planId: plan.id,
      expectedRevisionId: plan.revisionId,
      workoutId: change.workoutId,
      confirm: true,
    }),
  )
  expect(refresh).toHaveBeenCalled()
  expect(badge.textContent).toContain('Published to Intervals.icu')
  expect(host.textContent).not.toContain('Review changes')
})

it('offers connection settings instead of publication when Intervals.icu is disconnected', async () => {
  const actions = { onPreview: vi.fn(), onSend: vi.fn() }
  await render({ plans: [plan], drafts: [] }, actions, true)
  expect(host.querySelector('a[href="/settings#connections-heading"]')?.textContent).toContain(
    'Connect Intervals.icu',
  )
  expect(actions.onSend).not.toHaveBeenCalled()
})

it('does not offer publication for an archived plan', async () => {
  const actions = { onPreview: vi.fn(), onSend: vi.fn() }
  await render({ plans: [{ ...plan, archived: true }], drafts: [] }, actions)
  expect(host.textContent).not.toContain('Publish workouts')
})

it('hides the review action if an already sent plan has no pending changes', async () => {
  const actions = { onPreview: vi.fn(), onSend: vi.fn() }
  await render(
    {
      plans: [
        {
          ...plan,
          publication: 'partial',
          publicationStatus: 'Published to Intervals.icu',
          hasPublicationChanges: false,
        },
      ],
      drafts: [],
    },
    actions,
  )
  expect(host.querySelector('[role="status"].badge')?.textContent).toContain(
    'Published to Intervals.icu',
  )
  expect(host.textContent).not.toContain('Review changes')
  expect(host.textContent).not.toContain('Publish workouts')
  expect(actions.onPreview).not.toHaveBeenCalled()
  expect(actions.onSend).not.toHaveBeenCalled()
})
async function button(name: string, scope: ParentNode = host) {
  const target = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) =>
      b.textContent?.trim() === name ||
      b.getAttribute('aria-label') === name + ' for Synthetic goal',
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
  assessmentId: 'assessment',
  goalId: 'goal',
  goalName: 'Synthetic goal',
  scheduledDate: '2027-01-02',
  datePassed: false,
  durationSeconds: 1200,
  publication: 'not_published',
  stage: 'scheduled',
  draftId: draft.id,
}

it('confirms and deletes an unfinished plan and its linked browser draft', async () => {
  const raw = browserCopy()
  localStorage.setItem(wizardDraftStorageKey('owner', draft.id, draft.version), raw)
  await render({ plans: [], drafts: [draft], assessments: [assessment] })
  await button('Delete plan')
  const dialog = host.querySelector('dialog')!
  expect(dialog.textContent).toContain('removed from Intervals.icu')
  expect(dialog.textContent).toContain('Your goal and recorded activities will remain')
  expect(onDeleteAssessment).not.toHaveBeenCalled()
  await button('Delete plan', dialog)
  expect(onDeleteAssessment).toHaveBeenCalledWith({
    assessmentId: 'assessment',
    draftId: draft.id,
    confirm: true,
  })
  expect(host.textContent).not.toContain('Assessment scheduled')
  expect(localStorage.getItem(wizardDraftStorageKey('owner', draft.id, draft.version))).toBeNull()
  expect(localStorage.getItem(deletedDraftKey('owner', draft.id))).toBe('deleted')
  expect(refresh).toHaveBeenCalledOnce()
})

it('keeps the plan available for retry when deleting the remote workout fails', async () => {
  onDeleteAssessment.mockResolvedValueOnce({ success: false, error: 'Retry deleting the plan.' })
  await render({ plans: [], drafts: [draft], assessments: [assessment] })
  await button('Delete plan')
  await button('Delete plan', host.querySelector('dialog')!)
  expect(host.textContent).toContain('Assessment scheduled')
  expect(notify).toHaveBeenCalledWith('error', 'Retry deleting the plan.')
  expect(refresh).toHaveBeenCalledOnce()
})

it('offers a retry for a plan whose deletion is pending', async () => {
  await render({ plans: [], drafts: [draft], assessments: [{ ...assessment, stage: 'deleting' }] })
  expect(host.textContent).toContain('Deletion needs attention')
  expect(host.textContent).not.toContain('Continue assessment')
  await button('Retry deletion')
  expect(host.querySelector('dialog')?.textContent).toContain('Delete plan')
})

it('shows one in-progress assessment and keeps its linked draft and browser data recoverable', async () => {
  const raw = browserCopy()
  localStorage.setItem(wizardStorageKey('owner'), raw)
  localStorage.setItem(wizardGoalStorageKey('owner', 'goal'), raw)
  localStorage.setItem(wizardDraftStorageKey('owner', draft.id, draft.version), raw)
  await render({ plans: [], drafts: [draft], assessments: [assessment] })
  expect(host.textContent).toContain('Current plan')
  expect(host.textContent).toContain('Workout: 20 min')
  expect(host.textContent).toContain('Not published')
  expect(host.querySelector('section[aria-label="Next step"]')).not.toBeNull()
  expect(host.querySelector('[aria-label="1 plans"]')).toBeNull()
  expect(host.querySelector('a[href="/training/plan/new"]')).toBeNull()
  expect(host.textContent).toContain('Assessment scheduled')
  expect(host.textContent).not.toContain('No active plans')
  expect(
    host.querySelector('a[href="/training/assessment/assessment?draftId=' + draft.id + '"]'),
  ).not.toBeNull()
  await button('Drafts')
  expect(host.textContent).toContain('No drafts')
  expect(host.textContent).not.toContain('Continue draft')
  expect(localStorage.getItem(wizardDraftStorageKey('owner', draft.id, draft.version))).toBe(raw)
  expect(onDelete).not.toHaveBeenCalled()
})

it('shows the next workout and progress for a single current plan', async () => {
  await render({ plans: [plan], drafts: [], assessments: [] })
  expect(host.textContent).toContain('Current plan')
  expect(host.querySelector('[aria-label="1 plans"]')).toBeNull()
  const next = host.querySelector('section[aria-label="Next workout"]')!
  expect(next.textContent).toContain('Easy run')
  expect(next.querySelector('time')?.dateTime).toBe('2027-01-02')
  expect(next.textContent).toContain('36:00–38:00')
  expect(host.textContent).toContain('2 of 8 workouts completed')
  const progress = host.querySelector<HTMLProgressElement>(
    'progress[aria-label="Workouts completed in this schedule"]',
  )!
  expect(progress.value).toBe(2)
  expect(progress.max).toBe(8)
  expect(host.textContent).not.toContain('Finish plan')
  await button('Plan actions')
  const menu = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Plan actions for Synthetic goal"]',
  )!
  expect(menu.getAttribute('aria-expanded')).toBe('true')
  expect(host.textContent).toContain('Finish plan')
  expect(host.querySelector('a[href="/training/plan/refresh?planId=plan"]')?.textContent).toBe(
    'Update plan',
  )
  await act(async () =>
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
  expect(menu.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(menu)
  expect(host.querySelector('h3 a[href="/training/plan/plan"]')?.textContent).toBe('Synthetic goal')
  expect(host.querySelectorAll('a[href="/training/plan/plan"]')).toHaveLength(1)
  const trigger = next.querySelector<HTMLButtonElement>(
    'button[aria-label="View Easy run details"]',
  )!
  expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
  await act(async () => trigger.click())
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Easy run')
  expect(dialog.textContent).toContain('Workout steps')
  expect(dialog.textContent).toContain('Warm up')
  expect(dialog.textContent).toContain('Jan 2, 2027')
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')!.click(),
  )
  expect(host.querySelector('dialog[open]')).toBeNull()
})

it('refreshes the current plan after running the shared Garmin activity sync', async () => {
  const trainingSync: GarminSyncState = { ...unavailableGarminSyncState, status: 'IDLE' }
  const data = { plans: [plan], drafts: [] }
  const synced: GarminSyncState = { ...trainingSync, status: 'SUCCESS', processed: 1 }
  const fetchSync = vi.fn().mockResolvedValue({ ok: true, json: async () => synced })
  vi.stubGlobal('fetch', fetchSync)
  await render(data, undefined, false, trainingSync)
  expect(fetchSync).not.toHaveBeenCalled()
  await button('Sync workouts')
  expect(fetchSync).toHaveBeenCalledExactlyOnceWith(
    '/api/integrations/garmin/sync',
    expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
  )
  expect(routerRefresh).toHaveBeenCalledOnce()
  expect(notify).toHaveBeenCalledWith(
    'success',
    'Garmin activities are up to date.',
    'garmin-activity-sync',
  )
  await render(
    { ...data, plans: [{ ...plan, progress: { completed: 3, total: 8 }, nextSession: null }] },
    undefined,
    false,
    synced,
  )
  expect(host.textContent).toContain('3 of 8 workouts completed')
  expect(host.querySelector('button[aria-label="View Easy run details"]')).toBeNull()
})

it('handles an empty upcoming schedule without inventing progress', async () => {
  await render({ plans: [{ ...plan, nextSession: null, progress: null }], drafts: [] })
  const next = host.querySelector('section[aria-label="Next workout"]')!
  expect(next.textContent).toContain('No upcoming workout is available')
  expect(next.querySelector('progress')).toBeNull()
})

it('keeps multiple older in-progress entries visible and counted', async () => {
  await render({
    plans: [],
    drafts: [],
    assessments: [assessment, { ...assessment, assessmentId: 'older' }],
  })
  expect(host.querySelectorAll('article')).toHaveLength(2)
  expect(host.querySelector('[aria-label="2 plans"]')).not.toBeNull()
})

it('labels an overdue assessment as missed without prompting a move', async () => {
  await render({ plans: [], drafts: [], assessments: [{ ...assessment, datePassed: true }] })
  expect(host.textContent).toContain('Assessment missed')
  expect(host.textContent).not.toContain('Assessment scheduled')
  expect(host.textContent).not.toMatch(/reschedule|change the date/i)
  expect(host.querySelector('a[href^="/training/assessment/assessment"]')).not.toBeNull()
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

it('does not offer a separate fitness draft while its assessment is pending', async () => {
  const current = JSON.stringify({ ...emptyWizard, purpose: 'RUNNING_FITNESS', text: 'current' })
  const older = JSON.stringify({ ...emptyWizard, purpose: 'RUNNING_FITNESS', text: 'older' })
  localStorage.setItem(wizardStorageKey('owner'), current)
  localStorage.setItem(wizardGoalStorageKey('owner', ''), older)
  await render({
    plans: [],
    drafts: [],
    assessments: [{ ...assessment, goalId: null, draftId: null }],
  })
  await button('Drafts')
  expect(host.textContent).toContain('Download draft')
  expect(host.textContent).not.toContain('Continue draft')
  expect(localStorage.getItem(wizardStorageKey('owner'))).toBe(current)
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
      : `/training/assessment/assessment?draftId=${draft.id}`,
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

it('offers confirmed cancellation with automatic remote removal', async () => {
  await render()
  expect(host.querySelector('[aria-label*="Complete plan"]')).toBeNull()
  expect(host.querySelector('a[aria-label="Plan history for Synthetic goal"]')).toBeNull()
  await button('Plan actions')
  await button('Finish plan')
  expect(onEnd).not.toHaveBeenCalled()
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Finish "Synthetic goal"?')
  expect(dialog.textContent).toContain(
    'Published future workouts will be removed from Intervals.icu',
  )
  expect(dialog.querySelector('input[type=checkbox]')).toBeNull()
  await button('Finish plan', dialog)
  expect(onEnd).toHaveBeenCalledWith({
    planId: 'plan',
    expectedRevisionId: 'revision',
    confirm: true,
    removeRemoteWorkouts: true,
    status: 'CANCELED',
  })
  expect(refresh).toHaveBeenCalledOnce()
})
it('keeps a paused plan current with separate resume and workout removal actions', async () => {
  await render()
  await button('Plan actions')
  await button('Pause plan')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('from today onward')
  expect(onPause).not.toHaveBeenCalled()
  await button('Pause plan', dialog)
  expect(onPause).toHaveBeenCalledExactlyOnceWith({
    planId: 'plan',
    expectedRevisionId: 'revision',
    confirm: true,
  })
  await render({ plans: [{ ...plan, status: 'PAUSED', cleanup: 'pending' }], drafts: [] })
  expect(host.querySelector('article .badge')?.textContent).toContain('Paused')
  expect(host.querySelector('a[href="/training/plan/refresh?planId=plan"]')?.textContent).toContain(
    'Resume plan',
  )
  expect(host.textContent).not.toContain('Create plan')
  expect(host.textContent).not.toContain('Next workout')
  await button('Retry workout removal')
  expect(onCleanup).toHaveBeenCalledExactlyOnceWith({
    planId: 'plan',
    expectedRevisionId: 'revision',
    confirm: true,
  })
})

it('retains cancellation failure for retry', async () => {
  onEnd.mockResolvedValue({ success: false, error: 'Reload Plans before trying again.' })
  await render()
  expect(host.textContent).not.toContain('Mark as completed')
  expect(host.querySelector('article .badge')?.textContent).toContain('Not published')
  await button('Plan actions')
  await button('Finish plan')
  await button('Finish plan', host.querySelector('dialog')!)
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
        cleanup: 'finished',
      },
    ],
    drafts: [],
  })
  expect(host.textContent).not.toContain('Completed goal')
  await button('Past')
  expect(host.textContent).not.toContain('Outcome')
  expect(host.querySelector('#past-plan-status')?.getAttribute('aria-labelledby')).toContain(
    'past-plan-status-label',
  )
  expect(host.textContent).toContain('Completed goal')
  expect(host.textContent).toContain('Canceled goal')
  expect(host.textContent).not.toContain('Update plan')
  expect(host.textContent).not.toContain('Finish plan')
  expect(
    Array.from(host.querySelectorAll('button')).some((button) => button.textContent === 'Publish'),
  ).toBe(false)
  expect(host.querySelector('a[aria-label^="Plan history"]')).toBeNull()
  expect(host.textContent).toContain('Goal achieved from recorded activities')
  await act(async () => host.querySelector<HTMLButtonElement>('#past-plan-status')!.click())
  await button('Canceled', host.querySelector('[role=listbox]')!)
  expect(host.textContent).not.toContain('Completed goal')
  expect(host.textContent).toContain('Canceled goal')
})
it('keeps an incomplete cancellation visible and retries without another confirmation', async () => {
  await render({
    plans: [{ ...plan, id: 'canceled', status: 'CANCELED', cleanup: 'pending' }],
    drafts: [],
  })
  expect(host.querySelector('a[href="/training/plan/new"]')).toBeNull()
  await button('Retry workout removal')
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
    expect(host.querySelector('[aria-label^="Finish plan"]')).toBeNull()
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
  expect(host.querySelector(`time[datetime="${ended.endedAt}"]`)?.textContent).toBe(
    'Jan 1, 2027, 00:30',
  )
  expect(host.textContent).toContain('Jan 28, 2027')
  expect(ended.endedAt).toBe('2026-12-31T23:30:00Z')
})
