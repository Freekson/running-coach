import { beforeEach, expect, it, vi } from 'vitest'
import { mapWorkoutToIntervals } from '@/server/intervals/workout-mapping'
import { definitionFixture } from '@/server/plans/fixtures'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import {
  AssessmentCancellationPendingError,
  AssessmentPendingError,
} from '@/server/plans/assessment/skipped-publication'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  approve: vi.fn(),
  recover: vi.fn(),
  open: vi.fn(),
  revalidate: vi.fn(),
  send: vi.fn(),
  preview: vi.fn(),
  assessmentPreview: vi.fn(),
  assessmentSend: vi.fn(),
  resume: vi.fn(),
  skipAssessment: vi.fn(),
  cancelAssessment: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/server/auth/current-user', () => ({
  getCurrentUser: mocks.user,
  isVerifiedCurrentUser: () => true,
  AccountUnavailableError: class extends Error {},
}))
vi.mock('@/server/plans/exchange/approve', () => ({
  approvePlanImport: mocks.approve,
  recoverPlanApproval: mocks.recover,
}))
vi.mock('@/server/plans/exchange/export', () => ({ openPlanExport: mocks.open }))
vi.mock('@/server/plans/exchange/resume', () => ({ readPlanDraftResume: mocks.resume }))
vi.mock('@/server/plans/publication', () => ({
  previewRevisionPublication: mocks.preview,
  sendRevisionPublication: mocks.send,
  previewPrePlanAssessmentPublication: mocks.assessmentPreview,
  sendPrePlanAssessmentPublication: mocks.assessmentSend,
  cancelPrePlanAssessmentPublication: mocks.cancelAssessment,
}))
vi.mock('@/server/plans/assessment/preplan', () => ({
  skipPrePlanAssessmentForGoal: mocks.skipAssessment,
  PrePlanAssessmentConflictError: class extends Error {},
}))
import {
  approveWizardPlanAction,
  recoverWizardApprovalAction,
  openWizardDraftAction,
  openRefreshDraftAction,
  previewRevisionPublicationAction,
  sendRevisionPublicationAction,
  previewAssessmentPublicationAction,
  sendAssessmentPublicationAction,
  skipAssessmentAndOpenDraftAction,
} from './actions'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000001',
    role: 'USER',
    email: null,
  })
})
it('requires a verified session for opening and approving', async () => {
  mocks.user.mockResolvedValue(null)
  expect((await openWizardDraftAction({})).success).toBe(false)
  expect((await approveWizardPlanAction({}, '{}')).success).toBe(false)
  expect((await recoverWizardApprovalAction({}, '{}')).success).toBe(false)
  expect((await openRefreshDraftAction({})).success).toBe(false)
  expect((await previewRevisionPublicationAction({})).success).toBe(false)
  expect((await sendRevisionPublicationAction({})).success).toBe(false)
  expect((await previewAssessmentPublicationAction({})).success).toBe(false)
  expect((await sendAssessmentPublicationAction({})).success).toBe(false)
  expect((await skipAssessmentAndOpenDraftAction({})).success).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
  expect(mocks.approve).not.toHaveBeenCalled()
  expect(mocks.recover).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.preview).not.toHaveBeenCalled()
  expect(mocks.assessmentSend).not.toHaveBeenCalled()
  expect(mocks.assessmentPreview).not.toHaveBeenCalled()
  expect(mocks.skipAssessment).not.toHaveBeenCalled()
})
it('skips the owned assessment and opens its schedule in one action', async () => {
  const goalId = '00000000-0000-4000-8000-000000000102'
  const assessmentId = '00000000-0000-4000-8000-000000000103'
  const owner = expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000001' })
  mocks.skipAssessment.mockResolvedValueOnce({ id: assessmentId })
  mocks.cancelAssessment.mockResolvedValueOnce(undefined)
  mocks.open.mockResolvedValueOnce({ draftId: 'draft' })
  expect(await skipAssessmentAndOpenDraftAction({ goalId, browserTimezone: 'Asia/Tokyo' })).toEqual(
    { success: true, value: { draftId: 'draft' } },
  )
  expect(mocks.skipAssessment).toHaveBeenCalledWith(owner, goalId, 'Asia/Tokyo')
  expect(mocks.cancelAssessment).toHaveBeenCalledWith(owner, assessmentId)
  expect(mocks.open).toHaveBeenCalledWith(
    owner,
    { goalId, browserTimezone: 'Asia/Tokyo' },
    { initialOnly: true, preventDuplicate: true },
  )
  expect(mocks.approve).not.toHaveBeenCalled()
  expect(mocks.assessmentSend).not.toHaveBeenCalled()
})
it('does not open a draft when assessment cancellation or ownership checks fail', async () => {
  const goalId = '00000000-0000-4000-8000-000000000102'
  mocks.skipAssessment.mockResolvedValueOnce({ id: 'assessment' })
  mocks.cancelAssessment.mockRejectedValueOnce(new Error('unresolved'))
  expect(await skipAssessmentAndOpenDraftAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('Return to the assessment'),
  })
  expect(mocks.open).not.toHaveBeenCalled()
  mocks.skipAssessment.mockRejectedValueOnce(
    new (await import('@/server/authorization/ownership')).OwnedResourceNotFoundError(),
  )
  expect(await skipAssessmentAndOpenDraftAction({ goalId })).toMatchObject({
    success: false,
    error: 'Goal or draft not found.',
  })
  expect(mocks.open).not.toHaveBeenCalled()
})
it('does not open a draft by skipping a started assessment', async () => {
  const goalId = '00000000-0000-4000-8000-000000000102'
  mocks.skipAssessment.mockRejectedValueOnce(new AssessmentPendingError())
  expect(await skipAssessmentAndOpenDraftAction({ goalId })).toMatchObject({
    success: false,
    error: expect.stringContaining('Complete your easy assessment'),
  })
  expect(mocks.cancelAssessment).not.toHaveBeenCalled()
  expect(mocks.open).not.toHaveBeenCalled()
})
it('explains how to recover an unresolved assessment cancellation', async () => {
  mocks.open.mockRejectedValueOnce(new AssessmentCancellationPendingError())
  expect(await openWizardDraftAction({ goalId: '00000000-0000-4000-8000-000000000102' })).toEqual({
    success: false,
    error: expect.stringContaining('Return to the assessment and retry'),
  })
})
it.each([
  {
    label: 'heart-rate targets',
    workout: {
      ...definitionFixture,
      steps: [
        {
          type: 'step',
          termination: { type: 'time', durationSeconds: 1800 },
          target: { type: 'heartRate', minBpm: 130, maxBpm: 140 },
        },
      ],
    },
    expected: 'Absolute BPM is not supported',
  },
  {
    label: 'unsupported sports',
    workout: { ...definitionFixture, sport: 'CYCLING' },
    expected: 'Only RUNNING workouts are supported',
  },
  {
    label: 'untrusted step cues',
    workout: {
      ...definitionFixture,
      steps: [
        {
          type: 'step',
          name: 'PRIVATE-HEALTH-REPORT 999s',
          termination: { type: 'time', durationSeconds: 1800 },
          target: { type: 'free' },
        },
      ],
    },
    expected: 'Use a step name containing only letters/spaces',
  },
] satisfies { label: string; workout: WorkoutDefinition; expected: string }[])(
  'explains $label without claiming that local approval failed or exposing input',
  async ({ workout, expected }) => {
    mocks.send.mockImplementationOnce(async () =>
      mapWorkoutToIntervals({
        workout,
        schedule: { localDate: '2090-01-05', timeZone: 'UTC' },
        externalId: 'running-coach:synthetic',
      }),
    )
    const result = await sendRevisionPublicationAction({ confirm: true })
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(expected) })
    expect(result).toMatchObject({
      error: expect.stringContaining('Your saved local version is preserved'),
    })
    expect(result).toMatchObject({
      error: expect.stringContaining('Update and save a compatible workout'),
    })
    expect(JSON.stringify(result)).not.toContain('The plan could not be saved')
    expect(JSON.stringify(result)).not.toContain('Please try again')
    expect(JSON.stringify(result)).not.toContain('PRIVATE-HEALTH-REPORT')
    expect(mocks.approve).not.toHaveBeenCalled()
    expect(mocks.revalidate).not.toHaveBeenCalled()
  },
)
it('opens only the selected owned plan at its expected approved revision', async () => {
  const input = {
    goalId: '00000000-0000-4000-8000-000000000102',
    planId: '00000000-0000-4000-8000-000000000300',
    expectedRevisionId: '00000000-0000-4000-8000-000000000301',
  }
  await openRefreshDraftAction(input)
  expect(mocks.open).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000001' }),
    { goalId: input.goalId },
    { planId: input.planId, expectedRevisionId: input.expectedRevisionId },
  )
  mocks.open.mockClear()
  expect((await openRefreshDraftAction({ ...input, userId: 'forged' })).success).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
})
it('opens an initial draft and derives the owner from the session', async () => {
  await openWizardDraftAction({ goalId: '00000000-0000-4000-8000-000000000102' })
  expect(mocks.open).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000001' }),
    { goalId: '00000000-0000-4000-8000-000000000102' },
    { initialOnly: true, preventDuplicate: true },
  )
})

