// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { RescheduleAssessment } from './reschedule-assessment'
import { AssessmentScheduleProvider } from './assessment-schedule'
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

vi.mock('./actions', () => ({
  rescheduleAssessmentAction: vi.fn(),
  prepareAssessmentPublicationAction: vi.fn(),
}))

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

afterEach(() => {
  act(() => root.render(null))
  host.replaceChildren()
})

it('keeps a missed assessment on its saved date until the user selects another', () => {
  act(() =>
    root.render(
      <AssessmentScheduleProvider
        assessmentId="assessment"
        goalId="goal"
        scheduledDate="2026-12-15"
        today="2026-12-16"
      >
        <RescheduleAssessment assessmentId="assessment" goalId="goal" />
      </AssessmentScheduleProvider>,
    ),
  )
  expect(host.querySelector('#assessment-date')?.textContent).toContain('Dec 15, 2026')
  expect(host.textContent).toContain('The day you plan to complete the assessment.')
  expect(new FormData(host.querySelector('form')!).get('scheduledDate')).toBe('2026-12-15')
  expect(host.querySelector('button[type="submit"]')).toBeNull()
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Missed')
  act(() => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="December 15, 2026"]')!.disabled,
  ).toBe(true)
  act(() =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 17, 2026"]')!.click(),
  )
  const form = host.querySelector('form')!
  expect(new FormData(form).get('scheduledDate')).toBe('2026-12-17')
  expect(host.querySelector('button[type="submit"]')?.textContent).toContain('Save date')
})

it.each(['2026-12-16', '2026-12-20'])(
  'keeps an assessment scheduled for %s without suggesting a change',
  (scheduledDate) => {
    act(() =>
      root.render(
        <AssessmentScheduleProvider
          assessmentId="assessment"
          goalId="goal"
          scheduledDate={scheduledDate}
          today="2026-12-16"
        >
          <RescheduleAssessment assessmentId="assessment" goalId="goal" />
        </AssessmentScheduleProvider>,
      ),
    )
    expect(new FormData(host.querySelector('form')!).get('scheduledDate')).toBe(scheduledDate)
    expect(host.querySelector('button[type="submit"]')).toBeNull()
    expect(host.querySelector('[role="status"]')).toBeNull()
  },
)
