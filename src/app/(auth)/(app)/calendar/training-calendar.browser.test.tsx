// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RescheduleResult } from '@/lib/training-calendar'
import { CalendarLoading } from './calendar-loading'
import { calendarFixture } from './calendar.fixtures'
import { TrainingCalendar, type TrainingCalendarProps } from './training-calendar'

const { notify } = vi.hoisted(() => ({ notify: vi.fn() }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))

let host: HTMLDivElement, root: Root
const save = vi.fn<NonNullable<TrainingCalendarProps['onReschedule']>>()
const skipWorkout = vi.fn<NonNullable<TrainingCalendarProps['onSkip']>>()
const reload = vi.fn()
const navigate = vi.fn()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  save.mockReset().mockResolvedValue({ success: true })
  skipWorkout.mockReset().mockResolvedValue({ success: true, providerCancellationRequired: false })
  reload.mockReset()
  navigate.mockReset()
  notify.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
async function render(props: Partial<TrainingCalendarProps> = {}) {
  await act(async () =>
    root.render(
      <TrainingCalendar
        data={calendarFixture()}
        onReschedule={save}
        onSkip={skipWorkout}
        onReload={reload}
        onNavigate={navigate}
        {...props}
      />,
    ),
  )
}
async function click(selector: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click())
}

async function openMove(name: string) {
  await click(`button[aria-label="View ${name} details"]`)
  expect(host.querySelectorAll('dialog[open]')).toHaveLength(1)
  await click(`dialog[open] button[aria-label="Move ${name}"]`)
  expect(host.querySelectorAll('dialog[open]')).toHaveLength(1)
  expect(host.querySelector('dialog[open]')?.textContent).toContain('New date')
}

it.each([320, 375, 1440])(
  'preserves labeled sessions, status and navigation at width %i',
  async (width) => {
    vi.stubGlobal('innerWidth', width)
    await render()
    expect(host.querySelectorAll('section')).toHaveLength(7)
    const day = host.querySelector('section[aria-label="Sat, Nov 14"]')!
    expect(day.querySelectorAll('article')).toHaveLength(2)
    for (const status of ['Planned', 'Completed', 'Missed', 'Canceled', 'Unlinked activity'])
      expect(host.textContent).toContain(status)
    await click('button[aria-label="Next week"]')
    expect(navigate).toHaveBeenCalledWith({ date: '2026-11-19', view: 'week' })
    expect(
      host.querySelector('[role="radiogroup"][aria-label="Calendar view"] [aria-checked="true"]')
        ?.textContent,
    ).toBe('Week')
    expect(host.querySelector('a[href="/training/saved"]')?.textContent).toContain('Morning run')
    expect(host.querySelector('button[aria-label="Move Completed session"]')).toBeNull()
    expect(host.querySelector('button[aria-label="Skip Completed session"]')).toBeNull()
    expect(
      host.querySelector('article[aria-label="Completed session: Completed"]')?.textContent,
    ).not.toContain('Locked')
    expect(host.querySelectorAll('article .badge')).toHaveLength(0)
    expect(host.querySelector('[aria-label="Rest / recovery day"]')).not.toBeNull()
    expect(host.querySelectorAll('button[aria-label^="Move "]')).toHaveLength(0)
    expect(host.textContent).not.toContain('Moved from')
  },
)
it('supports monthly navigation, empty plan and sparse history without invented sessions', async () => {
  await render({ data: calendarFixture('month') })
  expect(host.querySelectorAll('section')).toHaveLength(42)
  await click('button[aria-label="Next month"]')
  expect(navigate).toHaveBeenCalledWith({ date: '2026-12-01', view: 'month' })
  const data = calendarFixture()
  await render({
    data: {
      ...data,
      hasPlan: false,
      days: data.days.map((d) => ({ ...d, rest: false, workouts: [] })),
    },
  })
  expect(host.textContent).toContain('No active plan')
  expect(host.textContent).toContain('Saved trail run')
  expect(host.querySelector('[aria-label="Rest / recovery day"]')).toBeNull()
  expect(host.querySelectorAll('article')).toHaveLength(1)
})

