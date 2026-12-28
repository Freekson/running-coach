import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('../assessment/preplan-observation', async (original) => ({
  ...(await original<typeof import('../assessment/preplan-observation')>()),
  readPrePlanActivity: vi.fn().mockImplementation((_tx, _owner, id) =>
    id === '00000000-0000-4000-8000-000000000701'
      ? {
          id,
          startedAt: new Date('2026-11-14T00:00:00.000Z'),
          totalMs: BigInt(60000),
          elapsedMs: BigInt(60000),
          movingMs: BigInt(60000),
          distanceMeters: { toNumber: () => 100 },
          avgHrBpm: null,
          maxHrBpm: null,
          laps: [],
        }
      : null,
  ),
  readPrePlanObservation: vi.fn().mockResolvedValue({
    activityId: '00000000-0000-4000-8000-000000000701',
    startedAt: '2026-11-14T00:00:00.000Z',
    durationSeconds: 60,
    durationBasis: 'timer',
    elapsedDurationSeconds: 60,
    movingDurationSeconds: 60,
    distanceMeters: 100,
    paceSecondsPerKm: 600,
    averageHrBpm: null,
    maxHrBpm: null,
    reliability: 'paired_observation',
    splits: [],
  }),
}))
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
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({ client: vi.fn() }))
vi.mock('@/server/db/client', () => ({ getPrismaClient: mocks.client }))
import { getOwnerContext, InvalidOwnerContextError } from '@/server/authorization/ownership'
import { assertGoalFeasible } from '@/server/goals/feasibility'
import { evaluateGoalFeasibility, type FeasibilityContext } from '@/lib/goal-feasibility'
import { unknownFeasibilityContext } from '@/lib/goal-feasibility.fixtures'
import type { ExchangeRequest } from '@/schemas/plan-exchange.v1'
import { previewPlanImport } from './import'
import {
  fixtureId,
  fixtureNow,
  initialFixture as legacyInitialFixture,
  initialResponseFixture,
  refreshFixture as legacyRefreshFixture,
  refreshResponseFixture,
} from './fixtures'

function currentConstraints<T extends ExchangeRequest>(request: T): T {
  delete request.draft.constraints.sessionsPerWeek
  delete request.draft.constraints.maxSessionMinutes
  return request
}

const initialFixture = (...args: Parameters<typeof legacyInitialFixture>) =>
  currentConstraints(legacyInitialFixture(...args))
const refreshFixture = (...args: Parameters<typeof legacyRefreshFixture>) =>
  currentConstraints(legacyRefreshFixture(...args))

