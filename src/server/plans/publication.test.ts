import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({
  client: vi.fn(),
  queue: vi.fn(),
  dispatch: vi.fn(),
  factory: vi.fn(),
}))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))
vi.mock('@/server/intervals/publication', () => ({
  createIntervalsPublicationService: mocks.factory.mockReturnValue({
    queue: mocks.queue,
    dispatch: mocks.dispatch,
  }),
}))
import { getOwnerContext, InvalidOwnerContextError } from '@/server/authorization/ownership'
import { Prisma } from '@prisma/client'
import { fixtureId, fixtureNow, initialResponseFixture } from './exchange/fixtures'
import {
  previewRevisionPublication,
  previewPrePlanAssessmentPublication,
  sendPrePlanAssessmentPublication,
  readRevisionPublicationHistory,
  cancelPrePlanAssessmentPublication,
  readApprovedPlanWorkout,
  sendRevisionPublication,
} from './publication'
import type { WorkoutDefinition } from '@/schemas/workout-definition.v1'
import {
  publicationPayloadHash,
  publicationPayloadSchema,
} from '@/server/intervals/publication-contract'

const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
const other = getOwnerContext({ id: fixtureId(901), role: 'ADMIN', email: null })
const input = { planId: fixtureId(300), expectedRevisionId: fixtureId(301) }
type PublicationTestWorkout = {
  workoutId: string
  definition: WorkoutDefinition
  scheduledDate: Date
  timezone: string
  cancelled: boolean
  workout: { completedAt: Date | null; lockedAt: Date | null }
}
const tx = {
  trainingPlan: { findFirst: vi.fn() },
  planRevisionWorkout: { findMany: vi.fn() },
  workoutPublication: { findMany: vi.fn() },
}
function uncertainReceipt(workout: {
  workoutId: string
  definition: WorkoutDefinition
  scheduledDate: Date
  timezone: string
}) {
  return {
    id: fixtureId(800),
    localWorkoutId: workout.workoutId,
    approvedRevisionId: fixtureId(299),
    publishRevision: 1,
    status: 'FAILED',
    operation: 'UPDATE',
    pendingWrite: { kind: 'UPSERT', token: fixtureId(801) },
    leaseToken: null,
    payload: {
      localWorkoutId: workout.workoutId,
      revisionId: fixtureId(299),
      approved: true,
      cancelled: false,
      locked: false,
      workout: workout.definition,
      schedule: {
        localDate: workout.scheduledDate.toISOString().slice(0, 10),
        timeZone: workout.timezone,
      },
    },
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(fixtureNow)
  mocks.client.mockResolvedValue({
    $transaction: (operation: (value: typeof tx) => unknown) => operation(tx),
  })
  tx.trainingPlan.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId
      ? { status: 'ACTIVE', id: input.planId, currentRevisionId: input.expectedRevisionId }
      : null,
  )
  const response = initialResponseFixture()
  if (response.mode !== 'initial') throw new Error('Wrong fixture')
  tx.planRevisionWorkout.findMany.mockResolvedValue(
    response.workouts.map((w) => ({
      ...w,
      scheduledDate: new Date(w.scheduledDate),
      timezone: 'Asia/Tokyo',
      cancelled: false,
      workout: { completedAt: null, lockedAt: null },
    })),
  )
  tx.workoutPublication.findMany.mockResolvedValue([])
  mocks.queue.mockResolvedValue({ id: fixtureId(800), publishRevision: 1, status: 'PENDING' })
  mocks.dispatch.mockResolvedValue({ id: fixtureId(800), publishRevision: 1, status: 'SUCCESS' })
})

