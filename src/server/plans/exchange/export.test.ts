import { adaptiveMacroFixture } from './fixtures'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  evidence: vi.fn(),
  recovery: vi.fn(),
  coverage: vi.fn(),
}))
vi.mock('../transaction', async (original) => ({
  ...(await original<typeof import('../transaction')>()),
  planTransaction: mocks.transaction,
}))
vi.mock('./evidence', async (original) => ({
  ...(await original<typeof import('./evidence')>()),
  readTrainingEvidence: mocks.evidence,
}))
vi.mock('./stored-context', async (original) => ({
  ...(await original<typeof import('./stored-context')>()),
  readStoredActivityCoverage: mocks.coverage,
  readStoredRecovery: mocks.recovery,
}))
vi.mock('../assessment/preplan-observation', async (original) => ({
  ...(await original<typeof import('../assessment/preplan-observation')>()),
  readPrePlanActivity: vi.fn().mockImplementation((_tx, _owner, id) =>
    ['00000000-0000-4000-8000-000000000700', '00000000-0000-4000-8000-000000000701'].includes(id)
      ? {
          id,
          startedAt: new Date('2026-01-01T00:00:00.000Z'),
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
  readPrePlanObservation: vi.fn().mockImplementation((_tx, _owner, id) =>
    id === '00000000-0000-4000-8000-000000000701'
      ? {
          activityId: id,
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
        }
      : null,
  ),
}))
import { getOwnerContext, OwnedResourceNotFoundError } from '@/server/authorization/ownership'
import { defaultExportConsent } from '@/lib/plan-export'
import {
  exchangeRequestSchema,
  EXCHANGE_LIMITS,
  responseSchemaForRequest,
} from '@/schemas/plan-exchange.v1'
import { addHealthDays } from '@/lib/health-history'
import { buildTrainingEvidence } from './evidence'
import {
  fixtureId,
  fixtureNow,
  coverageFixture,
  initialFixture,
  initialResponseFixture,
  refreshFixture,
  refreshResponseFixture,
  runFixture,
} from './fixtures'
import { exportArtifact, getIssuedPlanExport, issuePlanExport } from './export'
import { RefreshWindowError } from '../transaction'
import { PlanExportValidationError } from './export-errors'
import { parsePlanResponseJson } from './package'

const owner = getOwnerContext({ id: fixtureId(900), role: 'USER', email: null })
const other = getOwnerContext({ id: fixtureId(901), role: 'ADMIN', email: null })
const initial = initialFixture(owner)
const draft = {
  id: initial.draft.draftId,
  userId: owner.userId,
  goalId: fixtureId(102),
  version: 0,
  state: 'DRAFT',
  ...initial.draft.constraints,
  startDate: new Date('2026-11-16'),
  baseRevisionId: null as string | null,
  planId: null as string | null,
}
const tx = {
  $queryRaw: vi.fn(),
  planDraft: { findFirst: vi.fn() },
  goal: { findFirst: vi.fn() },
  athleteProfile: { findUnique: vi.fn(), upsert: vi.fn() },
  planRevision: { count: vi.fn(), findFirst: vi.fn() },
  trainingPlan: { findFirst: vi.fn() },
  integrationConnection: { findUnique: vi.fn().mockResolvedValue(null) },
  activity: { findFirst: vi.fn().mockResolvedValue(null) },
  goalAssessment: { findFirst: vi.fn() },
  workoutPublication: { findUnique: vi.fn() },
  planRevisionWorkout: { findMany: vi.fn() },
  planExchangeRequest: { create: vi.fn(), findFirst: vi.fn() },
}
const command = {
  draftId: draft.id,
  expectedVersion: 0,
  allowedDetailWindow: initial.allowedDetailWindow,
  consent: {
    ...defaultExportConsent,
    recordedActivityMetrics: false,
    activityHeartRate: false,
    recordedLaps: false,
    athleteReport: false,
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.stubEnv('BETTER_AUTH_SECRET', 'synthetic-export-test-secret-at-least-32-characters')
  vi.setSystemTime(fixtureNow)
  mocks.transaction.mockImplementation((fn) => fn(tx))
  tx.planDraft.findFirst.mockImplementation(({ where }) =>
    where.userId === owner.userId
      ? Promise.resolve({ ...draft, baseRevisionId: null, planId: null })
      : Promise.resolve(null),
  )
  tx.goal.findFirst.mockResolvedValue({
    ...initial.goal,
    id: draft.goalId,
    distanceMeters: new Prisma.Decimal(initial.goal.distanceMeters!),
    durationWeeks: null,
    targetDate: new Date(initial.goal.targetDate!),
  })
  tx.athleteProfile.findUnique.mockResolvedValue({ measurementSystem: 'IMPERIAL' })
  tx.planRevision.count.mockResolvedValue(0)
  tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
    where.status?.in?.includes('READY_TO_PLAN') && where.status.in.length === 2
      ? { activityId: fixtureId(701), timezone: 'Asia/Tokyo' }
      : null,
  )
  tx.planExchangeRequest.create.mockImplementation(async ({ data }) => data)
  mocks.coverage.mockResolvedValue(coverageFixture())
  mocks.evidence.mockImplementation(async (context, options) =>
    buildTrainingEvidence(
      context,
      [
        runFixture(owner.userId, 1, {
          lapCount: 1,
          laps: [
            {
              lapIndex: 0,
              sourceRecordType: 'FIT_LAP',
              startedAt: new Date('2026-11-13T23:30:00Z'),
              distanceMeters: new Prisma.Decimal(1000),
              elapsedMs: BigInt(360000),
              movingMs: BigInt(350000),
              avgSpeedMps: null,
              avgHrBpm: 138,
            },
          ],
        }),
      ],
      options,
    ),
  )
})

it('rejects new requests that try to embed a provisional assessment', async () => {
  await expect(issuePlanExport(owner, { ...command, initialAssessment: true })).rejects.toThrow(
    'assessment separately',
  )
  expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
})

it('requires a recorded assessment before issuing a plan without recent activity', async () => {
  tx.goalAssessment.findFirst.mockResolvedValue(null)
  mocks.evidence.mockImplementation(async (context, options) =>
    buildTrainingEvidence(context, [], options),
  )
  await expect(issuePlanExport(owner, command)).rejects.toThrow(/complete your easy assessment/i)
  expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
})

it('issues a conservative initial request after an explicit settled skip', async () => {
  const skipped = {
    id: fixtureId(702),
    status: 'SKIPPED',
    activityId: null,
    timezone: 'Asia/Tokyo',
  }
  tx.goalAssessment.findFirst.mockImplementation(({ where }) =>
    where.status?.in && !where.status.in.includes('SKIPPED') ? null : skipped,
  )
  tx.workoutPublication.findUnique.mockResolvedValue(null)
  const exported = request(await issuePlanExport(owner, command))
  expect(exported.mode).toBe('initial')
  if (exported.mode === 'initial') expect(exported.assessmentChoice).toBe('skipped')
  expect(exported.trainingContext.prePlanAssessment).toBeUndefined()
})

it('rejects stale background from another tab without overwriting the newer profile', async () => {
  tx.athleteProfile.findUnique.mockResolvedValue({ runningBackground: 'currently_training' })
  await expect(
    issuePlanExport(owner, { ...command, runningBackground: 'new_runner' }),
  ).rejects.toMatchObject({ code: 'background_changed' })
  expect(tx.athleteProfile.upsert).not.toHaveBeenCalled()
  expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
})

function request(artifact: { json: string }) {
  return exchangeRequestSchema.parse(JSON.parse(artifact.json).request)
}

it('exports the saved planning timezone and athlete-local day across UTC midnight', async () => {
  vi.setSystemTime(new Date('2026-11-15T16:00:00Z'))
  const exported = request(
    await issuePlanExport(owner, {
      ...command,
      allowedDetailWindow: { startDate: '2026-11-17', endDate: '2026-12-14' },
    }),
  )
  expect(exported.timezone).toBe('Asia/Tokyo')
  expect(exported.athleteLocalDate).toBe('2026-11-16')
  expect(exported.draft.constraints.timezone).toBe('Asia/Tokyo')
  expect(exported.draft.constraints).not.toHaveProperty('sessionsPerWeek')
  expect(exported.draft.constraints).not.toHaveProperty('maxSessionMinutes')
})

function mockRefresh() {
  const fixture = refreshFixture(owner)
  if (fixture.mode !== 'refresh') throw new Error('Wrong fixture')
  const base = { ...fixture.currentApprovedRevision, constraints: fixture.draft.constraints }
  const rows = base.workouts.map((w) => ({
    ...w,
    scheduledDate: new Date(w.scheduledDate),
    workout: {
      completedAt: w.completedAt ? new Date(w.completedAt) : null,
      lockedAt: w.lockedAt ? new Date(w.lockedAt) : null,
      completedActivityId: null,
    },
  }))
  tx.planDraft.findFirst.mockResolvedValue({
    ...draft,
    baseRevisionId: base.revisionId,
    planId: base.planId,
  })
  tx.trainingPlan.findFirst.mockResolvedValue({
    status: 'ACTIVE',
    id: base.planId,
    currentRevisionId: base.revisionId,
  })
  tx.planRevision.findFirst.mockResolvedValue({
    id: base.revisionId,
    revisionNumber: base.revisionNumber,
    snapshot: base,
  })
  tx.planRevisionWorkout.findMany.mockResolvedValue(rows)
  return { base, rows }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.each([false, true, undefined])(
  'always includes assessment feedback for refresh even with legacy setting %s',
  async (selected) => {
    const { base } = mockRefresh()
    tx.goalAssessment.findFirst.mockResolvedValue({
      status: 'READY_TO_PLAN',
      activityId: fixtureId(700),
      effort: 'hard',
      discomfort: true,
      stoppedEarly: true,
      continuousRunning: null,
    })
    const exported = request(
      await issuePlanExport(owner, {
        ...command,
        allowedDetailWindow: { startDate: '2026-11-17', endDate: '2026-12-14' },
        consent: { ...defaultExportConsent, assessmentFeedback: selected },
      }),
    )
    expect(exported.consent.assessmentFeedback).toBe(true)
    expect(exported.trainingContext.prePlanAssessment?.feedback).toEqual({
      effort: 'hard',
      discomfort: true,
      stoppedEarly: true,
    })
    expect(tx.goalAssessment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: owner.userId,
          setup: { goalId: draft.goalId },
          plan: { id: base.planId },
        }),
      }),
    )
  },
)

