// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultExportConsent, type ExportSetup } from '@/lib/plan-export'
import { PlanExportScreen } from './plan-export'
import requestFixture from '@/../docs/fixtures/plan-exchange-v1/no-garmin-account.request.json'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
const notifications = () => notify.mock.calls.map((call) => call[1]).join('\n')

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
const setup: ExportSetup = {
  goalName: 'Synthetic trail goal',
  goalDate: '2027-01-01',
  draftId: '00000000-0000-4000-8000-000000000001',
  version: 0,
  measurementSystem: 'METRIC',
  today: '2026-11-16',
  constraints: {
    sessionsPerWeek: 3,
    availableWeekdays: [1, 3, 6],
    maxSessionMinutes: 60,
    startDate: null,
    timezone: 'Asia/Tokyo',
  },
}
const artifact = {
  requestId: 'synthetic-request',
  sourceRevision: 'a'.repeat(64),
  json: JSON.stringify({ request: requestFixture }),
  prompt: 'Synthetic exact prompt',
  bytes: 80,
}
let root: Root, container: HTMLDivElement
const onPreview = vi.fn(),
  onValidate = vi.fn(),
  onOpen = vi.fn(),
  onSchedule = vi.fn()
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-16T03:00:00Z'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  onPreview.mockResolvedValue({ success: true, value: artifact })
  onValidate.mockResolvedValue({ success: true, value: artifact })
  await act(async () =>
    root.render(
      <PlanExportScreen
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === text)!
const checkbox = (text: string) =>
  [...container.querySelectorAll('label')]
    .find((l) => l.textContent?.includes(text))!
    .querySelector('input')!
async function click(el: HTMLElement) {
  await act(async () => el.click())
}
async function preview() {
  await act(async () =>
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
}
it('allows refresh schedule edits without showing the immutable running background', async () => {
  const onContinue = vi.fn()
  onSchedule.mockImplementation(async (input) => ({
    success: true,
    value: { version: 1, constraints: input.constraints },
  }))
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="refresh-schedule"
        stage="constraints"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{
          ...setup,
          mode: 'refresh',
          runningBackground: 'returning_runner',
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
        onContinue={onContinue}
      />,
    ),
  )
  expect(container.querySelector('#sessions')).toBeNull()
  expect(container.querySelector('[aria-label="Tuesday"]')).not.toBeNull()
  expect(container.querySelector('#experience')).toBeNull()
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Tuesday"]')!)
  await preview()
  expect(onSchedule).toHaveBeenCalledWith(
    expect.objectContaining({
      constraints: expect.objectContaining({ availableWeekdays: [1, 2, 3, 6] }),
    }),
  )
  expect(onContinue).toHaveBeenCalledOnce()
})

it('keeps event dates hidden until requested and requires an explicit legacy-date choice', async () => {
  onSchedule.mockImplementation(async (input) => ({
    success: true,
    value: { version: 1, constraints: input.constraints },
  }))
  const onContinue = vi.fn()
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="event-choice"
        stage="constraints"
        allowEventDate
        legacyTargetDate="2027-03-21"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
        onContinue={onContinue}
      />,
    ),
  )
  expect(container.querySelector('#plan-event-date')).toBeNull()
  await click(checkbox('Prepare for a dated race or event'))
  expect(container.textContent).toContain('Your Goal stays open-ended')
  expect(onSchedule).not.toHaveBeenCalled()
  await click(
    [...container.querySelectorAll('button')].find((element) =>
      element.textContent?.startsWith('Use previous date'),
    )!,
  )
  await preview()
  expect(onSchedule).toHaveBeenCalledWith(
    expect.objectContaining({ constraints: expect.objectContaining({ eventDate: '2027-03-21' }) }),
  )
  expect(onContinue).toHaveBeenCalledOnce()
  expect(onPreview).not.toHaveBeenCalled()
})

it('uses the current plan-local day rather than a stale saved setup as the minimum start', async () => {
  vi.setSystemTime(new Date('2026-11-16T15:01:00Z')) // November 17 in Tokyo, November 16 UTC.
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="stale-today"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  await click(container.querySelector<HTMLButtonElement>('#detail-start')!)
  const days = [...container.querySelectorAll<HTMLButtonElement>('#detail-start-calendar button')]
  expect(days.find((day) => day.textContent === '16')?.disabled).toBe(true)
  expect(days.find((day) => day.textContent === '17')?.disabled).toBe(false)
  await click(days.find((day) => day.textContent === '17')!)
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].allowedDetailWindow.startDate).toBe('2026-11-17')
})

