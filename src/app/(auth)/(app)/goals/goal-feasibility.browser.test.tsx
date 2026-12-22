// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GoalForm } from './goal-form'
import type { GoalFields } from './goal-view'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import {
  evaluateGoalFeasibility,
  GoalFeasibilityFeedbackError,
  type RunningBackground,
} from '@/lib/goal-feasibility'
import { goalInput } from './goal-view'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
const initial: GoalFields = {
  name: 'Custom target',
  type: 'COMPLETION',
  distanceKm: '42.195',
  targetTime: '',
  durationWeeks: '8',
  surface: 'ANY',
  elevationGainM: '',
  sessionsPerWeek: '',
  measurementWindow: 'WEEK',
}
let root: Root, host: HTMLDivElement
const save = vi.fn()
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  save.mockReset()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent === name)!
async function render(background: RunningBackground = 'new_runner', fields = initial) {
  await act(async () =>
    root.render(
      <GoalForm
        initial={fields}
        onSave={save}
        onClose={() => {}}
        feasibilityContext={{ ...unknownFeasibilityContext, background }}
      />,
    ),
  )
}
it('offers a staged open-ended novice goal and applies starter alternatives only after a deliberate click', async () => {
  await render()
  expect(host.querySelector('[aria-label="Goal feasibility"]')?.textContent).toContain(
    'Consider your preparation',
  )
  expect(button('Save goal').disabled).toBe(false)
  expect(host.querySelector<HTMLInputElement>('input[id$="-distance"]')?.value).toBe('42.195')
  await act(async () => button('Build toward 5 km first').click())
  expect(host.querySelector<HTMLInputElement>('input[id$="-distance"]')?.value).toBe('5')
  expect(host.querySelector<HTMLInputElement>('input[id$="-name"]')?.value).toBe('Custom target')
  expect(button('Save goal').disabled).toBe(false)
  expect(save).not.toHaveBeenCalled()
})
it('offers a later date while preserving the selected distance and custom title', async () => {
  await render()
  expect(host.textContent).not.toContain('Choose a later')
  expect(host.textContent).not.toContain('Target date')
  expect(button('Save goal').disabled).toBe(false)
  expect(host.querySelector<HTMLInputElement>('input[id$="-distance"]')?.value).toBe('42.195')
  expect(save).not.toHaveBeenCalled()
})
it('allows uncertain or undated targets without warning acknowledgements or invented fitness', async () => {
  await render('unknown')
  expect(host.textContent).toContain('Assessment limited')
  expect(button('Save goal').disabled).toBe(false)
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
})
it('does not show a redundant message or suggest another assessment after recent activity', async () => {
  await act(async () =>
    root.render(
      <GoalForm
        initial={initial}
        onSave={save}
        onClose={() => {}}
        feasibilityContext={{
          ...unknownFeasibilityContext,
          evidence: { ...unknownFeasibilityContext.evidence, daysSinceLastRecordedActivity: 1 },
        }}
      />,
    ),
  )
  expect(host.textContent).not.toContain('Recent activity recorded')
  expect(host.textContent).not.toContain('A short, easy assessment')
})
it.each(['unknown', 'new_runner', 'returning_runner', 'currently_training'] as const)(
  'blocks saving a 10-minute 5 km inline for %s, including an attempted form submission',
  async (background) => {
    await render(background, {
      ...initial,
      type: 'PERFORMANCE',
      distanceKm: '5',
      targetTime: '00:10:00',
      durationWeeks: '8',
    })
    expect(host.textContent).toContain('supported human-performance range for this distance')
    expect(host.textContent).toContain('Required pace: 2:00 /km.')
    expect(button('Save goal').disabled).toBe(true)
    await act(async () =>
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    expect(save).not.toHaveBeenCalled()
  },
)
it('keeps a demanding but supported 15-minute 5 km available for a trained runner', async () => {
  await render('currently_training', {
    ...initial,
    type: 'PERFORMANCE',
    distanceKm: '5',
    targetTime: '00:15:00',
    durationWeeks: '8',
  })
  expect(button('Save goal').disabled).toBe(false)
})
it('uses a shared 1–7 weekly frequency limit without changing monthly/yearly windows', async () => {
  await render('new_runner', {
    ...initial,
    type: 'CONSISTENCY',
    distanceKm: '',
    sessionsPerWeek: '7',
  })
  expect(host.querySelector<HTMLInputElement>('input[id$="-sessions"]')?.max).toBe('7')
  expect(host.textContent).toContain('Consider your preparation')
  expect(button('Save goal').disabled).toBe(false)
})
it('shows actionable fresh server feedback if the preview context became stale', async () => {
  await render('unknown')
  save.mockRejectedValueOnce(
    new GoalFeasibilityFeedbackError(
      evaluateGoalFeasibility(
        {
          ...goalInput(initial),
          type: 'PERFORMANCE',
          distanceMeters: 5000,
          targetTimeSeconds: 600,
        },
        {
          ...unknownFeasibilityContext,
          background: 'new_runner',
        },
      ),
    ),
  )
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
  expect(button('Save goal').disabled).toBe(true)
  expect(host.textContent).toContain('Adjust this target')
  expect(save).toHaveBeenCalledOnce()
})