it('requires a current owner-scoped review and passes a payload guard for assessment publication', async () => {
  const response = initialResponseFixture()
  if (response.mode !== 'initial') throw new Error('Wrong fixture')
  const assessment = {
    id: fixtureId(700),
    scheduledDate: new Date('2026-11-15'),
    timezone: 'Asia/Tokyo',
    definition: response.workouts[0].definition,
  }
  const client = {
    goalAssessment: {
      findFirst: vi.fn(({ where }) => (where.userId === owner.userId ? assessment : null)),
    },
    workoutPublication: { findUnique: vi.fn().mockResolvedValue(null) },
  }
  mocks.client.mockResolvedValue(client)
  const preview = await previewPrePlanAssessmentPublication(owner, { assessmentId: assessment.id })
  expect(preview.changes).toHaveLength(1)
  const command = {
    planId: assessment.id,
    expectedRevisionId: assessment.id,
    workoutId: assessment.id,
    reviewToken: preview.changes[0].reviewToken,
    confirm: true,
  }
  await expect(
    previewPrePlanAssessmentPublication(other, { assessmentId: assessment.id }),
  ).rejects.toThrow()
  await expect(
    previewPrePlanAssessmentPublication({ userId: owner.userId }, { assessmentId: assessment.id }),
  ).rejects.toBeInstanceOf(InvalidOwnerContextError)
  await expect(sendPrePlanAssessmentPublication(other, command)).rejects.toThrow()
  await expect(
    sendPrePlanAssessmentPublication(owner, { ...command, reviewToken: 'a'.repeat(64) }),
  ).rejects.toThrow()
  const originalDate = assessment.scheduledDate
  assessment.scheduledDate = new Date('2026-11-16')
  await expect(sendPrePlanAssessmentPublication(owner, command)).rejects.toThrow('changed')
  expect(mocks.queue).not.toHaveBeenCalled()
  assessment.scheduledDate = originalDate
  await sendPrePlanAssessmentPublication(owner, command)
  expect(mocks.queue).toHaveBeenCalledWith(
    owner,
    expect.objectContaining({ expectedPayloadHash: expect.stringMatching(/^[a-f0-9]{64}$/) }),
  )
})

it('offers reconciliation for an older superseded assessment without confirmed readback', async () => {
  const response = initialResponseFixture()
  if (response.mode !== 'initial') throw new Error('Wrong fixture')
  const assessment = {
    id: fixtureId(700),
    scheduledDate: new Date('2020-01-01'),
    timezone: 'UTC',
    definition: response.workouts[0].definition,
  }
  const payload = publicationPayloadSchema.parse({
    localWorkoutId: assessment.id,
    revisionId: assessment.id,
    approved: true,
    cancelled: false,
    locked: false,
    workout: assessment.definition,
    schedule: { localDate: '2020-01-01', timeZone: 'UTC' },
  })
  const receipt = {
    id: fixtureId(800),
    localWorkoutId: assessment.id,
    publishRevision: 1,
    status: 'FAILED',
    operation: 'CREATE',
    errorCode: 'OBSOLETE_INTENT',
    leaseExpiresAt: null,
    leaseToken: null,
    pendingWrite: null,
    lastConfirmedPayload: null,
    payload,
    payloadHash: publicationPayloadHash(payload),
  }
  mocks.client.mockResolvedValue({
    goalAssessment: {
      findFirst: vi.fn(({ where }) => (where.userId === owner.userId ? assessment : null)),
    },
    workoutPublication: { findUnique: vi.fn().mockResolvedValue(receipt) },
  })
  const preview = await previewPrePlanAssessmentPublication(owner, { assessmentId: assessment.id })
  expect(preview.changes[0]).toMatchObject({
    recovery: { publicationId: receipt.id, publishRevision: 1 },
    recoveryOnly: true,
  })
  await sendPrePlanAssessmentPublication(owner, {
    planId: assessment.id,
    expectedRevisionId: assessment.id,
    workoutId: assessment.id,
    reviewToken: preview.changes[0].reviewToken,
    confirm: true,
  })
  expect(mocks.dispatch).toHaveBeenCalledWith(owner, {
    publicationId: receipt.id,
    publishRevision: 1,
    reconcileOnly: true,
  })
  expect(mocks.queue).not.toHaveBeenCalled()
})

it('returns only owner-scoped current publication outcomes for saved revisions', async () => {
  const response = initialResponseFixture()
  if (response.mode !== 'initial') throw new Error('Wrong fixture')
  const workout = response.workouts[0]
  const client = {
    trainingPlan: {
      findFirst: vi.fn(({ where }) =>
        where.userId === owner.userId ? { id: input.planId } : null,
      ),
    },
    planRevision: {
      findFirst: vi.fn(({ where }) =>
        where.userId === owner.userId &&
        where.planId === input.planId &&
        where.id === input.expectedRevisionId
          ? { id: input.expectedRevisionId }
          : null,
      ),
    },
    planRevisionWorkout: {
      findMany: vi.fn().mockResolvedValue([
        {
          workoutId: workout.workoutId,
          definition: workout.definition,
          scheduledDate: new Date(workout.scheduledDate),
        },
      ]),
    },
    workoutPublication: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { localWorkoutId: workout.workoutId, status: 'SUCCESS', leaseExpiresAt: null },
        ]),
    },
  }
  mocks.client.mockResolvedValue(client)
  await expect(readRevisionPublicationHistory(other, input)).rejects.toThrow()
  await expect(
    readRevisionPublicationHistory(owner, { ...input, expectedRevisionId: fixtureId(999) }),
  ).rejects.toThrow()
  await expect(
    readRevisionPublicationHistory({ userId: owner.userId }, input),
  ).rejects.toBeInstanceOf(InvalidOwnerContextError)
  await expect(readRevisionPublicationHistory(owner, input)).resolves.toMatchObject([
    { workoutId: workout.workoutId, status: 'SUCCESS' },
  ])
  expect(client.workoutPublication.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ userId: owner.userId }) }),
  )
})

