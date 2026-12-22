// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssessmentPublication } from './assessment-publication'
import { AssessmentScheduleProvider } from './assessment-schedule'
import { RescheduleAssessment } from './reschedule-assessment'
import { publicationPreviewFixture } from '../../../training/plan/revision-publication.fixtures'
import type { RevisionPublicationPreview } from '@/lib/plan-publication'

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  preview: vi.fn(),
  send: vi.fn(),
  toast: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => mocks.toast }))
vi.mock('./actions', () => ({
  prepareAssessmentPublicationAction: mocks.prepare,
  rescheduleAssessmentAction: vi.fn(),
}))
vi.mock('../../../training/plan/new/actions', () => ({
  previewAssessmentPublicationAction: mocks.preview,
  sendAssessmentPublicationAction: mocks.send,
}))

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open')
}
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const goalId = '00000000-0000-4000-8000-000000000111'
const assessmentId = '00000000-0000-4000-8000-000000000222'
const change = {
  ...publicationPreviewFixture.changes[0],
  workoutId: assessmentId,
  operation: 'CREATE' as const,
  after: {
    ...publicationPreviewFixture.changes[0].after,
    scheduledDate: '2026-12-16',
    definition: {
      ...publicationPreviewFixture.changes[0].after.definition,
      name: 'Optional easy running assessment',
    },
  },
}
const preview = {
  ...publicationPreviewFixture,
  planId: assessmentId,
  revisionId: assessmentId,
  changes: [change],
  workouts: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  mocks.prepare.mockResolvedValue({
    success: true,
    value: { scheduledDate: '2026-12-16', today: '2026-12-16' },
  })
  mocks.preview.mockResolvedValue({ success: true, value: preview })
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

it('does not change a missed assessment when publication is opened', async () => {
  mocks.preview.mockResolvedValueOnce({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [
        {
          ...publicationPreviewFixture.workouts[0],
          workoutId: assessmentId,
          scheduledDate: '2026-12-15',
          unavailableReason: 'PAST',
        },
      ],
    },
  })
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-15"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  expect(host.querySelector('#assessment-date')?.textContent).toContain('Dec 15, 2026')
  const reviewButton = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('Review & publish'),
  )!
  await act(async () => reviewButton.click())
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(mocks.preview).toHaveBeenCalledOnce()
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Change date')
  expect(mocks.send).not.toHaveBeenCalled()
  expect(host.querySelector('button[type="submit"]')).toBeNull()
})

it('requires a manually selected date to be saved before publication', async () => {
  mocks.prepare.mockResolvedValueOnce({ success: false, error: 'Refresh and try again.' })
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-16"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 17, 2026"]')!.click(),
  )
  const reviewButton = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('Review & publish'),
  )!
  await act(async () => reviewButton.click())
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(host.textContent).toContain('Save the selected date before publishing.')
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(mocks.prepare).toHaveBeenCalledWith({
    goalId,
    assessmentId,
    expectedDate: '2026-12-16',
    selectedDate: '2026-12-17',
  })
  expect(host.textContent).toContain('Refresh and try again.')
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(mocks.preview).toHaveBeenCalledOnce()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(host.querySelector('#assessment-date')?.textContent).toContain('Dec 17, 2026')
})

it('allows a past uncertain publication to be checked even after choosing an unsaved date', async () => {
  mocks.preview.mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [
        {
          ...change,
          status: 'FAILED',
          recovery: { publicationId: 'receipt', publishRevision: 1 },
          recoveryOnly: true,
        },
      ],
      workouts: [
        {
          ...publicationPreviewFixture.workouts[0],
          workoutId: assessmentId,
          scheduledDate: '2026-12-15',
          status: 'FAILED',
          unavailableReason: 'PAST',
        },
      ],
    },
  })
  mocks.send.mockResolvedValue({
    success: true,
    value: { id: 'receipt', localWorkoutId: assessmentId, status: 'FAILED', errorCode: null },
  })
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-15"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 16, 2026"]')!.click(),
  )
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((item) => item.textContent?.includes('Review & publish'))!
      .click(),
  )
  const check = [...host.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(
    (item) => item.textContent?.trim() === 'Check publication status',
  )!
  expect(check).toBeDefined()
  await act(async () => check.click())
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledOnce()
})

it('requires the chosen date to be saved before retrying publication after a status check', async () => {
  const workout = {
    ...publicationPreviewFixture.workouts[0],
    workoutId: assessmentId,
    scheduledDate: '2026-12-16',
    unavailableReason: null,
  }
  mocks.preview
    .mockResolvedValueOnce({
      success: true,
      value: {
        ...preview,
        changes: [
          {
            ...change,
            status: 'FAILED',
            recovery: { publicationId: 'receipt', publishRevision: 1 },
          },
        ],
        workouts: [{ ...workout, status: 'FAILED' }],
      },
    })
    .mockResolvedValue({
      success: true,
      value: {
        ...preview,
        changes: [{ ...change, status: 'FAILED' }],
        workouts: [{ ...workout, status: 'FAILED' }],
      },
    })
  mocks.send.mockResolvedValue({
    success: true,
    value: {
      id: 'receipt',
      localWorkoutId: assessmentId,
      status: 'FAILED',
      errorCode: 'RECOVERY_REQUIRED',
    },
  })
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-16"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 17, 2026"]')!.click(),
  )
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((item) => item.textContent?.includes('Review & publish'))!
      .click(),
  )
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('dialog[open] button')]
      .find((item) => item.textContent?.trim() === 'Check publication status')!
      .click(),
  )
  expect(mocks.send).toHaveBeenCalledOnce()
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('dialog[open] button')]
      .find((item) => item.textContent?.trim() === 'Publish assessment')!
      .click(),
  )
  expect(mocks.send).toHaveBeenCalledOnce()
  expect(host.textContent).toContain('Save the selected date before publishing.')
  expect(host.querySelector('dialog[open]')).toBeNull()
})

