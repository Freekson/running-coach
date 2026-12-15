// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
vi.mock('./actions', () => ({ rescheduleAssessmentAction: vi.fn() }))
import { RescheduleAssessment } from './reschedule-assessment'

it('offers a date starting today for a missed assessment and keeps the selected date in the form', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <RescheduleAssessment
          assessmentId="assessment"
          goalId="goal"
          scheduledDate="2026-11-10"
          today="2026-11-15"
        />,
      ),
    )
    const input = host.querySelector<HTMLInputElement>('input[name="scheduledDate"]')!
    expect(input.value).toBe('2026-11-15')
    const trigger = host.querySelector<HTMLButtonElement>('#assessment-date')!
    await act(async () => trigger.click())
    const tomorrow = host.querySelector<HTMLButtonElement>(
      'button[aria-label="November 16, 2026"]',
    )!
    await act(async () => tomorrow.click())
    expect(input.value).toBe('2026-11-16')
    expect(host.textContent).toContain('Review publication separately')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
