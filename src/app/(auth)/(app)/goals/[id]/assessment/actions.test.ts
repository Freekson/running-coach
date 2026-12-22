import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  assessment: vi.fn(),
  reschedule: vi.fn(),
  prepare: vi.fn(),
  record: vi.fn(),
  skip: vi.fn(),
  cancel: vi.fn(),
  revalidate: vi.fn(),
  start: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
}))
vi.mock('@/server/athlete/browser-timezone', () => ({ getBrowserTimezone: async () => 'UTC' }))
vi.mock('@/server/plans/assessment/preplan', () => {
  class PrePlanAssessmentUnavailableError extends Error {}
  class PrePlanAssessmentDurationError extends PrePlanAssessmentUnavailableError {}
  return {
    getPrePlanAssessment: mocks.assessment,
    reschedulePrePlanAssessment: mocks.reschedule,
    preparePrePlanAssessmentPublication: mocks.prepare,
    skipPrePlanAssessmentForGoal: mocks.skip,
    recordPrePlanAssessmentActivity: mocks.record,
    startPrePlanAssessment: mocks.start,
    PrePlanAssessmentUnavailableError,
    PrePlanAssessmentDurationError,
  }
})
vi.mock('@/server/plans/publication', () => ({ cancelPrePlanAssessmentPublication: mocks.cancel }))
import {
  rescheduleAssessmentAction,
  prepareAssessmentPublicationAction,
  skipAndCreatePlanAction,
  startAssessmentFromPlanningAction,
  startAssessmentAction,
  matchAssessmentAction,
} from './actions'