it('does not show the old published status after a new date is saved', async () => {
  const published = {
    ...preview,
    changes: [],
    workouts: [
      {
        ...publicationPreviewFixture.workouts[0],
        workoutId: assessmentId,
        scheduledDate: '2026-12-16',
        status: 'SUCCESS' as const,
        cancelled: false,
        fromEarlierRevision: false,
        unavailableReason: null,
      },
    ],
  }
  const changed = {
    ...preview,
    changes: [{ ...change, operation: 'RESCHEDULE' as const, status: 'SUCCESS' as const }],
    workouts: [{ ...published.workouts[0], scheduledDate: '2026-12-17' }],
  }
  mocks.prepare.mockResolvedValue({
    success: true,
    value: { scheduledDate: '2026-12-17', today: '2026-12-16' },
  })
  const render = (initialPreview: RevisionPublicationPreview) =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-16"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} initialPreview={initialPreview} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    )
  await act(async () => render(published))
  expect(host.textContent).toContain('Published to Intervals.icu')
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 17, 2026"]')!.click(),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(host.textContent).not.toContain('Published to Intervals.icu')
  await act(async () => render(changed))
  expect(host.textContent).toContain('Changes pending')
})

it('can save a deliberately selected date without previewing or publishing', async () => {
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-15"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('#assessment-date')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="December 16, 2026"]')!.click(),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(mocks.prepare).toHaveBeenCalledWith({
    goalId,
    assessmentId,
    expectedDate: '2026-12-15',
    selectedDate: '2026-12-16',
  })
  expect(host.textContent).toContain('Assessment date saved.')
  expect(host.querySelector('button[type="submit"]')).toBeNull()
  expect(mocks.preview).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
})

it('publishes only after confirmation and reports Intervals status accurately', async () => {
  mocks.preview.mockResolvedValueOnce({ success: true, value: preview }).mockResolvedValue({
    success: true,
    value: {
      ...preview,
      changes: [],
      workouts: [
        {
          ...publicationPreviewFixture.workouts[0],
          workoutId: assessmentId,
          scheduledDate: '2026-12-16',
          status: 'SUCCESS',
          fromEarlierRevision: false,
          unavailableReason: null,
        },
      ],
    },
  })
  mocks.send.mockResolvedValue({
    success: true,
    value: {
      id: 'receipt',
      localWorkoutId: assessmentId,
      status: 'SUCCESS',
      errorCode: null,
    },
  })
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-16"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} />
        <RescheduleAssessment assessmentId={assessmentId} goalId={goalId} />
      </AssessmentScheduleProvider>,
    ),
  )
  const reviewButton = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('Review & publish'),
  )!
  await act(async () => reviewButton.click())
  expect(mocks.send).not.toHaveBeenCalled()
  const confirm = [...host.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(
    (item) => item.textContent?.trim() === 'Publish assessment',
  )!
  await act(async () => confirm.click())
  expect(mocks.send).toHaveBeenCalledWith(
    expect.objectContaining({
      workoutId: assessmentId,
      confirm: true,
      reviewToken: change.reviewToken,
    }),
  )
  expect(host.querySelector('dialog[open]')).toBeNull()
  expect(mocks.toast).toHaveBeenCalledWith(
    'success',
    'Assessment published to Intervals.icu.',
    'workout-publication',
  )
})

it('shows one publication status after reload for an earlier unavailable FIT download', async () => {
  const published = {
    ...preview,
    changes: [],
    workouts: [
      {
        ...publicationPreviewFixture.workouts[0],
        workoutId: assessmentId,
        scheduledDate: '2026-12-16',
        status: 'SUCCESS' as const,
        cancelled: false,
        fromEarlierRevision: false,
        errorCode: 'EXPORT_UNVERIFIED',
        unavailableReason: null,
      },
    ],
  }
  await act(async () =>
    root.render(
      <AssessmentScheduleProvider
        goalId={goalId}
        assessmentId={assessmentId}
        scheduledDate="2026-12-16"
        today="2026-12-16"
      >
        <AssessmentPublication assessmentId={assessmentId} initialPreview={published} />
      </AssessmentScheduleProvider>,
    ),
  )
  expect(host.textContent).toContain('Published to Intervals.icu')
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1)
  expect(host.textContent).not.toContain('workout file')
  expect(host.textContent).not.toContain('Publication status needs checking')
  expect(mocks.send).not.toHaveBeenCalled()
})
