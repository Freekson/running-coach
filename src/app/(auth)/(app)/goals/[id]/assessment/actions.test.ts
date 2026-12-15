import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  assessment: vi.fn(),
  reschedule: vi.fn(),
  skip: vi.fn(),
  cancel: vi.fn(),
  revalidate: vi.fn(),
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
vi.mock('@/server/plans/assessment/preplan', () => ({
  getPrePlanAssessment: mocks.assessment,
  reschedulePrePlanAssessment: mocks.reschedule,
  skipPrePlanAssessmentForGoal: mocks.skip,
  recordPrePlanAssessmentActivity: vi.fn(),
  startPrePlanAssessment: vi.fn(),
}))
vi.mock('@/server/plans/publication', () => ({ cancelPrePlanAssessmentPublication: mocks.cancel }))
import { rescheduleAssessmentAction, skipAndCreatePlanAction } from './actions'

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
it('keeps the athlete on assessment recovery when remote cancellation fails', async () => {
  mocks.skip.mockResolvedValue({ id: assessmentId })
  mocks.cancel.mockRejectedValue(new Error('unresolved'))
  await expect(skipAndCreatePlanAction(data())).rejects.toThrow(
    `redirect:/goals/${goalId}/assessment?error=cancel`,
  )
  expect(mocks.cancel).toHaveBeenCalledOnce()
})
