// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlanAssessmentCard, type AssessmentActions } from './assessment-card'
import { assessmentFixture } from './assessment.fixtures'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/Toast', () => ({ useToast: () => notify }))
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let host: HTMLDivElement, root: Root, actions: AssessmentActions
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  actions = {
    onSave: vi.fn().mockResolvedValue({ success: true }),
    onKeep: vi.fn().mockResolvedValue({ success: true }),
  }
  notify.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
function button(text: string) {
  const found = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes(text),
  )
  if (!found) throw new Error(`Missing ${text}`)
  return found
}

it('shows recorded metrics, missing HR and manual workflow links without fabricated results', async () => {
  await act(async () =>
    root.render(<PlanAssessmentCard data={assessmentFixture} actions={actions} />),
  )
  expect(host.textContent).toContain('Assessment completed')
  expect(host.textContent).toContain('Timer duration')
  expect(host.textContent).toContain('Missing readings are unavailable')
  expect(host.querySelector('a[href^="/training/plan/refresh?planId="]')).not.toBeNull()
  expect(host.textContent).toContain(
    'Your saved feedback is included automatically when you create or update a plan with ChatGPT.',
  )
  expect(actions.onSave).not.toHaveBeenCalled()
})

it('does not recompute rejected pace from contradictory duration and distance', async () => {
  await act(async () =>
    root.render(
      <PlanAssessmentCard
        data={{
          ...assessmentFixture,
          result: {
            ...assessmentFixture.result!,
            reliable: false,
            paceSecondsPerKm: null,
            paceBasis: 'unavailable',
          },
        }}
        actions={actions}
      />,
    ),
  )
  const pace = [...host.querySelectorAll('dl > div')].find(
    (item) => item.querySelector('dt')?.textContent === 'Pace',
  )
  expect(pace?.querySelector('dd')?.textContent).toBe('—')
})
it('saves nullable, optional feedback only on request and permits removal', async () => {
  await act(async () =>
    root.render(<PlanAssessmentCard data={assessmentFixture} actions={actions} />),
  )
  await act(async () => button('Save optional feedback').click())
  expect(actions.onSave).toHaveBeenCalledWith(
    expect.objectContaining({
      planId: assessmentFixture.planId,
      expectedRevisionId: assessmentFixture.revisionId,
      activityId: assessmentFixture.result!.activityId,
      feedback: { effort: null, discomfort: null, stoppedEarly: null },
    }),
  )
  await act(async () => button('Remove feedback').click())
  expect(actions.onSave).toHaveBeenLastCalledWith(expect.objectContaining({ feedback: null }))
})
it('keeps the current plan with an evidence key, and surfaces a stale-plan error', async () => {
  actions.onKeep = vi.fn().mockResolvedValue({ success: false, error: 'Plan changed; reload.' })
  await act(async () =>
    root.render(<PlanAssessmentCard data={assessmentFixture} actions={actions} />),
  )
  await act(async () => button('Keep current plan').click())
  expect(actions.onKeep).toHaveBeenCalledWith({
    planId: assessmentFixture.planId,
    expectedRevisionId: assessmentFixture.revisionId,
    evidenceKey: assessmentFixture.refinement.evidenceKey,
  })
  expect(notify).toHaveBeenCalledWith('error', 'Plan changed; reload.')
})
it('disables the entire feedback form while saving, including custom Select controls', async () => {
  let finish!: (value: { success: true }) => void
  actions.onSave = vi.fn(
    () =>
      new Promise<{ success: true }>((resolve) => {
        finish = resolve
      }),
  )
  await act(async () =>
    root.render(<PlanAssessmentCard data={assessmentFixture} actions={actions} />),
  )
  await act(async () => button('Save optional feedback').click())
  expect(host.querySelector('fieldset')?.disabled).toBe(true)
  await act(async () => {
    finish({ success: true })
  })
  expect(host.querySelector('fieldset')?.disabled).toBe(false)
})
it('preserves terminal results but removes every mutation or update control', async () => {
  await act(async () =>
    root.render(
      <PlanAssessmentCard data={{ ...assessmentFixture, active: false }} actions={actions} />,
    ),
  )
  expect(host.textContent).toContain('Read-only saved plan')
  expect(host.textContent).toContain('Recorded Garmin Activity')
  expect(host.querySelector('fieldset')).toBeNull()
  expect(host.querySelector('a[href^="/training/plan/refresh"]')).toBeNull()
  expect(host.textContent).not.toContain('Keep current plan')
})