it('updates the minimum after a tab spans midnight and rejects yesterday even before a clock tick', async () => {
  await click(container.querySelector<HTMLButtonElement>('#detail-start')!)
  const today = [
    ...container.querySelectorAll<HTMLButtonElement>('#detail-start-calendar button'),
  ].find((day) => day.textContent === '16')!
  await click(today)
  vi.setSystemTime(new Date('2026-11-16T15:01:00Z'))
  await preview()
  expect(onPreview).not.toHaveBeenCalled()
  expect(notifications()).toContain('Choose today or a later')
  await act(async () => window.dispatchEvent(new Event('focus')))
  await click(container.querySelector<HTMLButtonElement>('#detail-start')!)
  const days = [...container.querySelectorAll<HTMLButtonElement>('#detail-start-calendar button')]
  expect(days.find((day) => day.textContent === '16')?.disabled).toBe(true)
  expect(days.find((day) => day.textContent === '17')?.disabled).toBe(false)
})

it('allows the plan-local today when it is still yesterday in UTC', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="west-of-utc"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{
          ...setup,
          today: '2026-11-14',
          constraints: { ...setup.constraints, timezone: 'America/Los_Angeles' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  await click(container.querySelector<HTMLButtonElement>('#detail-start')!)
  const days = [...container.querySelectorAll<HTMLButtonElement>('#detail-start-calendar button')]
  expect(days.find((day) => day.textContent === '14')?.disabled).toBe(true)
  expect(days.find((day) => day.textContent === '15')?.disabled).toBe(false)
  await click(days.find((day) => day.textContent === '15')!)
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].allowedDetailWindow.startDate).toBe('2026-11-15')
})

it('does not submit a restored past start date against a stale saved today value', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="restored-past-start"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{ ...setup, today: '2026-11-14' }}
        initialState={{
          consent: defaultExportConsent,
          background: { experience: 'unknown', firstWorkoutEver: null },
          start: '2026-11-15',
          length: '14',
          race: { date: '', distance: '', seconds: '', kind: 'race' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  await preview()
  expect(onPreview).not.toHaveBeenCalled()
  expect(notifications()).toContain('Choose today or a later')
})

it('selects useful running data by default but exports only after explicit preparation', async () => {
  expect(
    [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter(
      (el) => el.checked,
    ),
  ).toHaveLength(0)
  expect(checkbox('pain, fatigue').checked).toBe(false)
  expect(checkbox('stored sleep').checked).toBe(false)
  expect(checkbox('stored sleep').closest('details')).toBeNull()
  expect(container.textContent).toContain('Optional health data')
  expect(onPreview).not.toHaveBeenCalled()
  expect(container.querySelector('#experience')?.textContent).toContain('Not specified')
  await click(container.querySelector('#experience')!)
  expect(
    [...container.querySelectorAll('[role="option"]')].map((option) => option.textContent),
  ).toEqual([
    'Not specified',
    'New to running',
    'Returning after a break',
    'Currently training regularly',
  ])
  await click([...container.querySelectorAll<HTMLElement>('[role="option"]')][0])
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(container.textContent).not.toContain('Advanced strategy dates')
  expect(container.querySelector('#first-ever')).toBeNull()
  expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(3)
  expect(button('Copy prompt')).toBeDefined()
  await preview()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      consent: defaultExportConsent,
      background: { experience: 'unknown', firstWorkoutEver: null },
    }),
  )
  expect(container.textContent).not.toContain('Recorded history coverage')
  expect(notify).toHaveBeenCalledWith('success', 'Copied!', 'plan-request-copy')
})

it('does not add an assessment workout to a newly prepared full plan', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="assessment-offer"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.textContent).not.toContain('Start with an optional Initial Assessment')
  await preview()
  expect(onPreview.mock.calls.at(-1)![0]).not.toHaveProperty('initialAssessment')
})

