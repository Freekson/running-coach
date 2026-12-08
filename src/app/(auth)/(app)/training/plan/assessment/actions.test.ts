import { beforeEach, expect, it, vi } from 'vitest'
const { user, save, keep, revalidate } = vi.hoisted(() => ({
  user: vi.fn(),
  save: vi.fn(),
  keep: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: revalidate }))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('@/server/plans/assessment/service', () => ({
  saveWorkoutFeedback: save,
  keepCurrentPlan: keep,
}))
import { keepCurrentPlanAction, saveWorkoutFeedbackAction } from './actions'
import { PlanConflictError } from '@/server/plans/transaction'
import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
beforeEach(() => {
  vi.clearAllMocks()
  user.mockResolvedValue({ id: 'verified-user', role: 'USER' })
  save.mockResolvedValue(undefined)
  keep.mockResolvedValue(undefined)
})
it('requires authentication before any feedback or acknowledgement access', async () => {
  user.mockResolvedValue(null)
  expect(await saveWorkoutFeedbackAction({})).toMatchObject({ success: false })
  expect(await keepCurrentPlanAction({})).toMatchObject({ success: false })
  expect(save).not.toHaveBeenCalled()
  expect(keep).not.toHaveBeenCalled()
})
it('uses the session owner for an admin too, and revalidates only after successful mutation', async () => {
  user.mockResolvedValue({ id: 'another-admin', role: 'ADMIN' })
  const input = { userId: 'untrusted-client' }
  expect(await saveWorkoutFeedbackAction(input)).toEqual({ success: true })
  expect(save).toHaveBeenCalledWith({ userId: 'another-admin' }, input)
  expect(revalidate).toHaveBeenCalled()
})
it.each([
  new PlanConflictError(),
  new OwnedResourceNotFoundError(),
  new Error('PRIVATE-SQL-OR-HEALTH-DATA'),
])('keeps errors safe and does not revalidate failed choices (%s)', async (error) => {
  keep.mockRejectedValue(error)
  const response = await keepCurrentPlanAction({})
  expect(response.success).toBe(false)
  expect(JSON.stringify(response)).not.toContain('PRIVATE-SQL-OR-HEALTH-DATA')
  expect(revalidate).not.toHaveBeenCalled()
})
