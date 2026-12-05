import { beforeEach, expect, it, vi } from 'vitest'
import { RefreshGoalConflictError, RefreshWindowError } from '@/server/plans/transaction'
import { z } from 'zod'
import { PlanExportValidationError } from '@/server/plans/exchange/export-errors'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  open: vi.fn(),
  issue: vi.fn(),
  schedule: vi.fn(),
}))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('@/server/plans/exchange/export', () => ({
  openPlanExport: mocks.open,
  issuePlanExport: mocks.issue,
}))
vi.mock('@/server/plans/drafts', () => ({ updatePlanDraftConstraints: mocks.schedule }))
import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { openPlanExportAction, previewPlanExportAction, saveExportScheduleAction } from './actions'
beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000001',
    role: 'USER',
    email: null,
  })
})
it('requires authentication for every public export action', async () => {
  mocks.user.mockResolvedValue(null)
  for (const response of [
    await openPlanExportAction({}),
    await previewPlanExportAction({}),
    await saveExportScheduleAction({}),
  ])
    expect(response.success).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
  expect(mocks.issue).not.toHaveBeenCalled()
  expect(mocks.schedule).not.toHaveBeenCalled()
})
it('returns new-plan guidance for an incompatible refresh goal on both open and export', async () => {
  mocks.open.mockRejectedValueOnce(new RefreshGoalConflictError())
  mocks.issue.mockRejectedValueOnce(new RefreshGoalConflictError())
  for (const result of [await openPlanExportAction({}), await previewPlanExportAction({})])
    expect(result).toEqual({ success: false, error: new RefreshGoalConflictError().message })
})
it('returns the approved macro boundaries and window guidance without requesting a re-export', async () => {
  const error = new RefreshWindowError('2026-11-16', '2027-01-31')
  mocks.issue.mockRejectedValueOnce(error)
  const result = await previewPlanExportAction({})
  expect(result).toEqual({ success: false, error: error.message })
  expect(JSON.stringify(result)).toContain('2026-11-16 to 2027-01-31')
  expect(JSON.stringify(result)).toContain('create a new training plan')
  expect(JSON.stringify(result)).toContain('No new request was issued')
  expect(JSON.stringify(result)).not.toContain('Reopen the request')
})
it('passes only a session-issued owner and never exposes private errors', async () => {
  mocks.issue.mockRejectedValue(new OwnedResourceNotFoundError())
  expect(await previewPlanExportAction({ userId: 'forged' })).toEqual({
    success: false,
    error: 'Goal or draft not found.',
  })
  expect(mocks.issue.mock.calls[0][0].userId).toBe('00000000-0000-4000-8000-000000000001')
  mocks.issue.mockRejectedValue(new Error('PRIVATE-DB-SECRET'))
  expect(JSON.stringify(await previewPlanExportAction({}))).not.toContain('PRIVATE')
})
it('shows a precise start-date error without incorrectly suggesting an oversized export', async () => {
  const error = new PlanExportValidationError('start_date')
  mocks.issue.mockRejectedValueOnce(error)
  expect(await previewPlanExportAction({})).toEqual({ success: false, error: error.message })
  expect(error.message).toContain('choose today or a later date')
  expect(error.message).not.toContain('size')
})
it.each([
  { path: [], message: 'Copy prompt exceeds byte limit', expected: '256 KiB' },
  {
    path: ['trainingContext', 'recentRunSamples', 0],
    message: 'PRIVATE-HEALTH-VALUE',
    expected: 'Saved training data',
  },
  {
    path: ['background', 'limitationsOrFatigue'],
    message: 'PRIVATE-HEALTH-VALUE',
    expected: '1,000 characters',
  },
])(
  'classifies export validation without leaking values: $expected',
  async ({ path, message, expected }) => {
    mocks.issue.mockRejectedValueOnce(new z.ZodError([{ code: 'custom', path, message }]))
    const response = await previewPlanExportAction({})
    expect(response.success).toBe(false)
    if (!response.success) expect(response.error).toContain(expected)
    expect(JSON.stringify(response)).not.toContain('PRIVATE')
  },
)