it.each([
  [undefined, '2026-11-16', '2026-11-29'],
  ['2026-11-16', '2026-11-18', '2026-12-01'],
] as const)(
  'resumes the plan on its first available day when the completed day is %s',
  async (completedPlanDay, startDate, endDate) => {
    await act(async () =>
      root.render(
        <PlanExportScreen
          key="resume"
          stage="exchange"
          goalId="synthetic-goal"
          goalName={setup.goalName}
          initialSetup={{ ...setup, mode: 'refresh', completedPlanDay }}
          initialState={{
            length: '14',
            start: setup.today,
            consent: defaultExportConsent,
            background: { experience: 'unknown', firstWorkoutEver: null },
            race: { date: '', distance: '', seconds: '', kind: 'race' },
          }}
          onOpen={onOpen}
          onPreview={onPreview}
          onValidate={onValidate}
          onSchedule={onSchedule}
        />,
      ),
    )
    await click(button('Copy prompt'))
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ allowedDetailWindow: { startDate, endDate } }),
    )
  },
)

it.each(['initial', 'refresh'] as const)(
  'always includes feedback for %s plans, including restored older settings',
  async (mode) => {
    await act(async () =>
      root.render(
        <PlanExportScreen
          key="assessment-consent"
          goalId="synthetic-goal"
          goalName={setup.goalName}
          initialSetup={{ ...setup, mode }}
          initialState={{
            consent: { ...defaultExportConsent, assessmentFeedback: false },
            background: { experience: 'unknown', firstWorkoutEver: null },
            start: mode === 'refresh' ? '2026-11-17' : '2026-11-16',
            length: '14',
            race: { date: '', distance: '', seconds: '', kind: 'race' },
          }}
          onOpen={onOpen}
          onPreview={onPreview}
          onValidate={onValidate}
          onSchedule={onSchedule}
        />,
      ),
    )
    expect(container.textContent).not.toContain('Include saved workout effort')
    expect(container.textContent).toContain(
      'saved workout effort, discomfort and stopped-early feedback',
    )
    await preview()
    expect(onPreview.mock.calls.at(-1)![0].consent.assessmentFeedback).toBe(true)
  },
)
it.each(['initial', 'refresh'] as const)(
  'handles a today-starting 6–19 December window correctly for %s mode',
  async (mode) => {
    vi.setSystemTime(new Date('2026-12-06T03:00:00Z'))
    await act(async () =>
      root.render(
        <PlanExportScreen
          key="same-day"
          goalId="synthetic-goal"
          goalName={setup.goalName}
          initialSetup={{
            ...setup,
            mode,
            today: '2026-12-06',
            goalDate: '2026-12-19',
            constraints: {
              ...setup.constraints,
              availableWeekdays: [0, 1, 3, 6],
              startDate: '2026-12-06',
            },
          }}
          initialState={{
            length: '14',
            start: '2026-12-06',
            consent: defaultExportConsent,
            background: { experience: 'unknown', firstWorkoutEver: null },
            race: { date: '', distance: '', seconds: '', kind: 'race' },
          }}
          onOpen={onOpen}
          onPreview={onPreview}
          onValidate={onValidate}
          onSchedule={onSchedule}
        />,
      ),
    )
    await click(button('Copy prompt'))
    expect(onPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedDetailWindow: { startDate: '2026-12-06', endDate: '2026-12-19' },
      }),
    )
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(artifact.prompt)
  },
)

it('passes the browser timezone when opening a request without a saved setup', async () => {
  onOpen.mockResolvedValueOnce({ success: true, value: setup })
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="new-request"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  const open = container.querySelector<HTMLButtonElement>('button')!
  await click(open)
  expect(onOpen).toHaveBeenCalledWith({
    goalId: 'synthetic-goal',
    browserTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  expect(container.textContent).not.toContain('display preference')
  expect(container.querySelector('#detail-start')).not.toBeNull()
})
it('preserves approved constraints when the legacy goal export opens a refresh', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="refresh"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{ ...setup, mode: 'refresh' }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.querySelector('#sessions')).toBeNull()
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(container.querySelector('#detail-start')).toBeNull()
  expect(container.textContent).not.toContain('Saved schedule: 3 sessions per week')
  await preview()
  expect(onSchedule).not.toHaveBeenCalled()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({ draftId: setup.draftId, expectedVersion: setup.version }),
  )
})