const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
const other = getOwnerContext({ id: fixtureId(901), role: 'ADMIN', email: null })
const goalId = fixtureId(102)
const command = { goalId, draftId: fixtureId(101), requestId: fixtureId(100) }
const tx = {
  $queryRaw: vi.fn(),
  goalAssessment: { findFirst: vi.fn() },
  planExchangeRequest: { findFirst: vi.fn(), create: vi.fn() },
  planDraft: { findFirst: vi.fn(), update: vi.fn() },
  goal: { findFirst: vi.fn() },
  trainingPlan: { findFirst: vi.fn(), update: vi.fn() },
  planRevision: { findFirst: vi.fn(), create: vi.fn() },
  planRevisionWorkout: { findMany: vi.fn() },
  plannedWorkout: { count: vi.fn(), update: vi.fn() },
  workoutPublication: { create: vi.fn() },
}
const transaction = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(fixtureNow)
  mocks.client.mockResolvedValue({ $transaction: transaction })
  transaction.mockImplementation((operation) => operation(tx))
  const request = initialFixture(owner)
  request.consent.assessmentFeedback = true
  request.trainingContext.prePlanAssessment = {
    policyVersion: 'initial-assessment-v2',
    assessmentRecorded: true,
    confidence: 'low',
    observation: {
      activityId: fixtureId(701),
      startedAt: '2026-11-14T00:00:00.000Z',
      durationSeconds: 60,
      durationBasis: 'timer',
      elapsedDurationSeconds: 60,
      movingDurationSeconds: 60,
      distanceMeters: 100,
      paceSecondsPerKm: 600,
      averageHrBpm: null,
      maxHrBpm: null,
      reliability: 'paired_observation',
      splits: [],
    },
    feedback: { effort: null, discomfort: null, stoppedEarly: null },
    guidance: [],
  }
  tx.planExchangeRequest.findFirst.mockImplementation(({ where }) => {
    if (
      where.userId !== owner.userId ||
      (where.goalId && where.goalId !== goalId) ||
      (where.draftId && where.draftId !== command.draftId) ||
      (where.id && where.id !== command.requestId)
    )
      return null
    return { id: request.requestId, snapshot: request, schemaVersion: 1, draftVersion: 0 }
  })
  tx.planDraft.findFirst.mockResolvedValue({
    id: request.draft.draftId,
    goalId,
    version: 0,
    state: 'DRAFT',
    ...request.draft.constraints,
    startDate: new Date(request.draft.constraints.startDate!),
    planId: null,
    baseRevisionId: null,
  })
  tx.goal.findFirst.mockResolvedValue({
    ...request.goal,
    id: goalId,
    archived: false,
    distanceMeters: new Prisma.Decimal(request.goal.distanceMeters!),
    durationWeeks: null,
    targetDate: new Date(request.goal.targetDate!),
  })
  tx.plannedWorkout.count.mockResolvedValue(0)
  tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
    where.status?.in?.includes('READY_TO_PLAN') && where.status.in.includes('SKIPPED')
      ? {
          status: 'READY_TO_PLAN',
          timezone: 'Asia/Tokyo',
          activityId: fixtureId(701),
          effort: null,
          discomfort: null,
          stoppedEarly: null,
        }
      : null,
  )
  tx.planRevisionWorkout.findMany.mockResolvedValue([])
})
afterEach(() => {
  for (const mutation of [
    tx.planExchangeRequest.create,
    tx.planDraft.update,
    tx.trainingPlan.update,
    tx.planRevision.create,
    tx.plannedWorkout.update,
    tx.workoutPublication.create,
  ])
    expect(mutation).not.toHaveBeenCalled()
  vi.useRealTimers()
})

it('blocks an older initial request if the assessment is now required and not recorded', async () => {
  tx.goalAssessment.findFirst.mockResolvedValue(null)
  const result = await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture()))
  expect(result).toMatchObject({ valid: false, errors: [{ code: 'assessment_pending' }] })
  expect(tx.planDraft.update).not.toHaveBeenCalled()
})

it('accepts an initial request when the athlete explicitly skipped the assessment', async () => {
  const request = initialFixture(owner)
  if (request.mode !== 'initial') throw new Error('Expected initial request')
  request.assessmentChoice = 'skipped'
  tx.planExchangeRequest.findFirst.mockResolvedValue({
    id: request.requestId,
    snapshot: request,
    schemaVersion: request.schemaVersion,
    draftVersion: 0,
  })
  tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
    where.status?.in && !where.status.in.includes('SKIPPED')
      ? null
      : { status: 'SKIPPED', activityId: null, timezone: 'Asia/Tokyo' },
  )
  expect(
    await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture())),
  ).toMatchObject({
    valid: true,
  })
})

it('rejects an initial request prepared before the recorded assessment existed', async () => {
  const request = initialFixture(owner)
  tx.planExchangeRequest.findFirst.mockResolvedValue({
    id: request.requestId,
    snapshot: request,
    schemaVersion: request.schemaVersion,
    draftVersion: 0,
  })
  const result = await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture()))
  expect(result).toMatchObject({
    valid: false,
    errors: [expect.objectContaining({ code: 'stale_request' })],
  })
})

