// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssessmentActivityForm } from './assessment-activity-form'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('requires a run and submits the selected run and optional effort', async () => {
  await act(async () =>
    root.render(
      <AssessmentActivityForm
        assessmentId="assessment"
        goalId="goal"
        draftId="draft"
        activities={[{ value: 'run', label: 'Morning run · 2026-12-20 · 3.04 km' }]}
        onRecord={async () => {}}
      />,
    ),
  )
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.disabled).toBe(true)
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-activity')!.click())
  const run = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((item) =>
    item.textContent?.includes('Morning run'),
  )!
  await act(async () => run.click())
  expect(submit.disabled).toBe(false)
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-effort')!.click())
  const effort = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (item) => item.textContent === 'Comfortable',
  )!
  await act(async () => effort.click())
  const values = new FormData(host.querySelector('form')!)
  expect(Object.fromEntries(values)).toEqual({
    assessmentId: 'assessment',
    goalId: 'goal',
    draftId: 'draft',
    activityId: 'run',
    effort: 'comfortable',
  })
  expect(host.textContent).not.toContain('Did you stop early?')
  expect(host.textContent).not.toContain('Did you notice discomfort?')
})