it('retries a failed assessment cancellation and rejects unresolved outcomes', async () => {
  const assessmentId = fixtureId(700)
  const prior = {
    id: fixtureId(800),
    publishRevision: 2,
    status: 'FAILED',
    pendingWrite: null,
    leaseToken: null,
  }
  const client = {
    goalAssessment: {
      findFirst: vi.fn(({ where }) =>
        where.userId === owner.userId ? { id: assessmentId } : null,
      ),
    },
    workoutPublication: { findUnique: vi.fn().mockResolvedValue(prior) },
  }
  mocks.client.mockResolvedValue(client)
  mocks.queue.mockResolvedValue({ id: prior.id, publishRevision: 3, status: 'PENDING' })
  mocks.dispatch
    .mockResolvedValueOnce({ status: 'FAILED' })
    .mockResolvedValueOnce({ status: 'SUCCESS', operation: 'CANCEL' })
  await expect(cancelPrePlanAssessmentPublication(other, assessmentId)).rejects.toThrow()
  await expect(cancelPrePlanAssessmentPublication(owner, assessmentId)).rejects.toMatchObject({
    code: 'RECOVERY_REQUIRED',
  })
  await expect(cancelPrePlanAssessmentPublication(owner, assessmentId)).resolves.toMatchObject({
    status: 'SUCCESS',
  })
  expect(mocks.queue).toHaveBeenCalledTimes(2)
})

