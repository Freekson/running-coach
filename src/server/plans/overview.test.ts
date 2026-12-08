import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('./automatic-completion', () => ({
  reconcileOwnerPlanCompletions: async () => {},
  reconcileOwnerPlanCompletionsInTransaction: async () => {},
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const db = vi.hoisted(() => ({
  workoutPublication: { findMany: vi.fn() },
  trainingPlan: { findMany: vi.fn() },
  planDraft: { findMany: vi.fn() },
}))
vi.mock('@/server/db/client', () => ({ getPrismaClient: async () => db }))
import { getOwnerContext, InvalidOwnerContextError } from '@/server/authorization/ownership'
import { getPlansOverview } from './overview'
import { constraintsFixture } from './fixtures'

const owner = getOwnerContext({ id: 'athlete', role: 'USER', email: null })
const admin = getOwnerContext({ id: 'different-admin', role: 'ADMIN', email: null })
const draft = {
  ...constraintsFixture,
  startDate: null,
  id: 'draft',
  goalId: 'goal',
  planId: null,
  baseRevisionId: null,
  goal: { name: 'Synthetic goal', archived: false },
  plan: null,
  state: 'DRAFT',
  version: 2,
  content: null,
}
beforeEach(() => {
  vi.clearAllMocks()
  db.workoutPublication.findMany.mockResolvedValue([])
  db.trainingPlan.findMany.mockResolvedValue([])
  db.planDraft.findMany.mockResolvedValue([])
})

it('validates the owner before reading and scopes both lists to the verified owner, including admins', async () => {
  await expect(getPlansOverview({ userId: 'forged' })).rejects.toBeInstanceOf(
    InvalidOwnerContextError,
  )
  expect(db.trainingPlan.findMany).not.toHaveBeenCalled()
  for (const who of [owner, admin]) {
    await getPlansOverview(who)
    expect(db.trainingPlan.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { userId: who.userId } }),
    )
    expect(db.planDraft.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { userId: who.userId, state: { not: 'APPROVED' } } }),
    )
  }
})
it('offers recovery without mutation for older, archived, or stale-base drafts', async () => {
  db.planDraft.findMany.mockResolvedValue([
    draft,
    { ...draft, id: 'older' },
    {
      ...draft,
      id: 'archived',
      goalId: 'archived-goal',
      goal: { name: 'Archived', archived: true },
    },
    {
      ...draft,
      id: 'stale',
      planId: 'plan',
      baseRevisionId: 'old',
      plan: { currentRevisionId: 'current', status: 'ACTIVE' },
    },
    {
      ...draft,
      id: 'refresh',
      planId: 'plan',
      baseRevisionId: 'current',
      plan: { currentRevisionId: 'current', status: 'ACTIVE' },
    },
  ])
  const result = await getPlansOverview(owner)
  expect(result.drafts.map((item) => item.resumable)).toEqual([true, false, false, false, true])
  expect(JSON.parse(result.drafts[1].recoveryJson)).toMatchObject({
    id: 'older',
    version: 2,
    constraints: { ...constraintsFixture, startDate: null },
  })
})
it('keeps approved plans visible when their saved schedule cannot be parsed', async () => {
  db.trainingPlan.findMany.mockResolvedValue([
    {
      id: 'plan',
      goalId: 'goal',
      goal: draft.goal,
      status: 'ACTIVE',
      currentRevisionId: 'revision',
      endedAt: null,
      remoteCleanupRequested: false,
      remoteCleanupFinishedAt: null,
      currentRevision: { revisionNumber: 3, snapshot: null, workouts: [] },
    },
  ])
  expect((await getPlansOverview(owner)).plans).toEqual([
    {
      id: 'plan',
      goalId: 'goal',
      goalName: draft.goal.name,
      archived: false,
      status: 'ACTIVE',
      endedAt: null,
      revisionId: 'revision',
      cleanup: 'kept',
      publication: 'unsent',
      nextSession: null,
      revisionNumber: 3,
      detailWindow: null,
    },
  ])
})
