import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('./automatic-completion', () => ({
  reconcileOwnerPlanCompletions: async () => {},
  reconcileOwnerPlanCompletionsInTransaction: async () => {},
}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const { transact, append } = vi.hoisted(() => ({ transact: vi.fn(), append: vi.fn() }))
vi.mock('./transaction', async (original) => ({
  ...(await original<typeof import('./transaction')>()),
  planTransaction: transact,
}))
vi.mock('./snapshots', () => ({ appendApprovedRevision: append }))
vi.mock('@/server/activity/visibility', () => ({
  activityReadScope: async () => ({ userId: 'owner-a' }),
}))
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { constraintsFixture, contentFixture, definitionFixture } from './fixtures'
import { CalendarEditError, getTrainingCalendar, rescheduleCalendarWorkout } from './calendar'
import { PlanConflictError } from './transaction'
import { skipCalendarWorkout } from './calendar-skip'

const owner = getOwnerContext({ id: 'owner-a', role: 'USER', email: null })
const other = getOwnerContext({ id: 'owner-b', role: 'ADMIN', email: null })
const ids = {
  planId: '00000000-0000-4000-8000-000000000001',
  revisionId: '00000000-0000-4000-8000-000000000002',
  workoutId: '00000000-0000-4000-8000-000000000003',
}
const tx = {
  trainingPlan: { findFirst: vi.fn(), findMany: vi.fn() },
  planRevision: { findFirst: vi.fn() },
  athleteProfile: { findUnique: vi.fn() },
  planDraft: { create: vi.fn() },
  planRevisionWorkout: { findMany: vi.fn() },
  activity: { findMany: vi.fn() },
  workoutPublication: { findMany: vi.fn(), findUnique: vi.fn() },
  goalAssessment: { findMany: vi.fn() },
}
const snapshot = {
  schemaVersion: 1,
  macroPlan: contentFixture().macroPlan,
  constraints: { ...constraintsFixture, startDate: '2026-03-01', timezone: 'America/New_York' },
  goal: {},
  detailWindow: { startDate: '2026-03-01', endDate: '2026-03-28' },
}
function revision() {
  return {
    id: ids.revisionId,
    snapshot,
    sourceDraft: { validatedGoalUpdatedAt: new Date('2026-02-01') },
    workouts: [
      {
        workoutId: ids.workoutId,
        scheduledDate: new Date('2026-03-09T00:00:00Z'),
        timezone: 'America/New_York',
        definition: definitionFixture,
        cancelled: false,
        workout: {
          completedAt: null as Date | null,
          lockedAt: null as Date | null,
          completedActivityId: null,
        },
      },
    ],
  }
}
const command = () => ({
  planId: ids.planId,
  expectedRevisionId: ids.revisionId,
  workoutId: ids.workoutId,
  scheduledDate: '2026-03-08',
  timezone: 'America/New_York',
  browserTimezone: 'Asia/Tokyo',
})
beforeEach(() => {
  vi.clearAllMocks()
  transact.mockImplementation((fn) => fn(tx))
  tx.trainingPlan.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId
      ? { status: 'ACTIVE', id: ids.planId, goalId: ids.planId, currentRevisionId: ids.revisionId }
      : null,
  )
  tx.planRevision.findFirst.mockImplementation(revision)
  tx.athleteProfile.findUnique.mockResolvedValue(null)
  tx.planDraft.create.mockResolvedValue({ id: 'source-draft' })
  append.mockResolvedValue({ id: 'next-revision' })
  tx.trainingPlan.findMany.mockResolvedValue([
    { status: 'ACTIVE', id: ids.planId, currentRevision: revision() },
  ])
  tx.activity.findMany.mockResolvedValue([])
  tx.planRevisionWorkout.findMany.mockResolvedValue([])
  tx.workoutPublication.findMany.mockResolvedValue([])
  tx.workoutPublication.findUnique.mockResolvedValue(null)
  tx.goalAssessment.findMany.mockResolvedValue([])
})

it('accepts athlete-local today across UTC midnight and saves the resolved zone without changing the snapshot', async () => {
  const before = structuredClone(snapshot)
  const result = await rescheduleCalendarWorkout(owner, command(), new Date('2026-03-07T16:30:00Z'))
  expect(result).toBe('next-revision')
  expect(append.mock.calls[0][2]).toMatchObject({
    snapshot: before,
    workouts: [
      {
        workoutId: ids.workoutId,
        scheduledDate: '2026-03-08',
        timezone: 'Asia/Tokyo',
        definition: definitionFixture,
      },
    ],
  })
  expect(snapshot).toEqual(before)
})

it.each(['profile', 'browser'] as const)(
  'keeps a move to Today planned and editable when the %s timezone is behind the saved session zone',
  async (source) => {
    const now = new Date('2026-03-08T07:01:00Z')
    if (source === 'profile')
      tx.athleteProfile.findUnique.mockResolvedValue({ preferredTimezone: 'Pacific/Honolulu' })
    const saved = revision()
    saved.workouts.push({ ...saved.workouts[0], workoutId: ids.planId })
    const before = structuredClone(saved)
    tx.planRevision.findFirst.mockResolvedValue(saved)
    await rescheduleCalendarWorkout(
      owner,
      {
        ...command(),
        scheduledDate: '2026-03-07',
        browserTimezone: source === 'profile' ? 'Asia/Tokyo' : 'Pacific/Honolulu',
      },
      now,
    )
    const moved = append.mock.calls[0][2].workouts[0]
    expect(moved).toMatchObject({ scheduledDate: '2026-03-07', timezone: 'Pacific/Honolulu' })
    expect(append.mock.calls[0][2].workouts[1]).toMatchObject({
      scheduledDate: '2026-03-09',
      timezone: 'America/New_York',
    })
    expect(saved).toEqual(before)
    const current = structuredClone(saved)
    current.workouts[0].scheduledDate = new Date(`${moved.scheduledDate}T00:00:00Z`)
    current.workouts[0].timezone = moved.timezone
    tx.trainingPlan.findMany.mockResolvedValue([
      { status: 'ACTIVE', id: ids.planId, currentRevision: current },
    ])
    const calendar = await getTrainingCalendar(
      owner,
      { date: '2026-03-07' },
      now,
      'Pacific/Honolulu',
    )
    expect(calendar.today).toBe('2026-03-07')
    expect(
      calendar.days.flatMap((d) => d.workouts).find((w) => w.id === ids.workoutId),
    ).toMatchObject({
      date: '2026-03-07',
      timezone: 'Pacific/Honolulu',
      status: 'planned',
      editable: true,
    })
    tx.planRevision.findFirst.mockResolvedValue(current)
    await expect(
      rescheduleCalendarWorkout(
        owner,
        { ...command(), scheduledDate: '2026-03-08', browserTimezone: 'Pacific/Honolulu' },
        now,
      ),
    ).resolves.toBe('next-revision')
  },
)

it('saves a same-date move when its resolved timezone changes and skips only a true no-op', async () => {
  const input = { ...command(), scheduledDate: '2026-03-09' }
  const now = new Date('2026-03-08T07:01:00Z')
  await expect(rescheduleCalendarWorkout(owner, input, now)).resolves.toBe('next-revision')
  expect(append.mock.calls[0][2].workouts[0].timezone).toBe('Asia/Tokyo')
  append.mockClear()
  tx.athleteProfile.findUnique.mockResolvedValue({ preferredTimezone: 'America/New_York' })
  await expect(rescheduleCalendarWorkout(owner, input, now)).resolves.toBe(ids.revisionId)
  expect(append).not.toHaveBeenCalled()
})

it('accepts local today after the DST jump and lets an unlocked current-day session move', async () => {
  await rescheduleCalendarWorkout(owner, command(), new Date('2026-03-08T07:01:00Z'))
  const current = revision()
  current.workouts[0].scheduledDate = new Date('2026-03-08T00:00:00Z')
  tx.planRevision.findFirst.mockResolvedValueOnce(current)
  await expect(
    rescheduleCalendarWorkout(
      owner,
      { ...command(), scheduledDate: '2026-03-10' },
      new Date('2026-03-08T07:01:00Z'),
    ),
  ).resolves.toBe('next-revision')
})

it.each(['completed', 'locked', 'cancelled', 'past'] as const)(
  'rejects %s source sessions before writing',
  async (state) => {
    const saved = revision()
    if (state === 'completed') saved.workouts[0].workout.completedAt = new Date()
    if (state === 'locked') saved.workouts[0].workout.lockedAt = new Date()
    if (state === 'cancelled') saved.workouts[0].cancelled = true
    if (state === 'past') saved.workouts[0].scheduledDate = new Date('2026-03-06T00:00:00Z')
    tx.planRevision.findFirst.mockResolvedValueOnce(saved)
    await expect(
      rescheduleCalendarWorkout(owner, command(), new Date('2026-03-08T07:01:00Z')),
    ).rejects.toBeInstanceOf(CalendarEditError)
    expect(append).not.toHaveBeenCalled()
    expect(tx.planDraft.create).not.toHaveBeenCalled()
  },
)

it('checks profile-local past dates, detail bounds, another owner and revision conflicts', async () => {
  tx.athleteProfile.findUnique.mockResolvedValue({ preferredTimezone: 'Asia/Tokyo' })
  await expect(
    rescheduleCalendarWorkout(
      owner,
      { ...command(), scheduledDate: '2026-03-07' },
      new Date('2026-03-07T16:00:00Z'),
    ),
  ).rejects.toThrow('today or a future')
  await expect(
    rescheduleCalendarWorkout(
      owner,
      { ...command(), scheduledDate: '2026-04-01' },
      new Date('2026-03-08T07:01:00Z'),
    ),
  ).rejects.toThrow('approved detail window')
  await expect(rescheduleCalendarWorkout(other, command())).rejects.toBeInstanceOf(
    OwnedResourceNotFoundError,
  )
  await expect(
    rescheduleCalendarWorkout(owner, { ...command(), expectedRevisionId: ids.workoutId }),
  ).rejects.toBeInstanceOf(PlanConflictError)
  expect(append).not.toHaveBeenCalled()
})

it('uses browser Today on reads, prefers a configured zone and never shifts saved date-only sessions', async () => {
  const now = new Date('2026-03-07T16:00:00Z')
  const browser = await getTrainingCalendar(owner, { date: '2026-03-09' }, now, 'Asia/Tokyo')
  expect(browser).toMatchObject({
    today: '2026-03-08',
    timezone: 'Asia/Tokyo',
    preferredTimezone: null,
  })
  tx.athleteProfile.findUnique.mockResolvedValue({ preferredTimezone: 'Pacific/Honolulu' })
  const preferred = await getTrainingCalendar(owner, { date: '2026-03-09' }, now, 'Asia/Tokyo')
  expect(preferred).toMatchObject({ today: '2026-03-07', timezone: 'Pacific/Honolulu' })
  const sessions = (data: typeof browser) =>
    data.days.flatMap((d) => d.workouts).map((w) => ({ date: w.date, timezone: w.timezone }))
  expect(sessions(browser)).toEqual(sessions(preferred))
  expect(sessions(preferred)).toEqual([{ date: '2026-03-09', timezone: 'America/New_York' }])
  expect(preferred.days.flatMap((d) => d.workouts)[0].definition).toEqual(definitionFixture)
})

it('skips one workout through a new immutable revision and exposes a distinct calendar status', async () => {
  const saved = revision()
  const before = structuredClone(saved)
  tx.planRevision.findFirst.mockResolvedValue(saved)
  const input = { planId: ids.planId, expectedRevisionId: ids.revisionId, workoutId: ids.workoutId }
  await expect(
    skipCalendarWorkout(owner, input, new Date('2026-03-08T12:00:00Z')),
  ).resolves.toMatchObject({ providerCancellationRequired: false })
  expect(saved).toEqual(before)
  const next = append.mock.calls[0][2]
  expect(next.snapshot.skippedWorkoutIds).toEqual([ids.workoutId])
  expect(next.workouts[0]).toMatchObject({
    workoutId: ids.workoutId,
    cancelled: true,
    scheduledDate: '2026-03-09',
    timezone: 'America/New_York',
    definition: definitionFixture,
  })
  const current = {
    ...saved,
    snapshot: next.snapshot,
    workouts: [{ ...saved.workouts[0], cancelled: true }],
  }
  tx.trainingPlan.findMany.mockResolvedValue([
    { status: 'ACTIVE', id: ids.planId, currentRevision: current },
  ])
  const calendar = await getTrainingCalendar(
    owner,
    { date: '2026-03-09' },
    new Date('2026-03-08T12:00:00Z'),
  )
  expect(calendar.days.flatMap((day) => day.workouts)[0]).toMatchObject({
    status: 'skipped',
    editable: false,
  })
})

it.each(['completed', 'locked', 'past', 'cancelled'] as const)(
  'rejects skipping a %s workout',
  async (state) => {
    const saved = revision()
    if (state === 'completed') saved.workouts[0].workout.completedAt = new Date()
    if (state === 'locked') saved.workouts[0].workout.lockedAt = new Date()
    if (state === 'past') saved.workouts[0].scheduledDate = new Date('2026-03-07')
    if (state === 'cancelled') saved.workouts[0].cancelled = true
    tx.planRevision.findFirst.mockResolvedValue(saved)
    await expect(
      skipCalendarWorkout(
        owner,
        { planId: ids.planId, expectedRevisionId: ids.revisionId, workoutId: ids.workoutId },
        new Date('2026-03-08T12:00:00Z'),
      ),
    ).rejects.toBeInstanceOf(CalendarEditError)
    expect(append).not.toHaveBeenCalled()
  },
)

it('keeps provider cancellation pending and blocks unresolved publication effects', async () => {
  const input = { planId: ids.planId, expectedRevisionId: ids.revisionId, workoutId: ids.workoutId }
  tx.workoutPublication.findUnique.mockResolvedValue({
    status: 'PUBLISHED',
    remoteEventId: 41,
    pendingWrite: null,
    leaseToken: null,
  })
  await expect(
    skipCalendarWorkout(owner, input, new Date('2026-03-08T12:00:00Z')),
  ).resolves.toMatchObject({ providerCancellationRequired: true })
  append.mockClear()
  tx.workoutPublication.findUnique.mockResolvedValue({
    status: 'UNCERTAIN',
    remoteEventId: 41,
    pendingWrite: {},
    leaseToken: null,
  })
  await expect(skipCalendarWorkout(owner, input, new Date('2026-03-08T12:00:00Z'))).rejects.toThrow(
    'Resolve the pending',
  )
  expect(append).not.toHaveBeenCalled()
  await expect(skipCalendarWorkout(other, input)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  await expect(
    skipCalendarWorkout(owner, { ...input, expectedRevisionId: ids.workoutId }),
  ).rejects.toBeInstanceOf(PlanConflictError)
})