it('retains an existing strategy start without exposing an Advanced settings section', async () => {
  const saved = { ...setup, constraints: { ...setup.constraints, startDate: '2026-12-01' } }
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="stored-strategy"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={saved}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(checkbox('stored sleep').closest('fieldset')?.querySelector('legend')?.textContent).toBe(
    'Optional health data',
  )
  await preview()
  expect(onSchedule).not.toHaveBeenCalled()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      allowedDetailWindow: { startDate: '2026-12-01', endDate: '2026-12-28' },
    }),
  )
})
it('invalidates the request when optional recovery consent changes', async () => {
  await preview()
  await click(checkbox('stored sleep'))
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].consent.recovery).toBe(true)
  await click(checkbox('stored sleep'))
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].consent.recovery).toBe(false)
  expect(onPreview.mock.calls.at(-1)![0].background).toEqual({
    experience: 'unknown',
    firstWorkoutEver: null,
  })
})

it('shows optional health sharing guidance in a keyboard-accessible tooltip', async () => {
  const info = container.querySelector<HTMLButtonElement>(
    'button[aria-label="About optional health data"]',
  )!
  expect(info.closest('legend')?.textContent).toBe('Optional health data')
  expect(container.querySelector('[role="tooltip"]')).toBeNull()
  expect(checkbox('stored sleep').checked).toBe(false)
  await act(async () => info.focus())
  const tooltip = container.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(tooltip.textContent).toBe(
    'Excluded unless you opt in. Only available saved information is shared.',
  )
  expect(info.getAttribute('aria-describedby')).toBe(tooltip.id)
  expect(info.getAttribute('aria-expanded')).toBe('true')
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
  expect(container.querySelector('[role="tooltip"]')).toBeNull()
  expect(checkbox('stored sleep').checked).toBe(false)
  expect(onPreview).not.toHaveBeenCalled()
})

it('selects independent weekdays without coupling them to a fixed weekly frequency', async () => {
  expect(container.querySelector('[aria-label="Monday"]')?.getAttribute('aria-pressed')).toBe(
    'true',
  )
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Monday"]')!)
  expect(container.querySelector('#weekdays-hint')?.textContent).toBe(
    'Select the weekdays when you can run.',
  )
  await preview()
  expect(notifications()).not.toContain('Choose at least as many')
  expect(onSchedule).toHaveBeenCalledWith(
    expect.objectContaining({
      constraints: expect.objectContaining({ availableWeekdays: [3, 6] }),
    }),
  )
  expect(onPreview).toHaveBeenCalledOnce()
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Tuesday"]')!)
  onSchedule.mockResolvedValueOnce({
    success: true,
    value: { version: 1, constraints: { ...setup.constraints, availableWeekdays: [2, 3, 6] } },
  })
  await preview()
  expect(onSchedule).toHaveBeenCalledWith(
    expect.objectContaining({
      constraints: expect.objectContaining({ availableWeekdays: [2, 3, 6] }),
    }),
  )
  expect(onPreview).toHaveBeenCalledTimes(2)
})

it('validates the rolling window before saving or continuing', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="short-goal"
        stage="constraints"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{
          ...setup,
          goalDate: null,
          constraints: { ...setup.constraints, eventDate: '2026-11-20' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  await preview()
  expect(notifications()).toContain('finish on or before your confirmed event date')
  expect(onPreview).not.toHaveBeenCalled()
  expect(onSchedule).not.toHaveBeenCalled()
})

it('offers schedule recovery only after a server failure and retains running background', async () => {
  expect(button('Reload saved schedule')).toBeUndefined()
  await click(container.querySelector('#experience')!)
  await click(
    [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === 'Returning after a break',
    )!,
  )
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Tuesday"]')!)
  onSchedule.mockResolvedValueOnce({ success: false, error: 'The saved draft changed.' })
  await preview()
  expect(button('Reload saved schedule')).toBeDefined()
  onOpen.mockResolvedValueOnce({ success: true, value: { ...setup, version: 2 } })
  await click(button('Reload saved schedule'))
  expect(button('Reload saved schedule')).toBeUndefined()
  expect(container.querySelector('#experience')?.textContent).toContain('Returning after a break')
  await preview()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedVersion: 2,
      background: { experience: 'returning_runner', firstWorkoutEver: null },
    }),
  )
})

it('shows the past start-date error without offering to reload the saved schedule', async () => {
  const message =
    'The workout start date is in the past in your plan timezone. Return to Goal & Schedule and choose today or a later date.'
  onPreview.mockResolvedValueOnce({ success: false, error: message })
  await preview()
  expect(notifications()).toContain(message)
  expect(button('Reload saved schedule')).toBeUndefined()
  expect(onOpen).not.toHaveBeenCalled()
  expect(onSchedule).not.toHaveBeenCalled()
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
})

