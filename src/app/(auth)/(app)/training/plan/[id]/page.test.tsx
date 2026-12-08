import { beforeEach, expect, it, vi } from 'vitest'
const { user, plan, revision, versions, assessment } = vi.hoisted(() => ({
  user: vi.fn(),
  plan: vi.fn(),
  revision: vi.fn(),
  versions: vi.fn(),
  assessment: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/app/(auth)/(app)/access', () => ({ getAppUser: user }))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
vi.mock('@/server/plans/revisions', () => ({
  getTrainingPlan: plan,
  getPlanRevision: revision,
  listPlanRevisions: versions,
}))
vi.mock('@/server/plans/assessment/service', () => ({ getPlanAssessment: assessment }))
vi.mock('@/server/athlete/profile', () => ({ getMeasurementSystem: async () => 'METRIC' }))
import Page from './page'
import { assessmentFixture } from '../assessment/assessment.fixtures'
import { contentFixture, constraintsFixture } from '@/server/plans/fixtures'
import { AccountUnavailable } from '../../../account-unavailable'
beforeEach(() => {
  vi.clearAllMocks()
  user.mockResolvedValue({ id: 'verified-owner', role: 'USER' })
  plan.mockResolvedValue({
    id: assessmentFixture.planId,
    currentRevisionId: assessmentFixture.revisionId,
    status: 'ACTIVE',
    goal: { archived: false },
  })
  const content = contentFixture()
  revision.mockResolvedValue({
    id: assessmentFixture.revisionId,
    revisionNumber: 1,
    approvedAt: new Date(),
    snapshot: {
      schemaVersion: 1,
      goal: { name: 'Synthetic' },
      constraints: constraintsFixture,
      macroPlan: content.macroPlan,
      detailWindow: content.detailWindow,
      initialAssessment: {
        policyVersion: 'initial-assessment-v1',
        selection: 'included',
        workoutId: assessmentFixture.workoutId,
      },
    },
    workouts: [],
  })
  versions.mockResolvedValue([{ id: assessmentFixture.revisionId, revisionNumber: 1 }])
  assessment.mockResolvedValue(assessmentFixture)
})
const params = Promise.resolve({ id: assessmentFixture.planId })
it('shows the assessment composition for a saved snapshot without reparsing a strict schema over download metadata', async () => {
  const result = await Page({ params, searchParams: Promise.resolve({}) })
  expect(result.props.children.props.assessment.props.data).toEqual(assessmentFixture)
  expect(assessment).toHaveBeenCalledWith(
    { userId: 'verified-owner' },
    assessmentFixture.planId,
    expect.any(Date),
    assessmentFixture.revisionId,
  )
})
it('passes the selected historical revision to the owner-scoped result reader', async () => {
  const oldId = '00000000-0000-4000-8000-000000000099'
  revision.mockResolvedValueOnce({ ...(await revision()), id: oldId })
  await Page({ params, searchParams: Promise.resolve({ revisionId: oldId }) })
  expect(assessment).toHaveBeenCalledWith(
    { userId: 'verified-owner' },
    assessmentFixture.planId,
    expect.any(Date),
    oldId,
  )
})
it('does not read private assessment data for anonymous or inaccessible plan routes', async () => {
  user.mockResolvedValueOnce(null)
  expect((await Page({ params, searchParams: Promise.resolve({}) })).type).toBe(AccountUnavailable)
  expect(assessment).not.toHaveBeenCalled()
  plan.mockRejectedValueOnce(new Error('not found'))
  await Page({ params, searchParams: Promise.resolve({}) })
  expect(assessment).not.toHaveBeenCalled()
})