function setupRefresh() {
  const request = refreshFixture(owner)
  if (request.mode !== 'refresh') throw new Error('Wrong fixture')
  request.currentApprovedRevision.narrativePolicy = 'withheld'
  const revision = request.currentApprovedRevision
  tx.planExchangeRequest.findFirst.mockResolvedValue({
    id: request.requestId,
    snapshot: request,
    schemaVersion: 1,
    draftVersion: 0,
  })
  tx.planDraft.findFirst.mockResolvedValue({
    id: request.draft.draftId,
    goalId,
    version: 0,
    state: 'DRAFT',
    ...request.draft.constraints,
    startDate: new Date(request.draft.constraints.startDate!),
    planId: revision.planId,
    baseRevisionId: revision.revisionId,
  })
  tx.trainingPlan.findFirst.mockResolvedValue({
    status: 'ACTIVE',
    id: revision.planId,
    currentRevisionId: revision.revisionId,
  })
  tx.planRevision.findFirst.mockResolvedValue({
    id: revision.revisionId,
    planId: revision.planId,
    revisionNumber: 1,
    snapshot: { macroPlan: revision.macroPlan },
  })
  const rows = revision.workouts.map((w) => ({
    ...w,
    scheduledDate: new Date(w.scheduledDate),
    workout: {
      completedAt: w.completedAt ? new Date(w.completedAt) : null,
      lockedAt: w.lockedAt ? new Date(w.lockedAt) : null,
      completedActivityId: null,
      completionAt: null,
      completionFromActivity: false,
    },
  }))
  tx.planRevisionWorkout.findMany.mockResolvedValue(rows)
  return { request, rows }
}