it('does not queue a cancellation while an earlier assessment write remains uncertain', async () => {
  const assessmentId = fixtureId(700)
  mocks.client.mockResolvedValue({
    goalAssessment: { findFirst: vi.fn().mockResolvedValue({ id: assessmentId }) },
    workoutPublication: {
      findUnique: vi.fn().mockResolvedValue({
        id: fixtureId(800),
        publishRevision: 2,
        status: 'FAILED',
        pendingWrite: { kind: 'LEGACY' },
      }),
    },
  })
  mocks.dispatch.mockResolvedValue({ status: 'FAILED' })
  await expect(cancelPrePlanAssessmentPublication(owner, assessmentId)).rejects.toMatchObject({
    code: 'RECOVERY_REQUIRED',
  })
  expect(mocks.dispatch).toHaveBeenCalledWith(
    owner,
    expect.objectContaining({ reconcileOnly: true }),
  )
  expect(mocks.queue).not.toHaveBeenCalled()
})
afterEach(() => vi.useRealTimers())
it('reads a skipped pre-plan assessment as a cancellation tombstone', async () => {
  const response = initialResponseFixture()
  if (response.mode !== 'initial') throw new Error('Wrong fixture')
  const assessmentId = fixtureId(700)
  const assessmentTx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    goalAssessment: {
      findFirst: vi.fn().mockResolvedValue({
        id: assessmentId,
        userId: owner.userId,
        status: 'SKIPPED',
        scheduledDate: new Date('2026-11-15T00:00:00.000Z'),
        timezone: 'Asia/Tokyo',
        definition: response.workouts[0].definition,
      }),
    },
  } as unknown as Prisma.TransactionClient

  await expect(readApprovedPlanWorkout(assessmentTx, owner, assessmentId)).resolves.toMatchObject({
    localWorkoutId: assessmentId,
    cancelled: true,
    locked: false,
  })
})
it('previews owned approved future workouts without queuing, provider reads or dispatch', async () => {
  const result = await previewRevisionPublication(owner, input)
  expect(result.workouts[0]).toMatchObject({
    workoutId: result.changes[0].workoutId,
    status: null,
    cancelled: false,
    errorCode: null,
  })
  expect(result.changes[0]).toMatchObject({
    operation: 'CREATE',
    before: null,
    expectedPublishRevision: 0,
  })
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(tx.planRevisionWorkout.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { userId: owner.userId, planId: input.planId, revisionId: input.expectedRevisionId },
    }),
  )
  expect(tx.workoutPublication.findMany).toHaveBeenCalledWith({
    where: {
      userId: owner.userId,
      provider: 'INTERVALS',
      localWorkoutId: { in: result.workouts.map((workout) => workout.workoutId) },
    },
  })
})
it('previews and dispatches same-day assessment and ordinary workouts after explicit review', async () => {
  const rows: PublicationTestWorkout[] = await tx.planRevisionWorkout.findMany()
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fixtureNow)
  const sameDay = rows.map((row, index) => ({
    ...row,
    scheduledDate: new Date(`${today}T00:00:00.000Z`),
    definition: {
      ...row.definition,
      name: index === 0 ? 'Initial assessment easy run walk' : 'Easy run walk',
    },
  }))
  const ordinary = {
    ...sameDay[0],
    workoutId: fixtureId(202),
    definition: { ...sameDay[0].definition, name: 'Easy run walk' },
  }
  tx.planRevisionWorkout.findMany.mockResolvedValue([...sameDay, ordinary])

  const preview = await previewRevisionPublication(owner, input)
  expect(preview.changes).toHaveLength(2)
  expect(preview.changes.map((change) => change.after.definition.name)).toEqual([
    'Initial assessment easy run walk',
    'Easy run walk',
  ])
  expect(preview.workouts.map((workout) => workout.unavailableReason)).toEqual([null, null])

  const assessment = preview.changes[0]
  await sendRevisionPublication(owner, {
    ...input,
    workoutId: assessment.workoutId,
    reviewToken: assessment.reviewToken,
    confirm: true,
  })
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(owner, {
    localWorkoutId: assessment.workoutId,
    expectedRevisionId: input.expectedRevisionId,
    expectedPublishRevision: 0,
    expectedStatus: null,
  })
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(owner, {
    publicationId: fixtureId(800),
    publishRevision: 1,
  })
})
it('allows a same-day reschedule from a confirmed prior date', async () => {
  const rows = await tx.planRevisionWorkout.findMany()
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fixtureNow)
  const workout = { ...rows[0], scheduledDate: new Date(`${today}T00:00:00.000Z`) }
  const pending = uncertainReceipt(workout)
  const baseline = {
    ...pending.payload,
    schedule: { ...pending.payload.schedule, localDate: '2026-11-14' },
  }
  tx.planRevisionWorkout.findMany.mockResolvedValue([workout])
  tx.workoutPublication.findMany.mockResolvedValue([
    { ...pending, status: 'FAILED', pendingWrite: null, lastConfirmedPayload: baseline },
  ])

  const preview = await previewRevisionPublication(owner, input)
  expect(preview.changes[0]).toMatchObject({
    operation: 'RESCHEDULE',
    after: { scheduledDate: today },
  })
  expect(preview.workouts[0].unavailableReason).toBeNull()
  await sendRevisionPublication(owner, {
    ...input,
    workoutId: workout.workoutId,
    reviewToken: preview.changes[0].reviewToken,
    confirm: true,
  })
  expect(mocks.queue).toHaveBeenCalledWith(owner, {
    localWorkoutId: workout.workoutId,
    expectedRevisionId: input.expectedRevisionId,
    expectedPublishRevision: pending.publishRevision,
    expectedStatus: 'FAILED',
  })
})
it.each([
  ['Asia/Tokyo', '2026-11-14T15:30:00.000Z', '2026-11-15'],
  ['America/New_York', '2026-03-08T06:30:00.000Z', '2026-03-08'],
  ['America/New_York', '2026-11-01T05:30:00.000Z', '2026-11-01'],
] as const)(
  'uses the scheduled athlete-local date for same-day eligibility in %s at %s',
  async (timezone, instant, localDate) => {
    vi.setSystemTime(new Date(instant))
    const rows = await tx.planRevisionWorkout.findMany()
    tx.planRevisionWorkout.findMany.mockResolvedValue([
      { ...rows[0], scheduledDate: new Date(`${localDate}T00:00:00.000Z`), timezone },
    ])

    const preview = await previewRevisionPublication(owner, input)
    expect(preview.changes).toHaveLength(1)
    expect(preview.changes[0].after.scheduledDate).toBe(localDate)
    expect(preview.workouts[0].unavailableReason).toBeNull()
    await sendRevisionPublication(owner, {
      ...input,
      workoutId: preview.changes[0].workoutId,
      reviewToken: preview.changes[0].reviewToken,
      confirm: true,
    })
    expect(mocks.queue).toHaveBeenCalledOnce()
    expect(mocks.dispatch).toHaveBeenCalledOnce()
  },
)
it('keeps tomorrow available for an ordinary approved workout', async () => {
  const rows = await tx.planRevisionWorkout.findMany()
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fixtureNow)
  const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10)
  tx.planRevisionWorkout.findMany.mockResolvedValue([
    { ...rows[0], scheduledDate: new Date(`${tomorrow}T00:00:00.000Z`) },
  ])

  const preview = await previewRevisionPublication(owner, input)
  expect(preview.changes).toHaveLength(1)
  expect(preview.workouts[0].unavailableReason).toBeNull()
})
it('keeps terminal plans out of publication preview', async () => {
  tx.trainingPlan.findFirst.mockResolvedValue({
    status: 'CANCELED',
    id: input.planId,
    currentRevisionId: input.expectedRevisionId,
  })
  await expect(previewRevisionPublication(owner, input)).rejects.toThrow('plan has ended')
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})
it('retains saved publication statuses after settled workouts leave the pending list', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const receipt = uncertainReceipt(workout)
  tx.workoutPublication.findMany.mockResolvedValue([
    {
      ...receipt,
      status: 'SUCCESS',
      pendingWrite: null,
      errorCode: null,
      remoteAthleteId: 'private-provider-binding',
    },
  ])
  const result = await previewRevisionPublication(owner, input)
  expect(result.changes.some((change) => change.workoutId === workout.workoutId)).toBe(false)
  expect(result.workouts.find((entry) => entry.workoutId === workout.workoutId)).toMatchObject({
    name: workout.definition.name,
    status: 'SUCCESS',
    fromEarlierRevision: true,
  })
  expect(JSON.stringify(result)).not.toContain('private-provider-binding')
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})
it.each(['PENDING', 'FAILED', 'RUNNING'] as const)(
  'restores %s receipts without dispatching and presents expired leases as uncertain',
  async (status) => {
    const workout = (await tx.planRevisionWorkout.findMany())[0]
    tx.workoutPublication.findMany.mockResolvedValue([
      {
        ...uncertainReceipt(workout),
        status,
        pendingWrite: null,
        leaseToken: status === 'RUNNING' ? fixtureId(802) : null,
        leaseExpiresAt: status === 'RUNNING' ? new Date(fixtureNow.getTime() - 1) : null,
        errorCode: status === 'FAILED' ? 'PERMISSION_REQUIRED' : null,
      },
    ])
    const result = await previewRevisionPublication(owner, input)
    const expected = status === 'RUNNING' ? 'FAILED' : status
    expect(result.workouts[0]).toMatchObject({ status: expected })
    expect(result.changes[0]).toMatchObject({ status: expected })
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(mocks.dispatch).not.toHaveBeenCalled()
  },
)
it('shows the last confirmed schedule after a reschedule intent fails instead of comparing the intent with itself', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const pending = uncertainReceipt(workout)
  const baseline = {
    ...pending.payload,
    schedule: { ...pending.payload.schedule, localDate: '2026-11-16' },
  }
  const intent = { ...pending.payload, revisionId: input.expectedRevisionId }
  tx.workoutPublication.findMany.mockResolvedValue([
    {
      ...pending,
      status: 'FAILED',
      operation: 'RESCHEDULE',
      pendingWrite: null,
      payload: intent,
      lastConfirmedPayload: baseline,
    },
  ])
  const result = await previewRevisionPublication(owner, input)
  expect(result.changes[0]).toMatchObject({
    operation: 'RESCHEDULE',
    kind: 'changed',
    baselineStatus: 'confirmed',
    remoteStateUncertain: false,
    before: { scheduledDate: '2026-11-16' },
    after: { scheduledDate: workout.scheduledDate.toISOString().slice(0, 10) },
  })
  expect(result.changes[0].before?.scheduledDate).not.toBe(result.changes[0].after.scheduledDate)
  tx.workoutPublication.findMany.mockResolvedValue([
    { ...pending, payload: intent, operation: 'RESCHEDULE', lastConfirmedPayload: baseline },
  ])
  const uncertain = await previewRevisionPublication(owner, input)
  expect(uncertain.changes[0]).toMatchObject({
    operation: 'RESCHEDULE',
    before: { scheduledDate: '2026-11-16' },
    remoteStateUncertain: true,
    baselineStatus: 'confirmed',
  })
})
it('exposes an unknown legacy baseline explicitly and preserves the original retry operation', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const pending = uncertainReceipt(workout)
  tx.workoutPublication.findMany.mockResolvedValue([
    {
      ...pending,
      operation: 'RESCHEDULE',
      payload: { ...pending.payload, revisionId: input.expectedRevisionId },
      lastConfirmedPayload: null,
    },
  ])
  const preview = await previewRevisionPublication(owner, input)
  expect(preview.changes[0]).toMatchObject({
    before: null,
    kind: 'changed',
    operation: 'RESCHEDULE',
    baselineStatus: 'unknown',
    remoteStateUncertain: true,
  })
})
it('queues and dispatches only the exact change after separate explicit confirmation', async () => {
  const preview = await previewRevisionPublication(owner, input)
  const change = preview.changes[0]
  const command = { ...input, workoutId: change.workoutId, reviewToken: change.reviewToken }
  await expect(sendRevisionPublication(owner, command)).rejects.toThrow()
  expect(mocks.queue).not.toHaveBeenCalled()
  await sendRevisionPublication(owner, { ...command, confirm: true })
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(owner, {
    localWorkoutId: change.workoutId,
    expectedRevisionId: input.expectedRevisionId,
    expectedPublishRevision: 0,
    expectedStatus: null,
  })
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(owner, {
    publicationId: fixtureId(800),
    publishRevision: 1,
  })
})
it('rejects foreign, forged, stale and tampered reviews before any outbox effects', async () => {
  const preview = await previewRevisionPublication(owner, input)
  const command = {
    ...input,
    workoutId: preview.changes[0].workoutId,
    reviewToken: preview.changes[0].reviewToken,
    confirm: true,
  }
  await expect(sendRevisionPublication(other, command)).rejects.toThrow()
  await expect(sendRevisionPublication({ userId: owner.userId }, command)).rejects.toBeInstanceOf(
    InvalidOwnerContextError,
  )
  await expect(
    sendRevisionPublication(owner, { ...command, reviewToken: '0'.repeat(64) }),
  ).rejects.toThrow('changed')
  tx.trainingPlan.findFirst.mockResolvedValue({
    status: 'ACTIVE',
    id: input.planId,
    currentRevisionId: fixtureId(999),
  })
  await expect(sendRevisionPublication(owner, command)).rejects.toThrow('changed')
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})
it('blocks a reviewed workout that became completed or locked before confirmation', async () => {
  const preview = await previewRevisionPublication(owner, input)
  const rows = await tx.planRevisionWorkout.findMany()
  rows[0].workout.lockedAt = fixtureNow
  await expect(
    sendRevisionPublication(owner, {
      ...input,
      workoutId: preview.changes[0].workoutId,
      reviewToken: preview.changes[0].reviewToken,
      confirm: true,
    }),
  ).rejects.toThrow('changed')
  expect(mocks.queue).not.toHaveBeenCalled()
})
it('reconciles an uncertain earlier intent before queuing changes from a newer revision', async () => {
  const rows = await tx.planRevisionWorkout.findMany()
  const workout = rows[0]
  tx.workoutPublication.findMany.mockResolvedValue([uncertainReceipt(workout)])
  const preview = await previewRevisionPublication(owner, input)
  const change = preview.changes[0]
  expect(change.recovery).toEqual({ publicationId: fixtureId(800), publishRevision: 1 })
  mocks.dispatch.mockResolvedValue({ id: fixtureId(800), status: 'FAILED' })
  expect(
    await sendRevisionPublication(owner, {
      ...input,
      workoutId: change.workoutId,
      reviewToken: change.reviewToken,
      confirm: true,
    }),
  ).toMatchObject({ status: 'FAILED' })
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(owner, {
    ...change.recovery,
    reconcileOnly: true,
  })
})
it('offers readback before retrying a matching but unverified superseded plan workout', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const payload = publicationPayloadSchema.parse({
    localWorkoutId: workout.workoutId,
    revisionId: input.expectedRevisionId,
    approved: true,
    cancelled: false,
    locked: false,
    workout: workout.definition,
    schedule: {
      localDate: workout.scheduledDate.toISOString().slice(0, 10),
      timeZone: workout.timezone,
    },
  })
  const receipt = {
    ...uncertainReceipt(workout),
    approvedRevisionId: input.expectedRevisionId,
    status: 'FAILED',
    errorCode: 'OBSOLETE_INTENT',
    pendingWrite: null,
    leaseExpiresAt: null,
    lastConfirmedPayload: null,
    payload,
    payloadHash: publicationPayloadHash(payload),
  }
  tx.workoutPublication.findMany.mockResolvedValue([receipt])
  const preview = await previewRevisionPublication(owner, input)
  const change = preview.changes.find((entry) => entry.workoutId === workout.workoutId)!
  expect(change.recovery).toEqual({ publicationId: receipt.id, publishRevision: 1 })
  await sendRevisionPublication(owner, {
    ...input,
    workoutId: change.workoutId,
    reviewToken: change.reviewToken,
    confirm: true,
  })
  expect(mocks.dispatch).toHaveBeenCalledWith(owner, { ...change.recovery, reconcileOnly: true })
  expect(mocks.queue).not.toHaveBeenCalled()
})
it('offers a fresh publish when the matching superseded plan workout was confirmed absent', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const payload = publicationPayloadSchema.parse({
    localWorkoutId: workout.workoutId,
    revisionId: input.expectedRevisionId,
    approved: true,
    cancelled: false,
    locked: false,
    workout: workout.definition,
    schedule: {
      localDate: workout.scheduledDate.toISOString().slice(0, 10),
      timeZone: workout.timezone,
    },
  })
  tx.workoutPublication.findMany.mockResolvedValue([
    {
      ...uncertainReceipt(workout),
      approvedRevisionId: input.expectedRevisionId,
      status: 'FAILED',
      errorCode: 'OBSOLETE_INTENT',
      pendingWrite: null,
      leaseExpiresAt: null,
      lastConfirmedPayload: { ...payload, cancelled: true },
      payload,
      payloadHash: publicationPayloadHash(payload),
    },
  ])
  const preview = await previewRevisionPublication(owner, input)
  const change = preview.changes.find((entry) => entry.workoutId === workout.workoutId)!
  expect(change).toMatchObject({ operation: 'CREATE', remoteStateUncertain: false })
  expect(change.recovery).toBeUndefined()
  mocks.queue.mockResolvedValueOnce({ id: fixtureId(800), publishRevision: 2, status: 'PENDING' })
  await sendRevisionPublication(owner, {
    ...input,
    workoutId: change.workoutId,
    reviewToken: change.reviewToken,
    confirm: true,
  })
  expect(mocks.queue).toHaveBeenCalledWith(
    owner,
    expect.objectContaining({ expectedStatus: 'FAILED', expectedPublishRevision: 1 }),
  )
  expect(mocks.dispatch).toHaveBeenCalledWith(owner, {
    publicationId: fixtureId(800),
    publishRevision: 2,
  })
})
it.each(['locked', 'completed', 'past'] as const)(
  'keeps uncertain %s workouts recoverable without queuing new prescriptions',
  async (protection) => {
    const rows = await tx.planRevisionWorkout.findMany()
    const workout = rows[0]
    const receipt = uncertainReceipt(workout)
    tx.workoutPublication.findMany.mockResolvedValue([receipt])
    if (protection === 'locked') workout.workout.lockedAt = fixtureNow
    else if (protection === 'completed') workout.workout.completedAt = fixtureNow
    else workout.scheduledDate = new Date('2026-11-14')
    const preview = await previewRevisionPublication(owner, input)
    const change = preview.changes.find((entry) => entry.workoutId === workout.workoutId)!
    expect(change).toMatchObject({
      recoveryOnly: true,
      recovery: { publicationId: receipt.id, publishRevision: 1 },
    })
    mocks.dispatch.mockResolvedValue({ id: receipt.id, status: 'FAILED' })
    await expect(
      sendRevisionPublication(other, {
        ...input,
        workoutId: change.workoutId,
        reviewToken: change.reviewToken,
        confirm: true,
      }),
    ).rejects.toThrow()
    await sendRevisionPublication(owner, {
      ...input,
      workoutId: change.workoutId,
      reviewToken: change.reviewToken,
      confirm: true,
    })
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(owner, {
      ...change.recovery,
      reconcileOnly: true,
    })
    tx.workoutPublication.findMany.mockResolvedValue([
      { ...receipt, status: 'FAILED', pendingWrite: null },
    ])
    expect(
      (await previewRevisionPublication(owner, input)).changes.some(
        (entry) => entry.workoutId === change.workoutId,
      ),
    ).toBe(false)
  },
)

