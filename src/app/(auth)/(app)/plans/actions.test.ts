import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  remove: vi.fn(),
  removeAssessment: vi.fn(),
  end: vi.fn(),
  pause: vi.fn(),
  cleanup: vi.fn(),
  invalidate: vi.fn(),
  rename: vi.fn(),
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('@/server/plans/lifecycle', () => ({
  deletePlanDraft: mocks.remove,
  endTrainingPlan: mocks.end,
  pauseTrainingPlan: mocks.pause,
  cleanupEndedPlan: mocks.cleanup,
}))
vi.mock('@/server/plans/assessment/delete-setup', () => ({
  deleteAssessmentSetup: mocks.removeAssessment,
}))
vi.mock('@/server/plans/name', () => ({ renameTrainingPlan: mocks.rename }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.invalidate }))
import {
  deleteAssessmentAction,
  deleteDraftAction,
  endPlanAction,
  pausePlanAction,
  retryPlanCleanupAction,
  renamePlanAction,
} from './actions'
import { PlanConflictError } from '@/server/plans/transaction'
const command = {
  planId: '00000000-0000-4000-8000-000000000001',
  expectedRevisionId: '00000000-0000-4000-8000-000000000002',
  status: 'CANCELED',
  removeRemoteWorkouts: false,
  confirm: true,
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({ id: 'owner', role: 'USER', email: null })
  mocks.end.mockResolvedValue({ changed: true })
  mocks.cleanup.mockResolvedValue({ finished: true })
})
it('rejects unauthenticated deletion, ending and retry before reading any plan', async () => {
  mocks.user.mockResolvedValue(null)
  for (const action of [
    deleteDraftAction,
    deleteAssessmentAction,
    endPlanAction,
    pausePlanAction,
    retryPlanCleanupAction,
    renamePlanAction,
  ])
    expect(await action(command)).toEqual({
      success: false,
      error: 'Sign in to manage your plans.',
    })
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(mocks.removeAssessment).not.toHaveBeenCalled()
  expect(mocks.end).not.toHaveBeenCalled()
  expect(mocks.pause).not.toHaveBeenCalled()
  expect(mocks.cleanup).not.toHaveBeenCalled()
  expect(mocks.rename).not.toHaveBeenCalled()
})
it('pauses only as the signed-in owner and reports unfinished Intervals.icu removal', async () => {
  const input = {
    planId: command.planId,
    expectedRevisionId: command.expectedRevisionId,
    confirm: true,
  }
  mocks.cleanup.mockResolvedValueOnce({ finished: false })
  expect(await pausePlanAction(input)).toMatchObject({
    success: false,
    error: expect.stringContaining('Plan paused.'),
  })
  expect(mocks.pause).toHaveBeenCalledExactlyOnceWith({ userId: 'owner' }, input)
  expect(mocks.cleanup).toHaveBeenCalledExactlyOnceWith({ userId: 'owner' }, input)
  expect(mocks.invalidate).toHaveBeenCalledWith('/')
})
it('renames only as the signed-in owner', async () => {
  const input = { planId: command.planId, name: 'My plan' }
  expect(await renamePlanAction(input)).toEqual({ success: true })
  expect(mocks.rename).toHaveBeenCalledWith({ userId: 'owner' }, input)
  expect(mocks.invalidate).toHaveBeenCalledWith('/plans', 'layout')
})
it('deletes an unfinished assessment only for the signed-in owner', async () => {
  const input = {
    assessmentId: '00000000-0000-4000-8000-000000000003',
    draftId: null,
    confirm: true,
  }
  mocks.removeAssessment.mockResolvedValueOnce({ draftId: 'draft' })
  expect(await deleteAssessmentAction(input)).toEqual({ success: true, draftId: 'draft' })
  expect(mocks.removeAssessment).toHaveBeenCalledWith({ userId: 'owner' }, input)
  expect(mocks.invalidate).toHaveBeenCalledWith('/plans', 'layout')
})
it('derives the owner from the session and always removes future workouts, including on retry', async () => {
  expect(await endPlanAction(command)).toEqual({ success: true })
  expect(mocks.end).toHaveBeenLastCalledWith({ userId: 'owner' }, command)
  expect(mocks.cleanup).toHaveBeenCalledOnce()
  mocks.end.mockResolvedValue({ changed: false })
  await endPlanAction({ ...command, removeRemoteWorkouts: true })
  expect(mocks.cleanup).toHaveBeenCalledTimes(2)
  expect(mocks.invalidate).toHaveBeenCalledWith('/calendar', 'layout')
})
it('reports incomplete removal and retries it using the same plan action', async () => {
  mocks.cleanup.mockResolvedValueOnce({ finished: false }).mockResolvedValueOnce({ finished: true })
  expect(await endPlanAction(command)).toEqual({
    success: false,
    error: expect.stringContaining('Some workouts could not be removed'),
  })
  mocks.end.mockResolvedValue({ changed: false })
  expect(await endPlanAction(command)).toEqual({ success: true })
  expect(mocks.cleanup).toHaveBeenCalledTimes(2)
})
it('does not trust injected owner fields, and surfaces stale conflicts without leaking internal errors', async () => {
  expect((await endPlanAction({ ...command, userId: 'different-owner' })).success).toBe(false)
  expect(mocks.end).not.toHaveBeenCalled()
  mocks.end.mockRejectedValue(new PlanConflictError())
  expect(await endPlanAction(command)).toEqual({
    success: false,
    error: expect.stringContaining('another device'),
  })
  mocks.end.mockRejectedValue(new Error('PRIVATE SQL AND PROVIDER DETAILS'))
  expect(JSON.stringify(await endPlanAction(command))).not.toContain('PRIVATE')
})

it('rejects a forged or stale manual completion command before any lifecycle mutation', async () => {
  expect((await endPlanAction({ ...command, status: 'COMPLETED' })).success).toBe(false)
  expect(mocks.end).not.toHaveBeenCalled()
  expect(mocks.cleanup).not.toHaveBeenCalled()
  expect(mocks.invalidate).not.toHaveBeenCalled()
})
