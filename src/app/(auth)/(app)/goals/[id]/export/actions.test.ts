import { beforeEach, expect, it, vi } from 'vitest'
import { PlanConflictError, RefreshWindowError } from '@/server/plans/transaction'
import { z } from 'zod'
import { PlanExportValidationError } from '@/server/plans/exchange/export-errors'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  open: vi.fn(),
  issue: vi.fn(),
  validate: vi.fn(),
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
  validatePlanExportArtifact: mocks.validate,
}))
vi.mock('@/server/plans/drafts', () => ({ updatePlanDraftConstraints: mocks.schedule }))
import { OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import {
  openPlanExportAction,
  previewPlanExportAction,
  saveExportScheduleAction,
  validatePlanExportAction,
} from './actions'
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
    await validatePlanExportAction({}),
    await saveExportScheduleAction({}),
  ])
    expect(response.success).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
  expect(mocks.issue).not.toHaveBeenCalled()
  expect(mocks.validate).not.toHaveBeenCalled()
  expect(mocks.schedule).not.toHaveBeenCalled()
})
it('checks cached requests only as the signed-in owner', async () => {
  mocks.validate.mockResolvedValue(null)
  expect(await validatePlanExportAction({ userId: 'forged' })).toEqual({
    success: true,
    value: null,
  })
  expect(mocks.validate.mock.calls[0][0].userId).toBe('00000000-0000-4000-8000-000000000001')
})
it('returns the approved macro boundaries and window guidance without requesting a re-export', async () => {
  const error = new RefreshWindowError('2026-11-16', '2027-01-31')
  mocks.issue.mockRejectedValueOnce(error)
  const result = await previewPlanExportAction({})
  expect(result).toEqual({ success: false, error: error.message })
  expect(JSON.stringify(result)).toContain('on or after the Plan start (2026-11-16)')
  expect(JSON.stringify(result)).toContain('requested window ending 2027-01-31')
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
it('does not issue a new full plan containing a provisional assessment', async () => {
  mocks.issue.mockRejectedValueOnce(new PlanExportValidationError('assessment_separate'))
  const result = await previewPlanExportAction({ initialAssessment: true })
  expect(result).toMatchObject({
    success: false,
    error: expect.stringContaining('assessment separately'),
  })
  expect(mocks.issue).toHaveBeenCalledOnce()
})
it('only requests schedule recovery for a changed draft or plan', async () => {
  mocks.issue.mockRejectedValueOnce(new PlanConflictError())
  expect(await previewPlanExportAction({})).toEqual({
    success: false,
    error: 'The draft or plan changed. Reopen the request and try again.',
    recovery: 'schedule',
  })
  mocks.issue.mockRejectedValueOnce(new PlanExportValidationError('start_date'))
  expect(await previewPlanExportAction({})).toEqual({
    success: false,
    error: expect.stringContaining('The workout start date is in the past'),
  })
})
it.each([
  { path: [], message: 'Copy prompt exceeds byte limit', expected: 'request is too large' },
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