it('permits explicit cancellation today and eligible ordinary publication while protecting completion and locks', async () => {
  const workout = (await tx.planRevisionWorkout.findMany())[0]
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fixtureNow)
  const current = { ...workout, scheduledDate: new Date(`${date}T00:00:00Z`), cancelled: true }
  const receipt = {
    ...uncertainReceipt(current),
    status: 'SUCCESS',
    pendingWrite: null,
    leaseToken: null,
  }
  tx.planRevisionWorkout.findMany.mockResolvedValue([current])
  tx.workoutPublication.findMany.mockResolvedValue([receipt])
  const cancellation = await previewRevisionPublication(owner, input)
  expect(cancellation.changes[0]).toMatchObject({ operation: 'CANCEL' })
  tx.planRevisionWorkout.findMany.mockResolvedValue([{ ...current, cancelled: false }])
  tx.workoutPublication.findMany.mockResolvedValue([])
  const sameDay = await previewRevisionPublication(owner, input)
  expect(sameDay.changes[0]).toMatchObject({ operation: 'CREATE' })
  expect(sameDay.workouts[0].unavailableReason).toBeNull()
  tx.planRevisionWorkout.findMany.mockResolvedValue([
    { ...current, cancelled: false, workout: { completedAt: fixtureNow, lockedAt: null } },
  ])
  const completed = await previewRevisionPublication(owner, input)
  expect(completed.changes).toEqual([])
  expect(completed.workouts[0].unavailableReason).toBe('COMPLETED')
  tx.planRevisionWorkout.findMany.mockResolvedValue([
    { ...current, cancelled: false, workout: { completedAt: null, lockedAt: fixtureNow } },
  ])
  const locked = await previewRevisionPublication(owner, input)
  expect(locked.changes).toEqual([])
  expect(locked.workouts[0].unavailableReason).toBe('LOCKED')
  expect(mocks.dispatch).not.toHaveBeenCalled()
})

