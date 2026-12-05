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
  json: JSON.stringify({ request: requestFixture }),
  prompt: 'Synthetic exact prompt',
  bytes: 80,
}
let root: Root, container: HTMLDivElement
const onPreview = vi.fn(),
  onOpen = vi.fn(),
  onSchedule = vi.fn()
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  onPreview.mockResolvedValue({ success: true, value: artifact })
  await act(async () =>
    root.render(
      <PlanExportScreen
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={setup}
        onOpen={onOpen}
        onPreview={onPreview}
        onSchedule={onSchedule}
      />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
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

it('selects useful running data by default but exports only after explicit preparation', async () => {
  expect(
    [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter(
      (el) => el.checked,
    ),
  ).toHaveLength(4)
  expect(checkbox('pain, fatigue').checked).toBe(false)
  expect(checkbox('stored sleep').checked).toBe(false)
  expect(container.textContent).toContain('Uncheck any category below to exclude it')
  expect(container.textContent).toContain('Nothing is sent to ChatGPT')
  expect(onPreview).not.toHaveBeenCalled()
  expect(container.querySelector('#experience')?.textContent).toContain('New to running')
  await click(container.querySelector('#experience')!)
  expect(
    [...container.querySelectorAll('[role="option"]')].map((option) => option.textContent),
  ).toEqual(['New to running', 'Returning after a break', 'Currently training regularly'])
  await click([...container.querySelectorAll<HTMLElement>('[role="option"]')][0])
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(container.textContent).not.toContain('Advanced strategy dates')
  expect(container.querySelector('#first-ever')).toBeNull()
  expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(3)
  expect(button('Copy Prompt')).toBeUndefined()
  await preview()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      consent: defaultExportConsent,
      background: { experience: 'new_runner', firstWorkoutEver: null },
    }),
  )
  expect(container.textContent).toContain('Missing Garmin records do not prove inactivity')
})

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
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.querySelector('#sessions')).toBeNull()
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(container.querySelector('#detail-start')).not.toBeNull()
  expect(container.textContent).toContain('Saved constraints: 3 sessions per week')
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
        onSchedule={onSchedule}
      />,
    ),
  )
  expect(container.querySelector('#plan-start')).toBeNull()
  expect(container.querySelector('details')).toBeNull()
  await preview()
  expect(onSchedule).not.toHaveBeenCalled()
  expect(onPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      allowedDetailWindow: { startDate: '2026-12-01', endDate: '2026-12-28' },
    }),
  )
})
it('invalidates the previous export immediately when consent changes', async () => {
  await preview()
  expect(button('Copy Prompt')).toBeDefined()
  await click(checkbox('Include my saved running background'))
  expect(button('Copy Prompt')).toBeUndefined()
  expect(container.querySelector('#experience')).not.toBeNull()
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].background).toBeUndefined()
  await click(checkbox('Include my saved running background'))
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].background).toEqual({
    experience: 'new_runner',
    firstWorkoutEver: null,
  })
})

it('selects independent weekdays, reports the count and blocks an impossible schedule', async () => {
  expect(container.querySelector('[aria-label="Monday"]')?.getAttribute('aria-pressed')).toBe(
    'true',
  )
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Monday"]')!)
  expect(container.querySelector('#weekdays-hint')?.textContent).toContain('2 days available')
  await preview()
  expect(notifications()).toContain(
    'Choose at least as many available training days as sessions per week',
  )
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(container.querySelector('form')?.textContent).not.toContain('Choose at least as many')
  expect(onPreview).not.toHaveBeenCalled()
  expect(onSchedule).not.toHaveBeenCalled()
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Tuesday"]')!)
  expect(container.querySelector('#weekdays-hint')?.textContent).toContain('3 days available')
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
  expect(onPreview).toHaveBeenCalledOnce()
})

it('validates the rolling window before saving or continuing', async () => {
  await act(async () =>
    root.render(
      <PlanExportScreen
        key="short-goal"
        stage="constraints"
        goalId="synthetic-goal"
        goalName={setup.goalName}
        initialSetup={{ ...setup, goalDate: '2026-11-20' }}
        onOpen={onOpen}
        onPreview={onPreview}
        onSchedule={onSchedule}
      />,
    ),
  )
  await preview()
  expect(notifications()).toContain('finish on or before your goal date')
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

it('preserves saved opt-outs instead of reapplying new defaults on restore', async () => {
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
  expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ consent }))
  expect(onPreview.mock.calls[0][0].background).toBeUndefined()
})

it('invalidates both share actions when running history is excluded and clears dependent HR/lap choices', async () => {
  await preview()
  await click(checkbox('recorded running distance'))
  expect(button('Copy Prompt')).toBeUndefined()
  expect(button('Download JSON')).toBeUndefined()
  expect(checkbox('heart rate paired').checked).toBe(false)
  expect(checkbox('heart rate paired').disabled).toBe(true)
  expect(checkbox('stored lap splits').checked).toBe(false)
  expect(checkbox('stored lap splits').disabled).toBe(true)
  await preview()
  expect(onPreview.mock.calls.at(-1)![0].consent).toMatchObject({
    recordedActivityMetrics: false,
    activityHeartRate: false,
    recordedLaps: false,
    recovery: false,
    limitationsOrFatigue: false,
  })
})
it('copies the full prompt, downloads exactly the preview JSON and supports clipboard failure', async () => {
  const copy = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  await preview()
  await click(button('Copy Prompt'))
  expect(copy).toHaveBeenCalledWith(artifact.prompt)
  copy.mockRejectedValue(new Error('denied'))
  await click(button('Copy Prompt'))
  expect(notifications()).toContain('Select and copy')
  expect(container.querySelector<HTMLTextAreaElement>('#copy-prompt')?.value).toBe(artifact.prompt)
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
  expect(button('Prepare export preview').disabled).toBe(true)
  await act(async () => resolve({ success: false, error: 'Reload the draft.' }))
  expect(notify).toHaveBeenLastCalledWith('error', 'Reload the draft.', 'plan-creation-error')
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(button('Copy Prompt')).toBeUndefined()
})