describe('RUN-36 live owner-bound preview', () => {
  it('checks the proposed starter workload when replacing an editable workout today', async () => {
    const { request, rows } = setupRefresh()
    request.generatedAt = '2026-11-16T03:00:00.000Z'
    request.athleteLocalDate = '2026-11-16'
    request.currentApprovedRevision.workouts[0].scheduledDate = request.athleteLocalDate
    request.allowedWorkoutIds = []
    rows[0].scheduledDate = new Date(`${request.athleteLocalDate}T00:00:00Z`)
    vi.setSystemTime(new Date(request.generatedAt))
    const context: FeasibilityContext = {
      ...unknownFeasibilityContext,
      background: 'new_runner',
      today: request.athleteLocalDate,
    }
    vi.mocked(assertGoalFeasible).mockResolvedValueOnce({
      context,
      assessment: evaluateGoalFeasibility(request.goal, context),
    })
    const response = refreshResponseFixture()
    response.operations = [
      {
        operation: 'create',
        workoutId: fixtureId(203),
        scheduledDate: request.athleteLocalDate,
        definition: {
          ...rows[0].definition,
          steps: [
            {
              type: 'step',
              termination: { type: 'distance', distanceMeters: 15000 },
              target: { type: 'free' },
            },
          ],
        },
      },
    ]

    expect(await previewPlanImport(owner, command, JSON.stringify(response))).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'plan_progression' })],
    })
  })
  it('gives new-plan guidance when the goal horizon changes after export', async () => {
    setupRefresh()
    const goal = await tx.goal.findFirst()
    tx.goal.findFirst.mockResolvedValue({
      ...goal,
      durationWeeks: null,
      targetDate: new Date('2027-02-07'),
    })
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(result.valid).toBe(true)
  })
  it('blocks a fresh legacy refresh issued after the goal date changed, with new-plan guidance', async () => {
    const { request } = setupRefresh()
    request.goal.targetDate = '2027-02-07'
    const goal = await tx.goal.findFirst()
    tx.goal.findFirst.mockResolvedValue({
      ...goal,
      durationWeeks: null,
      targetDate: new Date(request.goal.targetDate),
    })
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(result.valid).toBe(false)
  })

  it('validates without draft, approval, publication or provider mutations', async () => {
    const result = await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture()))
    expect(result.valid).toBe(true)
    expect(transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'Serializable' })
  })
  it('rejects a forged owner before reading the database', async () => {
    await expect(previewPlanImport({ userId: owner.userId }, command, '{}')).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )
    expect(mocks.client).not.toHaveBeenCalled()
  })
  it('gives another user including ADMIN the same unavailable error as an unknown request', async () => {
    const foreign = await previewPlanImport(other, command, '{}')
    const missing = await previewPlanImport(owner, { ...command, requestId: fixtureId(999) }, '{}')
    expect(foreign).toEqual(missing)
    expect(!foreign.valid && foreign.errors[0].code).toBe('request_unavailable')
  })
  it.each([{ goalId: fixtureId(999) }, { draftId: fixtureId(999) }])(
    'requires the selected goal and draft %j',
    async (patch) => {
      const result = await previewPlanImport(owner, { ...command, ...patch }, '{}')
      expect(!result.valid && result.errors[0].code).toBe('request_unavailable')
    },
  )
  it('rejects a response for a different request ID with a repair path', async () => {
    const result = await previewPlanImport(
      owner,
      command,
      JSON.stringify({ ...initialResponseFixture(), requestId: fixtureId(999) }),
    )
    expect(!result.valid && result.errors[0].path).toEqual(['requestId'])
  })
  it('rejects a superseded export before accepting its response', async () => {
    tx.planExchangeRequest.findFirst
      .mockResolvedValueOnce({ id: command.requestId, snapshot: initialFixture(owner) })
      .mockResolvedValueOnce({ id: fixtureId(999) })
    const result = await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture()))
    expect(!result.valid && result.errors[0].code).toBe('stale_request')
    expect(!result.valid && result.errors[0].path).toEqual(['requestId'])
    expect(!result.valid && result.errors[0].message).toContain('different request')
    expect(!result.valid && result.repairPrompt).toBeNull()
  })
  it('rejects a concurrently edited draft, changed goal and changed constraints', async () => {
    const originalDraft = await tx.planDraft.findFirst()
    const originalGoal = await tx.goal.findFirst()
    for (const [draft, goal, path] of [
      [{ ...originalDraft, version: 1 }, originalGoal, ['draft']],
      [originalDraft, { ...originalGoal, name: 'Changed selected goal' }, ['goal']],
      [{ ...originalDraft, availableWeekdays: [1, 3, 5] }, originalGoal, ['draft', 'constraints']],
    ]) {
      tx.planDraft.findFirst.mockResolvedValue(draft)
      tx.goal.findFirst.mockResolvedValue(goal)
      const result = await previewPlanImport(
        owner,
        command,
        JSON.stringify(initialResponseFixture()),
      )
      expect(!result.valid && result.errors[0].code).toBe('stale_request')
      expect(!result.valid && result.errors[0].path).toEqual(path)
    }
  })
  it('rechecks revision identity against the current plan pointer', async () => {
    setupRefresh()
    tx.trainingPlan.findFirst.mockResolvedValue({
      status: 'ACTIVE',
      id: fixtureId(300),
      currentRevisionId: fixtureId(999),
    })
    tx.planRevision.findFirst.mockResolvedValue({
      id: fixtureId(999),
      planId: fixtureId(300),
      revisionNumber: 2,
    })
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(!result.valid && result.errors[0].code).toBe('stale_request')
  })
  it.each([
    { field: 'completedAt', code: 'stale_request' },
    { field: 'lockedAt', code: 'locked_workout' },
  ] as const)(
    'refuses updates when the workout acquired $field after export',
    async ({ field, code }) => {
      const { rows } = setupRefresh()
      rows[0].workout[field] = new Date(fixtureNow)
      const result = await previewPlanImport(
        owner,
        command,
        JSON.stringify(refreshResponseFixture()),
      )
      expect(!result.valid && result.errors[0].code).toBe(code)
    },
  )
  it('rejects omitted newly completed commitments before accepting previous warning acknowledgements', async () => {
    const { rows } = setupRefresh()
    const response = refreshResponseFixture()
    if (response.mode !== 'refresh') throw new Error('Wrong fixture')
    response.operations = []
    const text = JSON.stringify(response)
    const original = await previewPlanImport(owner, command, text)
    if (!original.valid) throw new Error('Expected an initial valid preview')
    expect(original.preview.sessions.map((w) => w.workoutId)).not.toContain(rows[0].workoutId)
    rows[0].workout.completedAt = fixtureNow
    const result = await previewPlanImport(
      owner,
      {
        ...command,
        acknowledgedWarningIds: original.preview.warnings.map((w) => w.id),
      },
      text,
    )
    expect(!result.valid && result.errors[0].code).toBe('stale_request')
    expect(!result.valid && result.errors[0].path).toEqual(['currentApprovedRevision', 'workouts'])
    expect(!result.valid && result.errors[0].message).toContain('completion changed')
    expect(!result.valid && result.repairPrompt).toBeNull()
  })
  it('rejects a response whose previously completed match was unlinked after export', async () => {
    const { request, rows } = setupRefresh()
    if (request.mode !== 'refresh') throw new Error('Wrong fixture')
    const completed = request.currentApprovedRevision.workouts.find((w) => w.completedAt !== null)
    if (!completed) throw new Error('Fixture completion missing')
    const current = rows.find((w) => w.workoutId === completed.workoutId)
    if (!current) throw new Error('Fixture membership missing')
    current.workout.completionFromActivity = true
    current.workout.completionAt = null
    current.workout.completedActivityId = null
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(!result.valid && result.errors[0].code).toBe('stale_request')
  })
  it('preserves omitted protected original narrative during refresh validation', async () => {
    const { rows } = setupRefresh()
    rows[1].definition.name = 'PRIVATE prior-plan narrative'
    const before = JSON.stringify(rows)
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(result.valid).toBe(true)
    if (!result.valid) throw new Error('Expected a valid preview')
    // Original text is visible in the owner's local diff, never in AI-facing response/repair data.
    expect(JSON.stringify(result.preview.response)).not.toContain('PRIVATE')
    expect(result.repairPrompt).toBeNull()
    expect(
      result.preview.refresh?.schedule.find((w) => w.workoutId === rows[1].workoutId)?.definition
        .name,
    ).toBe('PRIVATE prior-plan narrative')
    expect(JSON.stringify(rows)).toBe(before)
  })
  it('rejects a new session landing on a newly locked date', async () => {
    const { rows } = setupRefresh()
    rows[0].workout.lockedAt = fixtureNow
    const response = refreshResponseFixture()
    if (response.mode !== 'refresh') throw new Error('Wrong fixture')
    response.operations = [response.operations[1]]
    const create = response.operations[0]
    if (create.operation === 'cancel') throw new Error('Wrong operation')
    create.scheduledDate = '2026-11-17'
    const result = await previewPlanImport(owner, command, JSON.stringify(response))
    expect(!result.valid && result.errors[0].code).toBe('invalid_date')
  })
  it('requires a fresh export when the detail window is no longer entirely future', async () => {
    setupRefresh()
    vi.setSystemTime(new Date('2026-11-16T15:00:00Z'))
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(result).toMatchObject({
      valid: false,
      errors: [
        {
          code: 'stale_request',
          path: ['allowedDetailWindow'],
          message:
            'The start date in your ChatGPT request has already passed. Generate a new prompt with current dates.',
        },
      ],
      repairPrompt: null,
    })
  })
  it('refuses an elapsed workout in its own timezone even while the request window remains future', async () => {
    const { request, rows } = setupRefresh()
    if (request.mode !== 'refresh') throw new Error('Wrong fixture')
    request.currentApprovedRevision.workouts[0].scheduledDate = '2026-11-16'
    request.currentApprovedRevision.workouts[0].timezone = 'Pacific/Kiritimati'
    rows[0].scheduledDate = new Date('2026-11-16')
    rows[0].timezone = 'Pacific/Kiritimati'
    vi.setSystemTime(new Date('2026-11-16T10:00:00Z'))
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(!result.valid && result.errors.some((e) => e.code === 'locked_workout')).toBe(true)
  })
  it('refuses reused workout IDs without exposing another owner or plan', async () => {
    tx.plannedWorkout.count.mockResolvedValue(1)
    const result = await previewPlanImport(owner, command, JSON.stringify(initialResponseFixture()))
    expect(!result.valid && result.errors[0].code).toBe('workout_identity')
  })
  it('on a serialization retry rechecks concurrently acquired locks without partial writes', async () => {
    const { rows } = setupRefresh()
    transaction.mockImplementationOnce(async (operation) => {
      const first = await operation(tx)
      expect(first.valid).toBe(true)
      rows[0].workout.completedAt = fixtureNow
      throw new Prisma.PrismaClientKnownRequestError('serialization conflict', {
        code: 'P2034',
        clientVersion: '6.19.0',
      })
    })
    const result = await previewPlanImport(owner, command, JSON.stringify(refreshResponseFixture()))
    expect(transaction).toHaveBeenCalledTimes(2)
    expect(!result.valid && result.errors[0].code).toBe('stale_request')
  })
  it('malformed input cannot be acknowledged into a successful preview', async () => {
    const result = await previewPlanImport(
      owner,
      { ...command, acknowledgedWarningIds: ['a'.repeat(24)] },
      '{',
    )
    expect(!result.valid && result.errors[0].code).toBe('invalid_contract')
  })
})