it('offers schedule recovery for a stale draft during request preparation', async () => {
  onPreview.mockResolvedValueOnce({
    success: false,
    error: 'The draft or plan changed.',
    recovery: 'schedule',
  })
  await preview()
  expect(notifications()).toContain('The draft or plan changed.')
  expect(button('Reload saved schedule')).toBeDefined()
  expect(onOpen).not.toHaveBeenCalled()
})

it('always includes core data on restore while preserving optional health opt-outs', async () => {
  const consent = {
    recordedActivityMetrics: false,
    activityHeartRate: false,
    recordedLaps: false,
    athleteReport: false,
    limitationsOrFatigue: false,
    recovery: false,
  }
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="saved-opt-outs"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        initialState={{
          consent,
          background: { experience: 'returning_runner', firstWorkoutEver: null },
          start: '2026-11-17',
          length: '28',
          race: { date: '', distance: '', seconds: '', kind: 'race' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(
    [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].some(
      (input) => input.checked,
    ),
  ).toBe(false)
  expect(onPreview).not.toHaveBeenCalled()
  await preview()
  expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ consent: defaultExportConsent }))
  expect(onPreview.mock.calls[0][0].background.experience).toBe('returning_runner')
})

it('removes the core-data button and restores core data without enabling optional health data', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="legacy-core"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        initialState={{
          consent: {
            ...defaultExportConsent,
            recordedActivityMetrics: false,
            activityHeartRate: false,
            recordedLaps: false,
            athleteReport: false,
          },
          background: { experience: 'unknown', firstWorkoutEver: null },
          start: '2026-11-17',
          length: '28',
          race: { date: '', distance: '', seconds: '', kind: 'race' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.textContent).not.toContain('saved data exclusions')
  expect(button('Include core running data')).toBeUndefined()
  expect(checkbox('pain, fatigue').disabled).toBe(false)
  expect(checkbox('pain, fatigue').checked).toBe(false)
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].consent).toEqual(defaultExportConsent)
  await click(checkbox('pain, fatigue'))
  expect(onPreview).toHaveBeenCalledTimes(1)
  await preview()
  expect(onPreview).toHaveBeenCalledTimes(2)
  expect(onPreview.mock.calls.at(-1)![0].consent).toEqual({
    ...defaultExportConsent,
    limitationsOrFatigue: true,
  })
})
it('copies the full prompt, downloads exactly the preview JSON and supports clipboard failure', async () => {
  const copy = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  await preview()
  await click(button('Copy prompt'))
  expect(copy).toHaveBeenCalledWith(artifact.prompt)
  copy.mockRejectedValue(new Error('denied'))
  await click(button('Copy prompt'))
  expect(notifications()).toContain('Select and copy')
  expect(container.querySelector('dialog pre')?.textContent).toBe(artifact.prompt)
  await click(button('Close'))
  const objectUrl = vi.fn().mockReturnValue('blob:synthetic')
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: objectUrl })
  const revoke = vi.fn()
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await click(button('Download JSON'))
  expect(objectUrl.mock.calls[0][0].type).toBe('application/json')
  expect(download.mock.instances[0]).toMatchObject({
    download: 'plan-request-synthetic-request.json',
  })
  download.mockRestore()
})
it('shows safe errors and disables the action during a pending preview', async () => {
  let resolve!: (value: unknown) => void
  onPreview.mockReturnValue(
    new Promise((r) => {
      resolve = r
    }),
  )
  await preview()
  expect(button('Copy prompt').disabled).toBe(true)
  await act(async () => resolve({ success: false, error: 'Reload the draft.' }))
  expect(notify).toHaveBeenLastCalledWith('error', 'Reload the draft.', 'plan-creation-error')
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(button('Copy prompt')).toBeDefined()
})