it.each(['SUCCESS', 'FAILED'])(
  'keeps a %s cancellation review actionable across local midnight and later retries',
  async (status) => {
    const workout = (await tx.planRevisionWorkout.findMany())[0]
    const current = {
      ...workout,
      scheduledDate: new Date('2026-11-15T00:00:00Z'),
      cancelled: true,
    }
    const receipt = {
      ...uncertainReceipt(current),
      status,
      pendingWrite: null,
      leaseToken: null,
    }
    tx.planRevisionWorkout.findMany.mockResolvedValue([current])
    tx.workoutPublication.findMany.mockResolvedValue([receipt])
    vi.setSystemTime(new Date('2026-11-15T14:59:00Z'))
    const before = (await previewRevisionPublication(owner, input)).changes[0]
    expect(before).toMatchObject({ operation: 'CANCEL' })
    for (const at of ['2026-11-15T15:01:00Z', '2026-11-22T15:01:00Z']) {
      vi.setSystemTime(new Date(at))
      const preview = await previewRevisionPublication(owner, input)
      expect(preview.changes).toHaveLength(1)
      expect(preview.changes[0]).toMatchObject({
        operation: 'CANCEL',
        reviewToken: before.reviewToken,
      })
    }
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(mocks.dispatch).not.toHaveBeenCalled()
    await sendRevisionPublication(owner, {
      ...input,
      workoutId: current.workoutId,
      reviewToken: before.reviewToken,
      confirm: true,
    })
    expect(mocks.queue).toHaveBeenCalledOnce()
    expect(mocks.dispatch).toHaveBeenCalledOnce()
  },
)