const goalId = '00000000-0000-4000-8000-000000000111'
const assessmentId = '00000000-0000-4000-8000-000000000222'
function data() {
  const form = new FormData()
  form.set('goalId', goalId)
  form.set('assessmentId', assessmentId)
  form.set('scheduledDate', '2090-01-01')
  return form
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000333',
    role: 'USER',
    email: null,
  })
  mocks.assessment.mockResolvedValue({ id: assessmentId })
  mocks.reschedule.mockResolvedValue(undefined)
})
it('returns to the same draft after recording the assessment', async () => {
  const draftId = '00000000-0000-4000-8000-000000000555'
  const form = data()
  form.set('draftId', draftId)
  form.set('activityId', '00000000-0000-4000-8000-000000000666')
  mocks.record.mockResolvedValueOnce(undefined)
  await expect(matchAssessmentAction(form)).rejects.toThrow(
    `redirect:/training/assessment/${assessmentId}?recorded=1&draftId=${draftId}`,
  )
  expect(mocks.record).toHaveBeenCalledOnce()
  expect(mocks.revalidate).toHaveBeenCalledWith('/plans')
  expect(mocks.revalidate).toHaveBeenCalledWith('/training/plan/new')
})
it('returns a fitness assessment to its saved draft after recording', async () => {
  const draftId = '00000000-0000-4000-8000-000000000555'
  const form = data()
  form.delete('goalId')
  form.set('draftId', draftId)
  form.set('activityId', '00000000-0000-4000-8000-000000000666')
  mocks.record.mockResolvedValueOnce(undefined)
  await expect(matchAssessmentAction(form)).rejects.toThrow(
    `redirect:/training/assessment/${assessmentId}?recorded=1&draftId=${draftId}`,
  )
})
it('keeps the fitness draft when recording fails', async () => {
  const draftId = '00000000-0000-4000-8000-000000000555'
  const form = data()
  form.delete('goalId')
  form.set('draftId', draftId)
  form.set('activityId', '00000000-0000-4000-8000-000000000666')
  mocks.record.mockRejectedValueOnce(new Error('Activity unavailable'))
  await expect(matchAssessmentAction(form)).rejects.toThrow(
    `redirect:/training/assessment/${assessmentId}?error=record&draftId=${draftId}`,
  )
})
it('keeps the same draft and offers recovery when recording a run fails', async () => {
  const draftId = '00000000-0000-4000-8000-000000000555'
  const form = data()
  form.set('draftId', draftId)
  form.set('activityId', '00000000-0000-4000-8000-000000000666')
  mocks.record.mockRejectedValueOnce(new Error('Activity unavailable'))
  await expect(matchAssessmentAction(form)).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=record&draftId=${draftId}`,
  )
})
it('requires a session and a matching owned goal for rescheduling', async () => {
  mocks.user.mockResolvedValueOnce(null)
  await expect(rescheduleAssessmentAction(data())).rejects.toThrow('redirect:/sign-in')
  mocks.assessment.mockResolvedValueOnce({ id: '00000000-0000-4000-8000-000000000444' })
  await expect(rescheduleAssessmentAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=reschedule`,
  )
  expect(mocks.reschedule).not.toHaveBeenCalled()
  await expect(rescheduleAssessmentAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?rescheduled=1`,
  )
  expect(mocks.reschedule).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000333' }),
    assessmentId,
    '2090-01-01',
  )
})
it('prepares the selected date only for the signed-in owner before publication', async () => {
  const input = { goalId, assessmentId, selectedDate: '2026-12-16', expectedDate: '2026-12-15' }
  mocks.user.mockResolvedValueOnce(null)
  expect(await prepareAssessmentPublicationAction(input)).toMatchObject({ success: false })
  expect(mocks.prepare).not.toHaveBeenCalled()
  mocks.prepare.mockResolvedValueOnce({ scheduledDate: '2026-12-16', today: '2026-12-16' })
  expect(await prepareAssessmentPublicationAction(input)).toEqual({
    success: true,
    value: { scheduledDate: '2026-12-16', today: '2026-12-16' },
  })
  expect(mocks.prepare).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000333' }),
    input,
  )
  mocks.prepare.mockRejectedValueOnce(new Error('conflict'))
  expect(await prepareAssessmentPublicationAction(input)).toMatchObject({
    success: false,
    error: expect.stringContaining('Refresh'),
  })
})
it('keeps the athlete on assessment recovery when remote cancellation fails', async () => {
  mocks.skip.mockResolvedValue({ id: assessmentId })
  mocks.cancel.mockRejectedValue(new Error('unresolved'))
  await expect(skipAndCreatePlanAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=cancel`,
  )
  expect(mocks.cancel).toHaveBeenCalledOnce()
})
it('does not cancel or skip an assessment that has already started', async () => {
  const { AssessmentPendingError } = await import('@/server/plans/assessment/skipped-publication')
  mocks.skip.mockRejectedValueOnce(new AssessmentPendingError())
  await expect(skipAndCreatePlanAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=assessment-required`,
  )
  expect(mocks.cancel).not.toHaveBeenCalled()
})
it('starts or resumes the selected owned assessment directly with conservative defaults', async () => {
  mocks.start.mockResolvedValue({ id: assessmentId, status: 'PENDING' })
  expect(await startAssessmentFromPlanningAction({ goalId })).toEqual({
    success: true,
    value: { assessmentId },
  })
  expect(mocks.start).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000333' }),
    { goalId, browserTimezone: 'UTC', continuousRunning: 'unsure', maxSessionMinutes: 20 },
  )
  expect(mocks.revalidate).toHaveBeenCalledWith('/training/plan/new')
  expect(mocks.revalidate).toHaveBeenCalledWith('/plans')
  expect(mocks.cancel).not.toHaveBeenCalled()
})
it('passes the selected draft through the direct assessment start', async () => {
  const draftId = '00000000-0000-4000-8000-000000000555'
  const form = data()
  form.set('draftId', draftId)
  form.set('continuousRunning', 'no')
  form.set('maxSessionMinutes', '5')
  mocks.start.mockResolvedValue({ id: assessmentId, status: 'PENDING' })
  await expect(startAssessmentAction(form)).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?draftId=${draftId}`,
  )
  expect(mocks.start).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      goalId,
      draftId,
      continuousRunning: 'unsure',
      maxSessionMinutes: 20,
    }),
  )
})
it('explains a draft limit shorter than 20 minutes', async () => {
  const { PrePlanAssessmentDurationError } = await import('@/server/plans/assessment/preplan')
  mocks.start.mockRejectedValueOnce(new PrePlanAssessmentDurationError())
  await expect(startAssessmentAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=duration`,
  )
})
it('rejects unsigned or foreign assessment starts and preserves pending cancellations', async () => {
  mocks.user.mockResolvedValueOnce(null)
  expect(await startAssessmentFromPlanningAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('Sign in'),
  })
  expect(mocks.start).not.toHaveBeenCalled()
  mocks.start.mockRejectedValueOnce(
    new (await import('@/server/authorization/ownership')).OwnedResourceNotFoundError(),
  )
  expect(await startAssessmentFromPlanningAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('Goal not found'),
  })
  mocks.start.mockRejectedValueOnce(
    new (
      await import('@/server/plans/assessment/skipped-publication')
    ).AssessmentCancellationPendingError(),
  )
  expect(await startAssessmentFromPlanningAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('cancellation'),
  })
})
it('does not redirect to an existing plan when a new assessment cannot replace its history', async () => {
  mocks.start.mockResolvedValueOnce({ id: assessmentId, status: 'PLAN_CREATED' })
  expect(await startAssessmentFromPlanningAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('existing plan'),
  })
})
