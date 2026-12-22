import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
vi.mock('@/server/goals/feasibility', async (original) => {
  const actual = await original<typeof import('@/server/goals/feasibility')>()
  const { unknownFeasibilityContext: context } = await import('@/lib/goal-feasibility.fixtures')
  const { evaluateGoalFeasibility } = await import('@/lib/goal-feasibility')
  return {
    ...actual,
    assertGoalFeasible: vi.fn<typeof actual.assertGoalFeasible>(async (_owner, goal) => ({
      context,
      assessment: evaluateGoalFeasibility(goal, context),
    })),
  }
})
vi.mock('server-only', () => ({}))
vi.mock('../assessment/preplan-observation', async (original) => ({
  ...(await original<typeof import('../assessment/preplan-observation')>()),
  readPrePlanObservation: vi
    .fn()
    .mockResolvedValue({ durationSeconds: 60, startedAt: '2026-12-31T12:00:00.000Z' }),
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const { transact } = vi.hoisted(() => ({ transact: vi.fn() }))
vi.mock('../transaction', async (original) => ({
  ...(await original<typeof import('../transaction')>()),
  planTransaction: transact,
}))
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { openPlanExport } from './export'

const owner = getOwnerContext({ id: 'owner-a', role: 'USER', email: null })
const other = getOwnerContext({ id: 'owner-b', role: 'ADMIN', email: null })
const goalId = '00000000-0000-4000-8000-000000000001'
const tx = {
  $queryRaw: vi.fn(),
  trainingPlan: { findFirst: vi.fn() },
  goal: { findFirst: vi.fn() },
  athleteProfile: { findUnique: vi.fn() },
  goalAssessment: { findFirst: vi.fn() },
  planSetup: { findFirst: vi.fn(), update: vi.fn() },
  planDraft: { findFirst: vi.fn(), create: vi.fn() },
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T15:00:00Z'))
  transact.mockImplementation((fn) => fn(tx))
  tx.goal.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId
      ? {
          id: goalId,
          name: 'Synthetic goal',
          type: 'COMPLETION',
          distanceMeters: new Prisma.Decimal(5000),
          targetTimeSeconds: null,
          targetCount: null,
          measurementWindow: null,
          targetDate: null,
        }
      : null,
  )
  tx.athleteProfile.findUnique.mockResolvedValue(null)
  tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
    where.status?.in?.includes('READY_TO_PLAN') && where.status.in.length === 2
      ? { activityId: goalId, timezone: 'UTC' }
      : null,
  )
  tx.planDraft.findFirst.mockResolvedValue(null)
  tx.trainingPlan.findFirst.mockResolvedValue(null)
  tx.planDraft.create.mockImplementation(({ data }) => ({ ...data, id: goalId, version: 0 }))
})
afterEach(() => vi.useRealTimers())

it('requires an assessment before opening an initial draft with limited evidence', async () => {
  tx.goalAssessment.findFirst.mockResolvedValue(null)
  await expect(openPlanExport(owner, { goalId }, { initialOnly: true })).rejects.toThrow(
    /complete your easy assessment/i,
  )
})

it('stores a browser-derived timezone in the initial draft and uses its local Today', async () => {
  const setup = await openPlanExport(
    owner,
    { goalId, browserTimezone: 'Asia/Tokyo' },
    { initialOnly: true },
  )
  expect(setup.constraints.timezone).toBe('Asia/Tokyo')
  expect(setup.today).toBe('2027-01-01')
  const stored = { ...tx.planDraft.create.mock.calls[0][0].data, id: goalId, version: 0 }
  tx.planDraft.findFirst.mockResolvedValue(stored)
  const reopened = await openPlanExport(
    owner,
    { goalId, browserTimezone: 'Pacific/Honolulu' },
    { initialOnly: true },
  )
  expect(reopened.constraints.timezone).toBe('Asia/Tokyo')
  expect(reopened.today).toBe('2027-01-01')
  expect(tx.planDraft.create).toHaveBeenCalledOnce()
})

it('respects explicit UTC rather than replacing it with the browser zone', async () => {
  tx.athleteProfile.findUnique.mockResolvedValue({ preferredTimezone: 'UTC' })
  const setup = await openPlanExport(
    owner,
    { goalId, browserTimezone: 'Asia/Tokyo' },
    { initialOnly: true },
  )
  expect(setup.constraints.timezone).toBe('UTC')
  expect(setup.today).toBe('2026-12-31')
})

it('rejects a different owner and invalid browser hints without creating a draft', async () => {
  await expect(
    openPlanExport(other, { goalId, browserTimezone: 'Asia/Tokyo' }, { initialOnly: true }),
  ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  await expect(
    openPlanExport(owner, { goalId, browserTimezone: 'invalid' }, { initialOnly: true }),
  ).rejects.toThrow()
  expect(tx.planDraft.create).not.toHaveBeenCalled()
})

it('prevents a second active plan even when the client requests a new plan', async () => {
  tx.trainingPlan.findFirst.mockResolvedValue({ id: 'existing' })
  await expect(
    openPlanExport(owner, { goalId }, { initialOnly: true, preventDuplicate: true }),
  ).rejects.toThrow('already have an active plan')
  expect(tx.trainingPlan.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        userId: owner.userId,
        OR: [
          { status: 'ACTIVE' },
          { status: 'CANCELED', remoteCleanupRequested: true, remoteCleanupFinishedAt: null },
        ],
      },
    }),
  )
  expect(tx.planDraft.create).not.toHaveBeenCalled()
  await expect(
    openPlanExport(owner, { goalId }, { initialOnly: true, preventDuplicate: false }),
  ).rejects.toThrow('already have an active plan')
  expect(tx.planDraft.create).not.toHaveBeenCalled()
})
