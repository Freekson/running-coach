import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  remove: vi.fn(),
  end: vi.fn(),
  cleanup: vi.fn(),
  invalidate: vi.fn(),
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('@/server/plans/lifecycle', () => ({
  deletePlanDraft: mocks.remove,
  endTrainingPlan: mocks.end,
  cleanupEndedPlan: mocks.cleanup,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.invalidate }))
import { deleteDraftAction, endPlanAction, retryPlanCleanupAction } from './actions'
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
})
it('rejects unauthenticated deletion, ending and retry before reading any plan', async () => {
  mocks.user.mockResolvedValue(null)
  for (const action of [deleteDraftAction, endPlanAction, retryPlanCleanupAction])
    expect(await action(command)).toEqual({
      success: false,
      error: 'Sign in to manage your plans.',
    })
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(mocks.end).not.toHaveBeenCalled()
  expect(mocks.cleanup).not.toHaveBeenCalled()
})
it('derives owner from the session, gates cleanup on explicit choice and never retries automatically for duplicate ending', async () => {
  expect(await endPlanAction(command)).toEqual({ success: true })
  expect(mocks.end).toHaveBeenLastCalledWith({ userId: 'owner' }, command)
  expect(mocks.cleanup).not.toHaveBeenCalled()
  await endPlanAction({ ...command, removeRemoteWorkouts: true })
  expect(mocks.cleanup).toHaveBeenCalledOnce()
  mocks.end.mockResolvedValue({ changed: false })
  await endPlanAction({ ...command, removeRemoteWorkouts: true })
  expect(mocks.cleanup).toHaveBeenCalledOnce()
  expect(mocks.invalidate).toHaveBeenCalledWith('/calendar', 'layout')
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