it('prepares and copies in one click while keeping technical data out of the default screen', async () => {
  for (const text of [
    'Included categories',
    'Additional training context',
    'Dated race or test result',
    'Previous experience, breaks',
    'Perceived easy effort',
    'Cross-training and other workload',
    'Workout preferences',
  ]) {
    expect(container.textContent).not.toContain(text)
  }
  for (const id of [
    'previousExperience',
    'easyEffort',
    'crossTraining',
    'preferredWorkoutTypes',
    'race-date',
    'race-distance',
    'race-seconds',
    'result-kind',
  ]) {
    expect(container.querySelector(`[id="${id}"]`)).toBeNull()
  }
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
  expect(onPreview).not.toHaveBeenCalled()
  expect(container.querySelector('pre')).toBeNull()
  expect(container.querySelector('textarea')).toBeNull()
  expect(container.textContent).not.toContain('synthetic-request')
  expect(container.textContent).not.toContain('bytes')
  await click(button('Copy prompt'))
  expect(onPreview).toHaveBeenCalledOnce()
  expect(navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith(artifact.prompt)
  expect(notify).toHaveBeenCalledWith('success', 'Copied!', 'plan-request-copy')
  expect(container.querySelector('dialog')).toBeNull()
  expect(container.querySelector('pre')).toBeNull()
  await click(button('Copy prompt'))
  expect(onPreview).toHaveBeenCalledOnce()
})

it('opens exact inspection only on request without copying or downloading', async () => {
  expect(onPreview).not.toHaveBeenCalled()
  expect(button('Preview exact shared data').parentElement).toBe(
    button('Copy prompt').parentElement,
  )
  expect(button('Download JSON').parentElement).toBe(button('Copy prompt').parentElement)
  await click(button('Preview exact shared data'))
  expect(onPreview).toHaveBeenCalledOnce()
  const dialog = container.querySelector('dialog')!
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('pre')?.textContent).toBe(artifact.prompt)
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  await click(button('Close'))
  expect(container.querySelector('dialog')).toBeNull()
})

it('acquires clipboard permission before asynchronous preparation and blocks duplicate clicks', async () => {
  let finish!: (value: unknown) => void
  onPreview.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  let clipboardData: Record<string, Promise<Blob>> | undefined
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(data: Record<string, Promise<Blob>>) {
        clipboardData = data
      }
    },
  )
  const write = vi.fn(async () => {
    await clipboardData?.['text/plain']
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  await click(button('Copy prompt'))
  expect(write).toHaveBeenCalledOnce()
  expect(onPreview).toHaveBeenCalledOnce()
  expect(button('Copy prompt').disabled).toBe(true)
  await click(button('Copy prompt'))
  expect(write).toHaveBeenCalledOnce()
  await act(async () => finish({ success: true, value: artifact }))
  expect(button('Copy prompt').disabled).toBe(false)
  expect(notify).toHaveBeenCalledWith('success', 'Copied!', 'plan-request-copy')
})

it('never copies or reports success when request preparation fails', async () => {
  onPreview.mockResolvedValue({ success: false, error: 'Request could not be prepared.' })
  await click(button('Copy prompt'))
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalledWith('success', 'Copied!', expect.anything())
  expect(container.querySelector('dialog')).toBeNull()
})

it('retires old manual inputs and stale artifacts while sharing saved sensitive notes only after opt-in', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="retired-manual-context"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        initialState={{
          consent: { ...defaultExportConsent },
          background: {
            experience: 'returning_runner',
            firstWorkoutEver: null,
            previousExperience: 'OLD-MANUAL-CONTEXT',
            easyEffort: 'OLD-MANUAL-PACE',
            limitationsOrFatigue: 'PRIVATE-SAVED-NOTE',
          },
          race: { date: '2026-01-01', distance: '5000', seconds: '1500', kind: 'race' },
          start: '2026-11-17',
          length: '28',
          result: { ...artifact, prompt: 'OLD-MANUAL-ARTIFACT' },
        }}
        onOpen={onOpen}
        onPreview={onPreview}
        onValidate={onValidate}
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.querySelector('#race-date')).toBeNull()
  expect(container.querySelector('#easyEffort')).toBeNull()
  await click(button('Copy prompt'))
  expect(onPreview).toHaveBeenCalledOnce()
  expect(onPreview.mock.calls.at(-1)![0].background).toEqual({
    experience: 'returning_runner',
    firstWorkoutEver: null,
  })
  expect(navigator.clipboard.writeText).not.toHaveBeenCalledWith('OLD-MANUAL-ARTIFACT')
  await click(checkbox('saved pain'))
  await click(button('Copy prompt'))
  expect(onPreview.mock.calls.at(-1)![0].background).toEqual({
    experience: 'returning_runner',
    firstWorkoutEver: null,
    limitationsOrFatigue: 'PRIVATE-SAVED-NOTE',
  })
  await click(checkbox('saved pain'))
  await click(button('Copy prompt'))
  expect(onPreview.mock.calls.at(-1)![0].background.limitationsOrFatigue).toBeUndefined()
})