it.each(['week', 'month'] as const)(
  'shows pause periods and recorded training in the %s view',
  async (view) => {
    await render({
      data: {
        ...calendarFixture(view),
        pausedPlanId: 'paused',
        pauses: [
          { startDate: '2026-11-09', endDate: '2026-11-09' },
          { startDate: '2026-11-11', endDate: null },
        ],
      },
    })
    expect(
      host.querySelector('a[href="/training/plan/refresh?planId=paused"]')?.textContent,
    ).toContain('Resume plan')
    const days = [...host.querySelectorAll('section')].filter((section) =>
      section.textContent?.includes('Plan paused'),
    )
    expect(days.map((section) => section.querySelector('time')?.dateTime)).toEqual([
      '2026-11-09',
      '2026-11-11',
      '2026-11-12',
    ])
    expect(days[0].querySelector('[aria-label="Rest / recovery day"]')).toBeNull()
    expect(days[1].querySelector('article[data-status="completed"]')).not.toBeNull()
    expect(days[2].querySelector('a[href="/training/unlinked"]')).not.toBeNull()
  },
)

it('recognizes an assessment without claiming there are no scheduled sessions', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((item) => item.name === 'Easy run')!
  workout.source = 'GOAL_ASSESSMENT'
  workout.assessmentPlanningActive = true
  workout.purpose = 'INITIAL_ASSESSMENT'
  workout.goalId = 'goal'
  workout.planId = null
  workout.revisionId = null
  workout.editable = false
  await render({ data: { ...data, hasPlan: false } })
  expect(host.textContent).toContain('Assessment in progress')
  expect(host.textContent).not.toContain('Approve a training plan to see scheduled sessions')
  expect(host.querySelector('a[href="/plans"]')?.textContent).toContain('View plans')
  await click('button[aria-label="View Easy run details"]')
  expect(host.querySelector(`a[href="/training/assessment/${workout.id}"]`)?.textContent).toContain(
    'Review assessment',
  )
})

it('keeps the assessment state when its date is outside the visible calendar range', async () => {
  const data = calendarFixture()
  await render({
    data: {
      ...data,
      hasPlan: false,
      assessmentStatus: 'in_progress',
      days: data.days.map((day) => ({ ...day, workouts: [] })),
    },
  })
  expect(host.textContent).toContain('Assessment in progress')
  expect(host.querySelector('a[href="/plans"]')?.textContent).toContain('View plans')
  expect(host.textContent).not.toContain('No active plan')
})

it('shows an overdue assessment as missed without suggesting a move in the calendar', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((item) => item.name === 'Easy run')!
  Object.assign(workout, {
    source: 'GOAL_ASSESSMENT',
    assessmentPlanningActive: true,
    purpose: 'INITIAL_ASSESSMENT',
    goalId: 'goal',
    planId: null,
    revisionId: null,
    editable: false,
    status: 'missed',
    movedFrom: null,
  })
  await render({ data: { ...data, hasPlan: false } })
  expect(host.querySelector('article[aria-label="Easy run: Missed"]')).not.toBeNull()
  await click('button[aria-label="View Easy run details"]')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Review assessment')
  expect(dialog.textContent).not.toMatch(/reschedule|move/i)
  expect(save).not.toHaveBeenCalled()
})

it('keeps an archived assessment read-only without linking to an unavailable goal', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((item) => item.name === 'Easy run')!
  Object.assign(workout, {
    source: 'GOAL_ASSESSMENT',
    purpose: 'INITIAL_ASSESSMENT',
    goalId: 'goal',
    goalArchived: true,
    planId: null,
    revisionId: null,
    editable: false,
    status: 'completed',
    providerRecoveryRequired: true,
  })
  await render({ data: { ...data, hasPlan: false } })
  expect(host.textContent).not.toContain('Assessment recorded')
  await click('button[aria-label="View Easy run details"]')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.querySelector(`a[href="/training/assessment/${workout.id}"]`)).toBeNull()
  expect(dialog.textContent).not.toContain('Review cancellation')
})

it('does not prompt plan creation for a completed assessment from a past plan', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((item) => item.name === 'Easy run')!
  Object.assign(workout, {
    source: 'GOAL_ASSESSMENT',
    purpose: 'INITIAL_ASSESSMENT',
    assessmentPlanningActive: false,
    goalId: 'goal',
    planId: null,
    revisionId: null,
    editable: false,
    status: 'completed',
  })
  await render({ data: { ...data, hasPlan: false } })
  expect(host.textContent).toContain('No active plan')
  expect(host.textContent).not.toContain('Your assessment is ready')
  expect(host.textContent).not.toContain('Assessment in progress')
  expect(host.querySelector('article[aria-label="Easy run: Completed"]')).not.toBeNull()
})

