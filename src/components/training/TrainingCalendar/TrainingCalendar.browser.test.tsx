// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReadOnlyTrainingCalendar } from './read-only-calendar'
import { calendarDefinition, calendarWindow, calendarWorkouts } from './TrainingCalendar.fixtures'
import type { WorkoutNode } from '@/schemas/workout-definition.v1'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
})
afterEach(() => act(() => root.render(null)))
async function render(proposed = false) {
  await act(async () =>
    root.render(
      <ReadOnlyTrainingCalendar
        workouts={calendarWorkouts}
        detailWindow={calendarWindow}
        timezone="Asia/Tokyo"
        today="2026-12-31"
        proposed={proposed}
      />,
    ),
  )
}
const click = async (selector: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(selector)!.click())

const summaries: { name: string; steps: WorkoutNode[]; summary: string }[] = [
  {
    name: 'Timed run',
    steps: [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 1500 },
        target: { type: 'free' },
      },
    ],
    summary: 'running · 25:00',
  },
  {
    name: 'Distance run',
    steps: [
      {
        type: 'step',
        termination: { type: 'distance', distanceMeters: 5000 },
        target: { type: 'free' },
      },
    ],
    summary: 'running · 5 km',
  },
  {
    name: 'Paced run',
    steps: [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 1500 },
        target: { type: 'pace', minSecondsPerKm: 300, maxSecondsPerKm: 300 },
      },
    ],
    summary: 'running · 25:00 · 5 km',
  },
  {
    name: 'Mixed session',
    steps: [
      {
        type: 'step',
        termination: { type: 'time', durationSeconds: 600 },
        target: { type: 'free' },
      },
      {
        type: 'step',
        termination: { type: 'distance', distanceMeters: 1000 },
        target: { type: 'free' },
      },
    ],
    summary: 'running',
  },
  {
    name: 'Open session',
    steps: [{ type: 'step', termination: { type: 'lap' }, target: { type: 'free' } }],
    summary: 'running',
  },
]

it.each(summaries)(
  'shows only complete metrics for $name and omits timezone labels',
  async ({ name, steps, summary }) => {
    await act(async () =>
      root.render(
        <ReadOnlyTrainingCalendar
          workouts={[
            {
              workoutId: 'session',
              scheduledDate: '2026-12-31',
              definition: { schemaVersion: 1, name, sport: 'RUNNING', steps },
            },
          ]}
          detailWindow={calendarWindow}
          timezone="UTC"
          today="2026-12-31"
        />,
      ),
    )
    expect(host.querySelector('article button')?.textContent).toContain(summary)
    expect(host.textContent).not.toMatch(/unknown|UTC/)
    await click(`button[aria-label="View ${name} details"]`)
    const dialog = host.querySelector('dialog[open]')!
    const metrics = dialog.querySelector('[aria-label="Workout summary"]')!
    for (const value of summary.split(' · ').slice(1)) expect(metrics.textContent).toContain(value)
    if (summary === 'running') expect(metrics.textContent).not.toMatch(/10:00|1 km/)
    expect(dialog.textContent).not.toMatch(/unknown|UTC/)
    expect(dialog.textContent).toContain('Dec 31, 2026')
    expect(dialog.textContent).toContain('Workout steps')
  },
)

it.each([false, true])(
  'shows compact saved/proposed sessions and reveals repeat steps only on demand: %s',
  async (proposed) => {
    const before = structuredClone(calendarWorkouts)
    await render(proposed)
    expect(host.querySelectorAll('section')).toHaveLength(7)
    expect(
      host.querySelector('section[aria-label="Thu, Dec 31"]')?.querySelectorAll('article'),
    ).toHaveLength(2)
    expect(host.textContent).toContain(proposed ? 'Proposed' : 'Saved')
    expect(host.textContent).not.toContain('Repeat 4 times')
    expect(host.textContent).not.toContain('No sessions scheduled')
    expect(host.querySelector('button[aria-label^="Move "]')).toBeNull()
    expect(host.querySelector('time[datetime="2026-12-31"]')?.getAttribute('aria-current')).toBe(
      'date',
    )
    await click('button[aria-label="View Progression intervals details"]')
    const dialog = host.querySelector('dialog[open]')!
    expect(dialog.textContent).toContain('Repeat 4 times')
    expect(dialog.textContent).toContain('Warm up')
    expect(dialog.textContent).toContain('10:00')
    expect(dialog.textContent).toContain('1000 m')
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.querySelector('button')?.textContent).not.toContain('Save')
    await act(async () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(calendarWorkouts).toEqual(before)
  },
)
it('navigates across the year boundary and marks only Today without selecting the first of the month', async () => {
  await render()
  expect(host.textContent).toContain('2027')
  await click('button[aria-label="Next week"]')
  expect(host.querySelector('section[aria-label="Mon, Jan 4"]')).not.toBeNull()
  await click('button[aria-label="Previous week"]')
  expect(host.querySelector('section[aria-label="Mon, Dec 28"]')).not.toBeNull()
  await click('[role="radio"]:last-child')
  expect(host.querySelectorAll('section')).toHaveLength(35)
  expect(host.querySelectorAll('section[data-other-month]')).toHaveLength(4)
  await click('button[aria-label="Next month"]')
  expect(host.querySelectorAll('section')).toHaveLength(35)
  expect(host.querySelector('section[aria-label="Sat, Jan 2"]')?.textContent).toContain(
    'Long easy run',
  )
  expect(host.querySelector('[data-selected]')).toBeNull()
  expect(host.querySelectorAll('section[data-today]')).toHaveLength(1)
  expect(host.querySelector('section[aria-label="Fri, Jan 1"]')?.hasAttribute('data-today')).toBe(
    false,
  )
  expect(host.querySelector('section[data-today]')?.textContent).not.toContain('Today')
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'Today')!
      .click(),
  )
  expect(host.querySelector('section[data-today]')?.getAttribute('aria-label')).toBe('Thu, Dec 31')
})
it('keeps saved sessions outside the detail window available through history navigation', async () => {
  await act(async () =>
    root.render(
      <ReadOnlyTrainingCalendar
        workouts={[
          {
            workoutId: 'history',
            scheduledDate: '2026-12-20',
            definition: calendarDefinition,
            timezone: 'Pacific/Honolulu',
          },
        ]}
        detailWindow={calendarWindow}
        timezone="Asia/Tokyo"
        today="2026-12-31"
      />,
    ),
  )
  await click('[role="radio"]:last-child')
  await click('button[aria-label="View Progression intervals details"]')
  expect(host.querySelector('dialog[open]')?.textContent).not.toContain('Pacific/Honolulu')
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Dec 20, 2026')
  expect(host.querySelector('section[aria-label="Sun, Dec 20"]')?.textContent).not.toContain(
    'Rest / recovery day',
  )
})