it.each(['active', 'completed', 'locked'])(
  'keeps a past %s workout protected from new publication effects',
  async (state) => {
    const workout = (await tx.planRevisionWorkout.findMany())[0]
    const current = {
      ...workout,
      scheduledDate: new Date('2026-11-14T00:00:00Z'),
      cancelled: state !== 'active',
      workout: {
        completedAt: state === 'completed' ? fixtureNow : null,
        lockedAt: state === 'locked' ? fixtureNow : null,
      },
    }
    tx.planRevisionWorkout.findMany.mockResolvedValue([current])
    tx.workoutPublication.findMany.mockResolvedValue([
      { ...uncertainReceipt(current), status: 'SUCCESS', pendingWrite: null },
    ])
    const preview = await previewRevisionPublication(owner, input)
    expect(preview.changes).toEqual([])
    expect(preview.workouts[0].unavailableReason).toBe(
      state === 'active' ? 'PAST' : state === 'completed' ? 'COMPLETED' : 'LOCKED',
    )
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(mocks.dispatch).not.toHaveBeenCalled()
  },
)

it('passes settings consent only to dispatch after owner and review-token checks', async () => {
  const preview = await previewRevisionPublication(owner, input)
  const change = preview.changes[0]
  const paceConsent = {
    token: 'a'.repeat(64),
    expiresAt: 1900000000000,
    fields: ['threshold_pace'],
  }
  await sendRevisionPublication(owner, {
    ...input,
    workoutId: change.workoutId,
    reviewToken: change.reviewToken,
    confirm: true,
    paceConsent,
  })
  expect(mocks.dispatch).toHaveBeenCalledWith(owner, {
    publicationId: fixtureId(800),
    publishRevision: 1,
    paceConsent,
  })
  expect(mocks.queue.mock.calls[0][1]).not.toHaveProperty('paceConsent')
  mocks.dispatch.mockClear()
  await expect(
    sendRevisionPublication(other, {
      ...input,
      workoutId: change.workoutId,
      reviewToken: change.reviewToken,
      confirm: true,
      paceConsent,
    }),
  ).rejects.toThrow()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})