it('opens the actual recorded activity for a historical assessment', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((item) => item.name === 'Easy run')!
  Object.assign(workout, {
    source: 'GOAL_ASSESSMENT',
    purpose: 'INITIAL_ASSESSMENT',
    assessmentPlanningActive: false,
    goalId: 'goal',
    goalArchived: true,
    planId: null,
    revisionId: null,
    editable: false,
    status: 'completed',
    activity: { id: 'old-run', title: 'Recorded run' },
  })
  await render({ data: { ...data, hasPlan: false } })
  await click('button[aria-label="View Easy run details"]')
  expect(host.querySelector('dialog[open] a[href="/training/old-run"]')?.textContent).toContain(
    'View recorded activity',
  )
  expect(host.querySelector(`a[href="/training/assessment/${workout.id}"]`)).toBeNull()
})

it('requires explicit confirmation to skip, keeps the workout in history and never calls move', async () => {
  await render()
  expect(host.querySelector('button[aria-label="Skip Easy run"]')).toBeNull()
  await click('button[aria-label="View Easy run details"]')
  await click('dialog[open] button[aria-label="Skip Easy run"]')
  expect(host.querySelectorAll('dialog[open]')).toHaveLength(1)
  expect(host.querySelector('dialog[open]')?.textContent).toContain(
    'stays in your plan history as Skipped',
  )
  expect(skipWorkout).not.toHaveBeenCalled()
  await click('dialog[open] footer button:last-child')
  expect(skipWorkout).toHaveBeenCalledWith({
    planId: '00000000-0000-4000-8000-000000000002',
    expectedRevisionId: '00000000-0000-4000-8000-000000000003',
    workoutId: '00000000-0000-4000-8000-000000000001',
  })
  expect(save).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledWith('success', 'Workout skipped.', 'calendar-skip')
  expect(host.querySelector('dialog[open]')).toBeNull()
})
it('explains separate provider cancellation and exposes recovery after a published workout is skipped', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((w) => w.name === 'Easy run')!
  workout.providerCancellationRequired = true
  skipWorkout.mockResolvedValue({ success: true, providerCancellationRequired: true })
  await render({ data })
  await click('button[aria-label="View Easy run details"]')
  await click('dialog[open] button[aria-label="Skip Easy run"]')
  expect(host.querySelector('dialog[open]')?.textContent).toContain(
    'separate cancellation in Intervals.icu',
  )
  await click('dialog[open] footer button:last-child')
  expect(notify).toHaveBeenCalledWith(
    'warning',
    expect.stringContaining('Review cancellation'),
    'calendar-skip',
  )
  workout.status = 'skipped'
  workout.editable = false
  await render({ data })
  await click('button[aria-label="View Easy run details"]')
  expect(host.querySelector('dialog[open]')?.textContent).toContain(
    'has not been marked as cancelled',
  )
  expect(host.querySelector('dialog[open] a')?.getAttribute('href')).toContain(workout.planId)
  expect(host.querySelector('button[aria-label="Skip Easy run"]')).toBeNull()
})
it('blocks skip during provider recovery and preserves conflict reload controls', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((w) => w.name === 'Easy run')!
  workout.providerRecoveryRequired = true
  await render({ data })
  await click('button[aria-label="View Easy run details"]')
  expect(host.querySelector('button[aria-label="Skip Easy run"]')).toBeNull()
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Resolve the pending')
  await click('dialog[open] button[aria-label="Close dialog"]')
  workout.providerRecoveryRequired = false
  skipWorkout.mockResolvedValue({ success: false, code: 'conflict', error: 'Reload the calendar.' })
  await render({ data })
  await click('button[aria-label="View Easy run details"]')
  await click('dialog[open] button[aria-label="Skip Easy run"]')
  await click('dialog[open] footer button:last-child')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Reload')
  await click('[role="alert"] button')
  expect(reload).toHaveBeenCalledOnce()
})
it('keeps move controls and moved-from information exclusively in the session details dialog', async () => {
  await render()
  expect(host.querySelector('button[aria-label="Move Easy run"]')).toBeNull()
  expect(host.textContent).not.toContain('Moved from')
  await click('button[aria-label="View Easy run details"]')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).toContain('Moved from Nov 13, 2026')
  expect(
    dialog.querySelector('[aria-label="Workout date"]')?.querySelectorAll('time'),
  ).toHaveLength(2)
  expect(dialog.querySelectorAll('.badge')).toHaveLength(1)
  expect(
    [...dialog.querySelectorAll('footer button')].some((button) => button.textContent === 'Close'),
  ).toBe(false)
  expect(dialog.textContent).not.toContain('America/New_York')
  expect(dialog.textContent).not.toMatch(/unknown/i)
  expect(dialog.querySelector('time[datetime="2026-11-13"]')).not.toBeNull()
  expect(dialog.querySelector('button[aria-label="Move Easy run"]')).not.toBeNull()
  expect(host.querySelector('article')?.textContent).not.toContain('Moved from')
  await click('dialog[open] button[aria-label="Close dialog"]')
  expect(host.querySelector('button[aria-label="Move Easy run"]')).toBeNull()
  await click('button[aria-label="View Completed session details"]')
  expect(host.querySelector('dialog[open] button[aria-label^="Move "]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})
it('keeps a locked future workout read-only without a separate Locked label', async () => {
  const data = calendarFixture()
  const workout = data.days.flatMap((day) => day.workouts).find((w) => w.name === 'Easy run')!
  workout.locked = true
  workout.editable = false
  await render({ data })
  expect(host.querySelector('article[aria-label="Easy run: Planned"]')?.textContent).not.toContain(
    'Locked',
  )
  await click('button[aria-label="View Easy run details"]')
  const dialog = host.querySelector('dialog[open]')!
  expect(dialog.textContent).not.toContain('Locked')
  expect(dialog.querySelector('button[aria-label^="Move "]')).toBeNull()
  expect(dialog.querySelector('button[aria-label^="Skip "]')).toBeNull()
  expect(dialog.querySelector('footer')).toBeNull()
  expect(dialog.querySelector('button[aria-label="Close dialog"]')).not.toBeNull()
  expect(save).not.toHaveBeenCalled()
  expect(skipWorkout).not.toHaveBeenCalled()
})
it('uses browser-local date formatting in details and the move form while saving the original date-only value', async () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-GB')
  await render()
  await click('button[aria-label="View Easy run details"]')
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Moved from 13 Nov 2026')
  expect(host.querySelector('dialog[open]')?.textContent).not.toContain('2026-11-13')
  await click('dialog[open] button[aria-label="Move Easy run"]')
  expect(host.querySelectorAll('dialog[open]')).toHaveLength(1)
  expect(host.querySelector('#session-date')?.textContent).toContain('14 Nov 2026')
  await click('#session-date')
  await click('button[aria-label="16 November 2026"]')
  expect(host.querySelector('#session-date')?.textContent).toContain('16 Nov 2026')
  await click('dialog[open] footer button:last-child')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ scheduledDate: '2026-11-16' }))
})
it.each(['week', 'month'] as const)(
  'replaces stale %s sessions with matching skeleton days while refreshing',
  async (view) => {
    const data = calendarFixture(view)
    await render({ data, refreshing: true })
    expect(host.querySelector(`[data-calendar-skeleton="${view}"]`)).not.toBeNull()
    expect(host.querySelectorAll('[data-skeleton-day]')).toHaveLength(data.days.length)
    expect(host.querySelector('button[aria-label^="Move "]')).toBeNull()
    expect(host.querySelector('article')).toBeNull()
    expect(host.textContent).not.toContain('Easy run')
    expect(host.textContent).not.toContain('Updating calendar')
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      'Loading your training calendar',
    )
    expect(
      [...host.querySelectorAll<HTMLButtonElement>('nav button, [role="radio"]')].every(
        (button) => button.disabled,
      ),
    ).toBe(true)
    expect(save).not.toHaveBeenCalled()
    await render({ data, refreshing: false })
    expect(host.querySelector('[data-calendar-skeleton]')).toBeNull()
    expect(host.querySelector('button[aria-label="View Easy run details"]')).not.toBeNull()
  },
)
it('submits only the chosen session and its expected revision after explicit date approval', async () => {
  await render()
  await openMove('Evening recovery')
  expect(save).not.toHaveBeenCalled()
  await click('#session-date')
  await click('button[aria-label="November 16, 2026"]')
  await click('dialog[open] footer button:last-child')
  expect(save).toHaveBeenCalledWith({
    planId: '00000000-0000-4000-8000-000000000002',
    expectedRevisionId: '00000000-0000-4000-8000-000000000003',
    workoutId: '00000000-0000-4000-8000-000000000004',
    scheduledDate: '2026-11-16',
    timezone: 'America/New_York',
    browserTimezone: 'America/New_York',
  })
  expect(host.querySelector('dialog')?.open).toBe(false)
  expect(notify).toHaveBeenCalledWith('success', 'Session moved.', 'calendar-move')
  expect(host.textContent).not.toContain('Session moved')
  expect(host.querySelector('#session-timezone')).toBeNull()
})
it('keeps conflict feedback visible and offers a calendar reload', async () => {
  save.mockResolvedValue({
    success: false,
    code: 'conflict',
    error: 'The plan changed. Reload the calendar.',
  })
  await render()
  await openMove('Easy run')
  await click('dialog[open] footer button:last-child')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('The plan changed')
  expect(
    host.querySelector<HTMLButtonElement>('dialog[open] footer button:last-child')?.disabled,
  ).toBe(true)
  await click('#session-date')
  await click('button[aria-label="November 16, 2026"]')
  expect(
    host.querySelector<HTMLButtonElement>('dialog[open] footer button:last-child')?.disabled,
  ).toBe(true)
  await click('[role="alert"] button')
  expect(reload).toHaveBeenCalledOnce()
})