it('allows another plan only on explicit choice and rejects forged owner fields', async () => {
  const goalId = '00000000-0000-4000-8000-000000000102'
  await openWizardDraftAction({ goalId, createNewPlan: true })
  expect(mocks.open).toHaveBeenCalledWith(
    expect.objectContaining({ userId: '00000000-0000-4000-8000-000000000001' }),
    { goalId },
    { initialOnly: true, preventDuplicate: false },
  )
  mocks.open.mockClear()
  expect((await openWizardDraftAction({ goalId, userId: 'forged' })).success).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
})
it('reopens exactly the selected draft instead of choosing the latest draft or creating one', async () => {
  const goalId = '00000000-0000-4000-8000-000000000102'
  const draftId = '00000000-0000-4000-8000-000000000103'
  const planId = '00000000-0000-4000-8000-000000000300'
  const expectedRevisionId = '00000000-0000-4000-8000-000000000301'
  mocks.resume.mockResolvedValue({ setup: { draftId, version: 9 } })
  expect(await openWizardDraftAction({ draftId, goalId })).toEqual({
    success: true,
    value: { draftId, version: 9 },
  })
  expect(mocks.resume).toHaveBeenLastCalledWith(
    { userId: '00000000-0000-4000-8000-000000000001' },
    { draftId, goalId, planId: null, expectedRevisionId: null },
  )
  await openRefreshDraftAction({ draftId, goalId, planId, expectedRevisionId })
  expect(mocks.resume).toHaveBeenLastCalledWith(
    { userId: '00000000-0000-4000-8000-000000000001' },
    { draftId, goalId, planId, expectedRevisionId },
  )
  expect(mocks.open).not.toHaveBeenCalled()
  mocks.resume.mockClear()
  mocks.user.mockResolvedValue(null)
  expect((await openWizardDraftAction({ draftId, goalId })).success).toBe(false)
  expect(
    (await openRefreshDraftAction({ draftId, goalId, planId, expectedRevisionId })).success,
  ).toBe(false)
  expect(mocks.resume).not.toHaveBeenCalled()
})
it('revalidates the dashboard and plan surfaces only after successful local approval', async () => {
  mocks.approve.mockResolvedValue({
    approved: false,
    validation: { valid: false, errors: [], repairPrompt: null },
  })
  await approveWizardPlanAction({}, '{}')
  expect(mocks.revalidate).not.toHaveBeenCalled()
  mocks.approve.mockResolvedValue({ approved: true, planId: 'plan', revisionNumber: 1 })
  await approveWizardPlanAction({ approve: true }, '{}')
  expect(mocks.revalidate.mock.calls).toEqual([
    ['/'],
    ['/calendar'],
    ['/training'],
    ['/plans'],
    ['/training/plan/plan'],
  ])
})
it('rejects non-text uploads and does not leak infrastructure errors', async () => {
  expect((await approveWizardPlanAction({}, {})).success).toBe(false)
  expect(mocks.approve).not.toHaveBeenCalled()
  mocks.approve.mockRejectedValue(new Error('PRIVATE-DB-SECRET'))
  expect(JSON.stringify(await approveWizardPlanAction({}, '{}'))).not.toContain('PRIVATE')
})

it('returns only safe settings confirmation metadata for an explicit Publish', async () => {
  const { IntervalsPaceConsentRequiredError } = await import('@/server/intervals/pace-consent')
  const confirmation = {
    token: 'a'.repeat(64),
    expiresAt: 1900000000000,
    fields: ['threshold_pace' as const],
  }
  mocks.send.mockRejectedValueOnce(new IntervalsPaceConsentRequiredError(confirmation))
  const result = await sendRevisionPublicationAction({ confirm: true })
  expect(result).toMatchObject({ success: false, paceConfirmation: confirmation })
  expect(JSON.stringify(result)).not.toContain('nonce')
})
