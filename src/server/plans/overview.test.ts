import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('./automatic-completion', () => ({
  reconcileOwnerPlanCompletions: async () => {},
  reconcileOwnerPlanCompletionsInTransaction: async () => {},
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  workoutPublication: { findMany: vi.fn() },
  trainingPlan: { findMany: vi.fn() },
  planDraft: { findMany: vi.fn() },
  goalAssessment: { findMany: vi.fn() },
  activity: { findFirst: vi.fn() },
  observation: vi.fn(),
}))
vi.mock('@/server/db/client', () => ({ getPrismaClient: async () => db }))
vi.mock('@/server/activity/visibility', () => ({
  activityReadScope: async (owner: { userId: string }) => ({ userId: owner.userId }),
}))
vi.mock('./assessment/preplan-observation', () => ({ readPrePlanObservation: db.observation }))
import { getOwnerContext, InvalidOwnerContextError } from '@/server/authorization/ownership'
import { getPlansOverview } from './overview'
import { constraintsFixture, definitionFixture } from './fixtures'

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
  db.$transaction.mockImplementation(async (operation) => operation(db))
  db.workoutPublication.findMany.mockResolvedValue([])
  db.trainingPlan.findMany.mockResolvedValue([])
  db.planDraft.findMany.mockResolvedValue([])
  db.goalAssessment.findMany.mockResolvedValue([])
  db.activity.findFirst.mockResolvedValue(null)
  db.observation.mockResolvedValue(null)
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
    expect(db.goalAssessment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: who.userId }) }),
    )
  }
})

it('shows the assessment stage with the matching resumable draft and owner-scoped activity', async () => {
  const base = {
    goalId: 'goal',
    goal: { name: 'Synthetic goal', type: 'COMPLETION' },
    timezone: 'UTC',
    scheduledDate: new Date('2026-12-15T00:00:00Z'),
    activityId: null,
  }
  db.planDraft.findMany.mockResolvedValue([draft, { ...draft, id: 'older' }])
  db.goalAssessment.findMany.mockResolvedValue(
    [
      { ...base, id: 'pending', status: 'PENDING' },
      { ...base, id: 'ready', goalId: 'ready-goal', status: 'READY_TO_PLAN', activityId: 'run' },
      {
        ...base,
        id: 'invalid',
        goalId: 'invalid-goal',
        status: 'READY_TO_PLAN',
        activityId: 'bad',
      },
      { ...base, id: 'failed', goalId: 'failed-goal', status: 'NO_DATA' },
    ].map(({ goalId, goal, ...item }) => ({ ...item, setup: { goalId, goal } })),
  )
  db.activity.findFirst.mockResolvedValue({ id: 'candidate' })
  db.observation.mockImplementation(async (_client, _owner, id: string) =>
    id === 'run' ? { durationSeconds: 600 } : null,
  )
  const result = await getPlansOverview(owner)
  expect(
    result.assessments.map(({ goalId, stage, draftId }) => ({ goalId, stage, draftId })),
  ).toEqual([
    { goalId: 'goal', stage: 'record', draftId: 'draft' },
    { goalId: 'ready-goal', stage: 'ready', draftId: null },
    { goalId: 'invalid-goal', stage: 'needs_attention', draftId: null },
    { goalId: 'failed-goal', stage: 'needs_attention', draftId: null },
  ])
  expect(db.activity.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ AND: expect.arrayContaining([{ userId: owner.userId }]) }),
    }),
  )
})

it('uses the saved workout definition and owner-scoped publication status for assessment details', async () => {
  const base = {
    status: 'PENDING',
    timezone: 'UTC',
    scheduledDate: new Date('2090-01-01T00:00:00Z'),
    activityId: null,
    definition: definitionFixture,
    setup: { goalId: 'goal', goal: { name: 'Goal', type: 'COMPLETION' } },
  }
  db.goalAssessment.findMany.mockResolvedValue([
    { ...base, id: 'sent' },
    { ...base, id: 'pending' },
    { ...base, id: 'failed' },
    { ...base, id: 'unknown', definition: null },
  ])
  db.workoutPublication.findMany.mockResolvedValue([
    { localWorkoutId: 'sent', status: 'SUCCESS', operation: 'CREATE' },
    { localWorkoutId: 'pending', status: 'RUNNING', operation: 'CREATE' },
    { localWorkoutId: 'failed', status: 'FAILED', operation: 'UPDATE' },
  ])
  const result = await getPlansOverview(owner)
  expect(
    result.assessments.map(({ durationSeconds, publication }) => ({
      durationSeconds,
      publication,
    })),
  ).toEqual([
    { durationSeconds: 1800, publication: 'published' },
    { durationSeconds: 1800, publication: 'pending' },
    { durationSeconds: 1800, publication: 'attention' },
    { durationSeconds: null, publication: 'not_published' },
  ])
  expect(db.workoutPublication.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ userId: owner.userId }) }),
  )
})

it('uses current completion outcomes for progress and the next workout', async () => {
  const workout = (id: string, completed: boolean, cancelled: boolean) => ({
    workoutId: id,
    scheduledDate: new Date('2090-01-05T00:00:00Z'),
    timezone: 'UTC',
    cancelled,
    definition: definitionFixture,
    workout: { completedAt: completed ? new Date('2090-01-05T01:00:00Z') : null },
  })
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
      currentRevision: {
        revisionNumber: 1,
        snapshot: null,
        workouts: [
          workout('done', true, false),
          {
            ...workout('next', true, false),
            workout: {
              completedAt: new Date('2090-01-05T01:00:00Z'),
              completionAt: null,
              completionFromActivity: true,
              completedActivityId: null,
            },
          },
          workout('cancelled', false, true),
        ],
      },
    },
  ])
  expect((await getPlansOverview(owner)).plans[0]).toMatchObject({
    progress: { completed: 1, total: 2 },
    nextSession: {
      id: 'next',
      name: 'Synthetic easy session',
      date: '2090-01-05',
      timezone: 'UTC',
      definition: definitionFixture,
    },
  })
})

it('uses each assessment timezone when deciding whether its date has passed', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-16T01:00:00Z'))
    const base = {
      status: 'PENDING',
      scheduledDate: new Date('2026-12-15T00:00:00Z'),
      activityId: null,
      goal: { name: 'Synthetic goal', type: 'COMPLETION' },
    }
    db.goalAssessment.findMany.mockResolvedValue(
      [
        { ...base, id: 'tokyo', goalId: 'tokyo', timezone: 'Asia/Tokyo' },
        { ...base, id: 'los-angeles', goalId: 'los-angeles', timezone: 'America/Los_Angeles' },
      ].map(({ goalId, goal, ...item }) => ({ ...item, setup: { goalId, goal } })),
    )
    const result = await getPlansOverview(owner)
    expect(result.assessments.map(({ goalId, datePassed }) => ({ goalId, datePassed }))).toEqual([
      { goalId: 'tokyo', datePassed: true },
      { goalId: 'los-angeles', datePassed: false },
    ])
  } finally {
    vi.useRealTimers()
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
      name: null,
      goalId: 'goal',
      goalName: draft.goal.name,
      goalType: undefined,
      archived: false,
      status: 'ACTIVE',
      endedAt: null,
      revisionId: 'revision',
      cleanup: 'kept',
      publication: 'unsent',
      nextSession: null,
      progress: null,
      revisionNumber: 3,
      detailWindow: null,
    },
  ])
})