it('offers only a new date, allows Today and retains the session timezone', async () => {
  await render()
  await openMove('Evening recovery')
  expect(host.querySelector('#session-timezone')).toBeNull()
  expect(host.textContent).toContain('New date')
  expect(host.textContent).toContain('Save changes')
  await click('#session-date')
  await click('button[aria-label="November 12, 2026"]')
  await click('dialog[open] footer button:last-child')
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ scheduledDate: '2026-11-12', timezone: 'America/New_York' }),
  )
  expect(notify).toHaveBeenCalledWith('success', 'Session moved.', 'calendar-move')
})
it('disables repeated submissions and dismissal while saving', async () => {
  let resolve!: (value: RescheduleResult) => void
  save.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  await render()
  await openMove('Easy run')
  await click('dialog[open] footer button:last-child')
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('dialog[open] footer button')].every(
      (b) => b.disabled,
    ),
  ).toBe(true)
  await act(async () =>
    host.querySelector('dialog[open]')!.dispatchEvent(new Event('cancel', { cancelable: true })),
  )
  expect(host.querySelector<HTMLDialogElement>('dialog[open]')?.open).toBe(true)
  expect(save).toHaveBeenCalledOnce()
  await act(async () => resolve({ success: true }))
})
it('shows a safe retryable error on network failure and a labeled loading state', async () => {
  save.mockRejectedValue(new Error('private network error'))
  await render()
  await openMove('Easy run')
  await click('dialog[open] footer button:last-child')
  expect(notify).toHaveBeenCalledWith(
    'error',
    expect.stringContaining('Please try again'),
    'calendar-move',
  )
  expect(host.textContent).not.toContain('private network error')
  await act(async () => root.render(<CalendarLoading />))
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    'Loading your training calendar',
  )
})

it('labels an activity linked to a session on another day without calling it unlinked', async () => {
  const data = calendarFixture()
  const day = data.days.find((d) => d.date === '2026-11-15')!
  day.rest = false
  day.activities.push({
    id: 'late-run',
    title: 'Delayed completed run',
    date: day.date,
    timezone: 'America/New_York',
    linkedWorkoutId: data.days.flatMap((d) => d.workouts)[0].id,
  })
  await render({ data })
  const actual = host.querySelector('section[aria-label="Sun, Nov 15"]')!
  expect(actual.textContent).toContain('Linked activity')
  expect(actual.textContent).not.toContain('Unlinked activity')
  expect(actual.querySelector('[aria-label="Rest / recovery day"]')).toBeNull()
  expect(actual.querySelector('a')?.getAttribute('href')).toBe('/training/late-run')
})