describe('RUN-35 issued owner-bound request snapshots', () => {
  it.each(['INTERMEDIATE', 'ADVANCED'])(
    'automatically includes the owner’s saved %s profile preference with dated provenance',
    async (experienceLevel) => {
      tx.athleteProfile.findUnique.mockResolvedValue({
        measurementSystem: 'METRIC',
        experienceLevel,
        updatedAt: new Date('2026-10-15T04:00:00Z'),
      })
      const context = request(
        await issuePlanExport(owner, { ...command, consent: defaultExportConsent }),
      ).trainingContext
      expect(tx.athleteProfile.findUnique).toHaveBeenCalledWith({
        where: { userId: owner.userId },
        select: { measurementSystem: true, experienceLevel: true, updatedAt: true },
      })
      expect(context.athleteReport).toMatchObject({
        experience: 'unknown',
        firstWorkoutEver: null,
        previousExperience: {
          value: expect.stringContaining(experienceLevel.toLowerCase()),
          provenance: {
            source: 'ATHLETE',
            quality: 'reported',
            observedAt: '2026-10-15T04:00:00.000Z',
          },
        },
      })
      expect(context.athleteReport?.easyEffort).toBeUndefined()
      expect(context.athleteReport?.crossTraining).toBeUndefined()
      expect(context.athleteReport?.raceOrTestResults).toBeUndefined()
      const excluded = request(
        await issuePlanExport(owner, {
          ...command,
          consent: { ...defaultExportConsent, athleteReport: false },
        }),
      )
      expect(excluded.trainingContext.athleteReport).toBeUndefined()
    },
  )
  it('does not turn legacy BEGINNER defaults, old records or ambiguous performance into a self-report', async () => {
    tx.athleteProfile.findUnique.mockResolvedValue({
      measurementSystem: 'METRIC',
      experienceLevel: 'BEGINNER',
      updatedAt: new Date('2026-10-15T04:00:00Z'),
    })
    mocks.coverage.mockResolvedValue(coverageFixture('unknown'))
    mocks.evidence.mockImplementation(async (context, options) =>
      buildTrainingEvidence(
        context,
        [runFixture(owner.userId, 1, { startedAt: new Date('2024-01-01T03:00:00Z') })],
        options,
      ),
    )
    const artifact = await issuePlanExport(owner, { ...command, consent: defaultExportConsent })
    const context = request(artifact).trainingContext
    expect(context.athleteReport).toBeUndefined()
    expect(context.recentRunSamples).toEqual([])
    expect(context.lastRecordedRunAt).toBe('2024-01-01T03:00:00.000Z')
    expect(context.daysSinceLastRecordedRun.value).toBeGreaterThan(365)
    expect(
      context.recentTrainingSummary.rollingTotals.every((total) => total.distance.value === null),
    ).toBe(true)
    expect(artifact.prompt).toContain('race/test results stay unknown')
  })
  it.each([
    { label: 'after the macro end', startDate: '2027-02-01', endDate: '2027-02-14' },
    { label: 'overlapping the macro end', startDate: '2027-01-25', endDate: '2027-02-07' },
    { label: 'before the macro start', startDate: '2026-11-16', endDate: '2026-11-29' },
  ])('rejects an undated-goal refresh $label before issuing a request', async (window) => {
    const { base } = mockRefresh()
    tx.goal.findFirst.mockResolvedValue({
      ...initial.goal,
      id: draft.goalId,
      distanceMeters: new Prisma.Decimal(initial.goal.distanceMeters!),
      targetDate: null,
    })
    if (window.label === 'before the macro start') {
      base.constraints.startDate = null
      base.macroPlan.startDate = '2026-11-20'
      if ('startDate' in base.macroPlan.phases[0]) base.macroPlan.phases[0].startDate = '2026-11-20'
      tx.planDraft.findFirst.mockResolvedValue({
        ...draft,
        startDate: null,
        planId: base.planId,
        baseRevisionId: base.revisionId,
      })
      tx.planRevisionWorkout.findMany.mockResolvedValue([])
    }
    const { startDate, endDate } = window
    if (window.label === 'before the macro start') {
      await expect(
        issuePlanExport(owner, { ...command, allowedDetailWindow: { startDate, endDate } }),
      ).rejects.toBeInstanceOf(RefreshWindowError)
      expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
    } else {
      expect(
        request(
          await issuePlanExport(owner, { ...command, allowedDetailWindow: { startDate, endDate } }),
        ).allowedDetailWindow,
      ).toEqual({ startDate, endDate })
    }
  })
  it.each([
    { startDate: '2026-11-16', endDate: '2026-12-13' },
    { startDate: '2027-01-18', endDate: '2027-01-31' },
  ])(
    'accepts refresh windows touching the approved macro boundaries: $startDate',
    async (window) => {
      mockRefresh()
      const result = request(
        await issuePlanExport(owner, { ...command, allowedDetailWindow: window }),
      )
      expect(result.allowedDetailWindow).toEqual(window)
      expect(tx.planExchangeRequest.create).toHaveBeenCalledTimes(1)
    },
  )
  it('requires a legacy unfiltered refresh snapshot to be reissued before downstream use', async () => {
    const legacy = refreshFixture(owner)
    tx.planExchangeRequest.findFirst.mockResolvedValue({
      id: legacy.requestId,
      draftId: legacy.draft.draftId,
      snapshot: legacy,
    })
    await expect(getIssuedPlanExport(owner, legacy.requestId)).rejects.toThrow('changed')
  })
  it.each([false, true])(
    'withholds prior approved free text in JSON, prompt and saved snapshot even with current report consent %s',
    async (includeReport) => {
      const { base, rows } = mockRefresh()
      const secret = 'PRIVATE prior injury and sleep feedback'
      base.macroPlan.strategy = secret
      base.macroPlan.phases[0].label = secret
      base.macroPlan.phases[0].notes = secret
      rows[0].definition = {
        ...rows[0].definition,
        name: secret,
        steps: [
          {
            type: 'repeat',
            count: 2,
            steps: [
              {
                type: 'step',
                name: secret,
                termination: { type: 'time', durationSeconds: 120 },
                target: { type: 'free' },
              },
            ],
          },
        ],
      }
      const before = JSON.stringify({ base, rows })
      const artifact = await issuePlanExport(owner, {
        ...command,
        consent: {
          ...command.consent,
          athleteReport: includeReport,
          limitationsOrFatigue: includeReport,
        },
        background: {
          experience: 'unknown',
          firstWorkoutEver: null,
          limitationsOrFatigue: 'New voluntarily selected report',
        },
      })
      expect(artifact.json).not.toContain(secret)
      expect(artifact.prompt).not.toContain(secret)
      expect(
        JSON.stringify(tx.planExchangeRequest.create.mock.calls[0][0].data.snapshot),
      ).not.toContain(secret)
      expect(artifact.prompt.includes('New voluntarily selected report')).toBe(includeReport)
      const snapshot = request(artifact)
      if (snapshot.mode !== 'refresh') throw new Error('Wrong mode')
      expect(snapshot.currentApprovedRevision.narrativePolicy).toBe('withheld')
      expect(snapshot.currentApprovedRevision.workouts[0].definition.steps).toEqual([
        {
          type: 'repeat',
          count: 2,
          steps: [
            {
              type: 'step',
              termination: { type: 'time', durationSeconds: 120 },
              target: { type: 'free' },
            },
          ],
        },
      ])
      expect(JSON.stringify({ base, rows })).toBe(before)
    },
  )
  it('exports more than 200 retained commitments with explicit bounded history and complete validation context', async () => {
    const { rows } = mockRefresh()
    const old = Array.from({ length: 240 }, (_, i) => ({
      ...rows[0],
      workoutId: fixtureId(i + 500),
      scheduledDate: new Date(addHealthDays('2026-11-01', -i)),
      cancelled: i % 2 === 0,
    }))
    const future = { ...rows[0], workoutId: fixtureId(800), scheduledDate: new Date('2026-12-20') }
    const records = [...old, ...rows, future]
    tx.planRevisionWorkout.findMany.mockResolvedValue(records)
    const before = JSON.stringify(records)
    const snapshot = request(await issuePlanExport(owner, command))
    if (snapshot.mode !== 'refresh') throw new Error('Wrong mode')
    expect(snapshot.currentApprovedRevision.workouts).toHaveLength(24)
    expect(snapshot.currentApprovedRevision.omittedHistoricalCommitments).toBe(220)
    expect(snapshot.currentApprovedRevision.commitmentsCoverage).toBe('partial')
    const ids = snapshot.currentApprovedRevision.workouts.map((w) => w.workoutId)
    for (const row of [...rows, future]) expect(ids).toContain(row.workoutId)
    expect(snapshot.allowedWorkoutIds).not.toContain(future.workoutId)
    const response = refreshResponseFixture()
    if (response.mode !== 'refresh') throw new Error('Wrong response')
    response.requestId = snapshot.requestId
    response.operations = response.operations.map((op) =>
      op.operation === 'create' ? { ...op, workoutId: snapshot.allowedCreateWorkoutIds[0] } : op,
    )
    expect(() =>
      responseSchemaForRequest(snapshot).parse({
        ...response,
        schemaVersion: 2,
        macroPlan: adaptiveMacroFixture(response.macroPlan.startDate),
      }),
    ).not.toThrow()
    expect(JSON.stringify(records)).toBe(before)
  })
  it('omits an oversized optional past prescription instead of failing an otherwise valid refresh', async () => {
    const { rows } = mockRefresh()
    const step = {
      type: 'step',
      termination: { type: 'time', durationSeconds: 60 },
      target: { type: 'free' },
    }
    const old = {
      ...rows[0],
      workoutId: fixtureId(500),
      scheduledDate: new Date('2026-11-01'),
      definition: {
        schemaVersion: 1,
        name: 'Old large workout',
        sport: 'RUNNING',
        steps: [
          {
            type: 'repeat',
            count: 2,
            steps: Array.from({ length: 100 }, () => ({
              type: 'repeat',
              count: 2,
              steps: Array.from({ length: 100 }, () => step),
            })),
          },
        ],
      },
    }
    tx.planRevisionWorkout.findMany.mockResolvedValue([...rows, old])
    const artifact = await issuePlanExport(owner, command)
    const snapshot = request(artifact)
    if (snapshot.mode !== 'refresh') throw new Error('Wrong mode')
    expect(snapshot.currentApprovedRevision.workouts).toHaveLength(3)
    expect(snapshot.currentApprovedRevision.omittedHistoricalCommitments).toBe(1)
    expect(snapshot.currentApprovedRevision.commitmentsCoverage).toBe('partial')
    expect(artifact.bytes).toBeLessThanOrEqual(EXCHANGE_LIMITS.requestBytes)
  })
  it('exports repeated replacement refreshes with over 200 cancelled window identities', async () => {
    const { rows } = mockRefresh()
    const cancelled = Array.from({ length: 240 }, (_, index) => ({
      ...rows[0],
      workoutId: fixtureId(1000 + index),
      cancelled: true,
    }))
    tx.planRevisionWorkout.findMany.mockResolvedValue([...cancelled, ...rows])
    const snapshot = request(await issuePlanExport(owner, command))
    if (snapshot.mode !== 'refresh') throw new Error('Wrong mode')
    expect(snapshot.currentApprovedRevision.workouts).toHaveLength(23)
    expect(snapshot.currentApprovedRevision.omittedHistoricalCommitments).toBe(220)
    expect(snapshot.currentApprovedRevision.commitmentsCoverage).toBe('partial')
    expect(snapshot.allowedWorkoutIds).toEqual([rows[0].workoutId])
    const response = refreshResponseFixture()
    if (response.mode !== 'refresh') throw new Error('Wrong response')
    response.requestId = snapshot.requestId
    response.operations = response.operations.map((op) =>
      op.operation === 'create' ? { ...op, workoutId: snapshot.allowedCreateWorkoutIds[0] } : op,
    )
    expect(() =>
      responseSchemaForRequest(snapshot).parse({
        ...response,
        schemaVersion: 2,
        macroPlan: adaptiveMacroFixture(response.macroPlan.startDate),
      }),
    ).not.toThrow()
  })
  it('uses one filtered snapshot for persisted JSON and prompt when core categories are excluded', async () => {
    const artifact = await issuePlanExport(owner, {
      ...command,
      background: {
        experience: 'returning_runner',
        firstWorkoutEver: false,
        limitationsOrFatigue: 'PRIVATE-PAIN',
        easyEffort: 'PRIVATE-EASY',
      },
    })
    const snapshot = request(artifact)
    expect(snapshot.measurementSystem).toBe('IMPERIAL')
    expect(snapshot.trainingContext.recentRunSamples).toEqual([])
    expect(
      snapshot.trainingContext.recentTrainingSummary.weeks.every((w) => w.distance.value === null),
    ).toBe(true)
    expect(snapshot.trainingContext.athleteReport).toBeUndefined()
    expect(snapshot.trainingContext.recoveryContext).toBeUndefined()
    expect(snapshot.trainingContext.lastRecordedRunAt).toBeNull()
    expect(snapshot.trainingContext.activityHistoryCoverage.status).toBe('sufficient')
    expect(artifact.prompt).toContain(artifact.json)
    expect(artifact.prompt).not.toContain('PRIVATE-')
    // Safety uses recorded context internally even when it is withheld from export.
    expect(mocks.evidence).toHaveBeenCalledOnce()
    expect(mocks.recovery).not.toHaveBeenCalled()
    expect(tx.planExchangeRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: artifact.requestId,
        userId: owner.userId,
        goalId: draft.goalId,
        draftId: draft.id,
        draftVersion: 0,
        schemaVersion: 2,
        snapshot,
      }),
    })
  })
  it('RUN-89 includes useful running data and saved background by default without reading recovery', async () => {
    const artifact = await issuePlanExport(owner, {
      ...command,
      consent: { ...defaultExportConsent },
      background: {
        experience: 'returning_runner',
        firstWorkoutEver: null,
        preferredWorkoutTypes: 'Prefer trails',
        limitationsOrFatigue: 'PRIVATE-PAIN',
      },
    })
    const snapshot = request(artifact)
    expect(snapshot.consent).toEqual(defaultExportConsent)
    expect(snapshot.trainingContext.recentRunSamples[0]).toMatchObject({
      distance: { value: 5000 },
      elapsedTime: { value: 1900 },
      movingTime: { value: 1800 },
      averagePace: { value: 360 },
      averageHr: { value: 140 },
      lapSamples: [{ distance: { value: 1000 }, averageHr: { value: 138 } }],
    })
    expect(mocks.evidence).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ includeHeartRate: true, includeLaps: true }),
      tx,
    )
    expect(snapshot.trainingContext.athleteReport).toMatchObject({
      experience: 'returning_runner',
      firstWorkoutEver: null,
      preferredWorkoutTypes: { value: 'Prefer trails' },
    })
    expect(snapshot.trainingContext.athleteReport?.limitationsOrFatigue).toBeUndefined()
    expect(snapshot.trainingContext.recoveryContext).toBeUndefined()
    expect(mocks.recovery).not.toHaveBeenCalled()
    expect(artifact.prompt).toContain(artifact.json)
    expect(artifact.prompt).not.toContain('PRIVATE-PAIN')
    expect(tx.planExchangeRequest.create.mock.calls[0][0].data.snapshot).toEqual(snapshot)
  })

  it.each(['activityHeartRate', 'recordedLaps', 'athleteReport'] as const)(
    'RUN-89 honors the individual %s opt-out in the package and copied prompt',
    async (field) => {
      const artifact = await issuePlanExport(owner, {
        ...command,
        consent: { ...defaultExportConsent, [field]: false },
        background: { experience: 'currently_training', firstWorkoutEver: null },
      })
      const context = request(artifact).trainingContext
      const sample = context.recentRunSamples[0]
      expect(sample.averagePace.value).toBe(360)
      expect(sample.averageHr.value).toBe(field === 'activityHeartRate' ? null : 140)
      if (field === 'recordedLaps') expect(sample.lapSamples).toBeNull()
      else expect(sample.lapSamples).toHaveLength(1)
      expect(context.athleteReport?.experience).toBe(
        field === 'athleteReport' ? undefined : 'currently_training',
      )
      expect(artifact.prompt).toContain(artifact.json)
      expect(mocks.recovery).not.toHaveBeenCalled()
    },
  )

  it.each(['absent', 'partial', 'unknown'] as const)(
    'RUN-89 keeps default-selected %s history unknown rather than zero',
    async (status) => {
      mocks.coverage.mockResolvedValue(coverageFixture(status))
      mocks.evidence.mockImplementation(async (context, options) =>
        buildTrainingEvidence(context, [], options),
      )
      const artifact = await issuePlanExport(owner, { ...command, consent: defaultExportConsent })
      const context = request(artifact).trainingContext
      expect(context.activityHistoryCoverage.status).toBe(status)
      expect(context.recentRunSamples).toEqual([])
      expect(context.lastRecordedRunAt).toBeNull()
      expect(
        context.recentTrainingSummary.weeks.every((week) => week.distance.value === null),
      ).toBe(true)
      expect(context.athleteReport).toBeUndefined()
      expect(context.recoveryContext).toBeUndefined()
      expect(artifact.prompt).toContain('Null/unavailable weeks are not zero')
    },
  )

  it.each(['initial', 'refresh'] as const)(
    'RUN-89 requests a formatted JSON file with a save-to-file fallback for %s without changing the response contract',
    (mode) => {
      const snapshot = mode === 'initial' ? initialFixture(owner) : refreshFixture(owner)
      const artifact = exportArtifact(snapshot)
      const packet = JSON.parse(artifact.json)
      for (const text of [
        'exactly one attached, downloadable file named training-plan.json',
        'UTF-8',
        'pretty-print with 2-space indentation',
        'single JSON object',
        'introductory prose, Markdown fences, multiple fragments or commentary',
        'cannot attach a file, return the same complete, pretty-printed JSON object',
        'requestId, mode and draftVersion',
        'recent workload',
        'explicit human review and approval',
      ]) {
        expect(artifact.prompt).toContain(text)
        expect(packet.instructions).toContain(text)
      }
      expect(packet.request).toEqual(snapshot)
      const response = mode === 'initial' ? initialResponseFixture() : refreshResponseFixture()
      const file = Buffer.from(JSON.stringify(response, null, 2), 'utf8')
      expect(parsePlanResponseJson(file.toString('utf8'), snapshot)).toEqual(response)
      expect(parsePlanResponseJson(JSON.stringify(response), snapshot)).toEqual(response)
      expect(() => parsePlanResponseJson('```json\n{}\n```', snapshot)).toThrow()
      expect(() =>
        parsePlanResponseJson(JSON.stringify({ ...response, requestId: fixtureId(999) }), snapshot),
      ).toThrow()
      expect(() =>
        parsePlanResponseJson(JSON.stringify({ ...response, draftVersion: 999 }), snapshot),
      ).toThrow()
    },
  )
  it('does not let ADMIN reference another owner draft or issued request', async () => {
    await expect(issuePlanExport(other, command)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
    tx.planExchangeRequest.findFirst.mockResolvedValue(null)
    await expect(getIssuedPlanExport(other, fixtureId(100))).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    expect(tx.planExchangeRequest.findFirst).toHaveBeenCalledWith({
      where: { id: fixtureId(100), userId: other.userId },
    })
    await expect(issuePlanExport({ userId: owner.userId }, command)).rejects.toThrow(
      'Verified owner context',
    )
  })
  it.each(['new_runner', 'returning_runner', 'currently_training', 'unknown'] as const)(
    'keeps %s explicit without deriving experience from records or profile defaults',
    async (experience) => {
      const artifact = await issuePlanExport(owner, {
        ...command,
        consent: { ...command.consent, athleteReport: true },
        background: {
          experience,
          firstWorkoutEver: null,
          previousExperience: 'Ten years running; break since May',
          easyEffort: 'Easy 6:30/km, conversational',
          limitationsOrFatigue: 'PRIVATE-PAIN',
          raceOrTestResults: [
            {
              date: '2025-04-01',
              distanceMeters: 5000,
              elapsedSeconds: 1500,
              kind: 'historical_pb',
            },
            { date: '2026-01-01', distanceMeters: 10000, elapsedSeconds: 3200, kind: 'race' },
          ],
        },
      })
      const context = request(artifact).trainingContext
      expect(context.athleteReport?.experience).toBe(experience)
      expect(context.athleteReport?.firstWorkoutEver).toBeNull()
      expect(context.athleteReport?.provenance).toMatchObject({
        source: 'ATHLETE',
        quality: 'reported',
      })
      expect(context.athleteReport?.raceOrTestResults).toHaveLength(2)
      expect(context.athleteReport?.easyEffort?.value).toContain('conversational')
      expect(context.athleteReport?.limitationsOrFatigue).toBeUndefined()
      expect(context.lifecycle).toEqual({ firstPlanForAthlete: true, firstWorkoutInPlan: true })
      expect(context.lastRecordedRunAt).toBeNull()
      expect(artifact.prompt).not.toContain('PRIVATE-PAIN')
    },
  )
  it('pairs recorded pace/HR only when consented and includes selected limitations', async () => {
    const artifact = await issuePlanExport(owner, {
      ...command,
      consent: {
        ...command.consent,
        recordedActivityMetrics: true,
        athleteReport: true,
        limitationsOrFatigue: true,
      },
      background: {
        experience: 'currently_training',
        firstWorkoutEver: false,
        limitationsOrFatigue: 'Reported sore calf',
      },
    })
    const sample = request(artifact).trainingContext.recentRunSamples[0]
    expect(sample.averagePace.value).toBe(360)
    expect(
      request(artifact).trainingContext.recentTrainingSummary.rollingTotals[0].movingDuration
        ?.value,
    ).toBe(1800)
    expect(
      request(artifact).trainingContext.recentTrainingSummary.rollingTotals[0].duration.value,
    ).toBe(1900)
    expect(sample.averageHr.value).toBeNull()
    expect(sample.lapSamples).toBeNull()
    expect(artifact.prompt).toContain('Reported sore calf')
    const hr = request(
      await issuePlanExport(owner, {
        ...command,
        consent: { ...command.consent, recordedActivityMetrics: true, activityHeartRate: true },
      }),
    )
    expect(hr.trainingContext.recentRunSamples[0].averageHr.value).toBe(140)
  })
  it('keeps no records / failed or unknown coverage distinct from zero training', async () => {
    mocks.coverage.mockResolvedValue(coverageFixture('partial'))
    mocks.evidence.mockImplementation(async (context, options) =>
      buildTrainingEvidence(context, [], options),
    )
    const snapshot = request(
      await issuePlanExport(owner, {
        ...command,
        consent: { ...command.consent, recordedActivityMetrics: true },
      }),
    )
    expect(snapshot.trainingContext.lastRecordedRunAt).toBeNull()
    expect(snapshot.trainingContext.daysSinceLastRecordedRun.value).toBeNull()
    expect(snapshot.trainingContext.activityHistoryCoverage.failedWindows).not.toEqual([])
    expect(
      snapshot.trainingContext.recentTrainingSummary.rollingTotals.every(
        (t) => t.distance.value === null,
      ),
    ).toBe(true)
    expect(snapshot.trainingContext.athleteReport).toBeUndefined()
  })
  it('distinguishes a past local start from a valid same-day initial window', async () => {
    vi.setSystemTime(new Date('2026-11-15T15:01:00Z'))
    const todayWindow = { startDate: '2026-11-16', endDate: '2026-11-29' }
    const artifact = await issuePlanExport(owner, { ...command, allowedDetailWindow: todayWindow })
    expect(request(artifact).allowedDetailWindow).toEqual(todayWindow)
    tx.planExchangeRequest.create.mockClear()
    vi.setSystemTime(new Date('2026-11-16T15:01:00Z'))
    await expect(
      issuePlanExport(owner, { ...command, allowedDetailWindow: todayWindow }),
    ).rejects.toMatchObject({ code: 'start_date' })
    expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
  })
  it('returns a specific window-length error before building a prompt', async () => {
    await expect(
      issuePlanExport(owner, {
        ...command,
        allowedDetailWindow: { startDate: '2026-11-16', endDate: '2026-11-20' },
      }),
    ).rejects.toBeInstanceOf(PlanExportValidationError)
    expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
  })
  it('rejects stale versions, unknown owner input and invalid goal/date windows before issuing', async () => {
    await expect(issuePlanExport(owner, { ...command, expectedVersion: 10 })).rejects.toThrow(
      'changed',
    )
    await expect(issuePlanExport(owner, { ...command, userId: other.userId })).rejects.toThrow()
    await expect(
      issuePlanExport(owner, {
        ...command,
        allowedDetailWindow: { startDate: '2027-02-01', endDate: '2027-03-01' },
      }),
    ).rejects.toThrow()
    expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
  })
  it('refresh preserves actual completion/locks and never labels unlinked activities as completed plans', async () => {
    const refresh = refreshFixture(owner)
    if (refresh.mode !== 'refresh') throw new Error('Wrong fixture')
    const base = { ...refresh.currentApprovedRevision, constraints: refresh.draft.constraints }
    tx.planDraft.findFirst.mockResolvedValue({
      ...draft,
      baseRevisionId: base.revisionId,
      planId: base.planId,
    })
    tx.trainingPlan.findFirst.mockResolvedValue({
      status: 'ACTIVE',
      id: base.planId,
      currentRevisionId: base.revisionId,
    })
    tx.planRevision.findFirst.mockResolvedValue({
      id: base.revisionId,
      revisionNumber: base.revisionNumber,
      snapshot: base,
    })
    tx.planRevisionWorkout.findMany.mockResolvedValue(
      base.workouts.map((w) => ({
        ...w,
        scheduledDate: new Date(w.scheduledDate),
        workout: {
          completedAt: w.completedAt ? new Date(w.completedAt) : null,
          lockedAt: w.lockedAt ? new Date(w.lockedAt) : null,
          completedActivityId: null,
        },
      })),
    )
    const result = request(await issuePlanExport(owner, command))
    expect(result.mode).toBe('refresh')
    if (result.mode !== 'refresh') throw new Error('Wrong mode')
    expect(result.currentApprovedRevision.workouts.map((w) => w.workoutId)).toEqual(
      base.workouts.map((w) => w.workoutId),
    )
    expect(result.currentApprovedRevision.workouts.every((w) => w.activityId === null)).toBe(true)
    expect(result.trainingContext.lifecycle.firstWorkoutInPlan).toBe(false)
    expect(tx.planExchangeRequest.create).toHaveBeenCalledTimes(1)
  })
  it('caps deterministic samples/laps and the serialized JSON and prompt', async () => {
    const records = Array.from({ length: 30 }, (_, i) =>
      runFixture(owner.userId, i + 1, {
        laps: Array.from({ length: 8 }, (_, lapIndex) => ({
          lapIndex,
          sourceRecordType: 'FIT_LAP',
          startedAt: null,
          distanceMeters: new Prisma.Decimal(400),
          elapsedMs: BigInt(120000),
          movingMs: BigInt(120000),
          avgSpeedMps: null,
          avgHrBpm: 160,
        })),
        lapCount: 12,
      }),
    )
    const context = buildTrainingEvidence(owner, records, {
      timezone: 'Asia/Tokyo',
      now: fixtureNow,
      coverage: coverageFixture(),
      includeHeartRate: true,
      includeLaps: true,
    })
    expect(context.recentRunSamples).toHaveLength(20)
    expect(context.recentRunSamples.flatMap((r) => r.lapSamples ?? [])).toHaveLength(40)
    expect(context.selection.truncatedRuns).toBe(10)
    expect(context.selection.truncatedLaps).toBe(200)
    expect(
      buildTrainingEvidence(owner, [...records].reverse(), {
        timezone: 'Asia/Tokyo',
        now: fixtureNow,
        coverage: coverageFixture(),
        includeHeartRate: true,
        includeLaps: true,
      }),
    ).toEqual(context)
    const artifact = exportArtifact({
      ...initial,
      trainingContext: { ...initial.trainingContext, ...context },
    })
    expect(artifact.bytes).toBeLessThanOrEqual(EXCHANGE_LIMITS.requestBytes)
    expect(new TextEncoder().encode(artifact.prompt).byteLength).toBeLessThanOrEqual(
      EXCHANGE_LIMITS.requestBytes,
    )
    expect(artifact.bytes).toBe(new TextEncoder().encode(artifact.json).byteLength)
  })
  it('rejects an oversized required-future package before writing a snapshot', async () => {
    const refresh = refreshFixture(owner)
    if (refresh.mode !== 'refresh') throw new Error('Wrong fixture')
    const base = { ...refresh.currentApprovedRevision, constraints: refresh.draft.constraints }
    tx.planDraft.findFirst.mockResolvedValue({
      ...draft,
      baseRevisionId: base.revisionId,
      planId: base.planId,
    })
    tx.trainingPlan.findFirst.mockResolvedValue({
      status: 'ACTIVE',
      id: base.planId,
      currentRevisionId: base.revisionId,
    })
    tx.planRevision.findFirst.mockResolvedValue({
      id: base.revisionId,
      revisionNumber: base.revisionNumber,
      snapshot: base,
    })
    const definition = {
      schemaVersion: 1,
      name: 'Synthetic large prescription',
      sport: 'RUNNING',
      steps: Array.from({ length: 100 }, () => ({
        type: 'step',
        name: 'Synthetic step '.repeat(10),
        termination: { type: 'time', durationSeconds: 60 },
        target: { type: 'free' },
      })),
    }
    tx.planRevisionWorkout.findMany.mockResolvedValue(
      Array.from({ length: 30 }, (_, index) => ({
        workoutId: fixtureId(index + 500),
        scheduledDate: new Date('2026-11-17'),
        timezone: 'Asia/Tokyo',
        definition,
        cancelled: false,
        workout: { completedAt: null, lockedAt: null, completedActivityId: null },
      })),
    )
    await expect(issuePlanExport(owner, command)).rejects.toThrow('byte limit')
    expect(tx.planExchangeRequest.create).not.toHaveBeenCalled()
  })
})
