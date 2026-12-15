import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { Prisma, type PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import {
  previewPrePlanAssessmentPublication,
  sendPrePlanAssessmentPublication,
  cancelPrePlanAssessmentPublication,
} from '@/server/plans/publication'
import { publicationProviderFixture } from '@/server/intervals/publication.fixtures'
import { saveProviderApiKey } from '@/server/provider/vault'
import {
  openPlanExport,
  issuePlanExport,
  getIssuedPlanExport,
} from '@/server/plans/exchange/export'
import { defaultExportConsent } from '@/lib/plan-export'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { getTrainingCalendar } from '@/server/plans/calendar'
import {
  getPrePlanAssessment,
  recordPrePlanAssessmentActivity,
  listPrePlanAssessmentActivities,
  reschedulePrePlanAssessment,
  skipPrePlanAssessmentForGoal,
  startPrePlanAssessment,
} from './preplan'

vi.mock('server-only', () => ({}))
vi.mock('@/server/auth/current-user', () => ({ isVerifiedCurrentUser: () => true }))
const requested = process.env.npm_lifecycle_event === 'test:db'
if (requested) config()
const enabled =
  requested &&
  ['test', 'development'].includes(process.env.APP_DATABASE_ENV ?? '') &&
  !!process.env.DATABASE_URL &&
  !!process.env.DIRECT_URL &&
  !process.env.VERCEL_ENV
if (requested && !enabled) throw new Error('Isolated development/test database required')

describe.skipIf(!enabled)('RUN-110 pre-plan assessment ownership and lifecycle', () => {
  let prisma: PrismaClient
  let owner: OwnerContext
  let other: OwnerContext
  let goalId: string
  const accountId = `assessment-${randomUUID()}`
  const prefix = `run110-${randomUUID()}`

  beforeAll(async () => {
    prisma = await getPrismaClient()
    const first = await prisma.user.create({ data: { authSubject: `${prefix}-a` } })
    const second = await prisma.user.create({ data: { authSubject: `${prefix}-b` } })
    owner = getOwnerContext({ id: first.id, role: 'USER', email: null })
    other = getOwnerContext({ id: second.id, role: 'USER', email: null })
    await prisma.integrationConnection.create({
      data: {
        userId: first.id,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'CONNECTED',
        externalAccountId: accountId,
      },
    })
    goalId = (
      await prisma.goal.create({
        data: {
          userId: first.id,
          name: 'Synthetic current capacity goal',
          type: 'COMPLETION',
          distanceMeters: 5000,
          surface: 'ANY',
        },
      })
    ).id
  }, 30000)

  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })

  it('creates one stable publishable workout without creating a Plan or revision', async () => {
    const first = await startPrePlanAssessment(owner, { goalId })
    const repeated = await startPrePlanAssessment(owner, { goalId })
    expect(repeated.id).toBe(first.id)
    expect(first.policyVersion).toBe('initial-assessment-v2')
    expect(first.status).toBe('PENDING')
    expect(first.definition).toMatchObject({ name: 'Optional easy running assessment' })
    expect(await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    await expect(getPrePlanAssessment(other, goalId)).resolves.toBeNull()
    await expect(getPrePlanAssessment(owner, goalId)).resolves.toMatchObject({ id: first.id })
  })

  it('requires an owner-scoped current review before sending an assessment', async () => {
    const assessment = await getPrePlanAssessment(owner, goalId)
    expect(assessment).not.toBeNull()
    if (!assessment) throw new Error('Assessment missing')
    const preview = await previewPrePlanAssessmentPublication(owner, {
      assessmentId: assessment.id,
    })
    expect(preview.changes).toHaveLength(1)
    const change = preview.changes[0]
    const command = {
      planId: assessment.id,
      expectedRevisionId: assessment.id,
      workoutId: assessment.id,
      reviewToken: change.reviewToken,
      confirm: true,
    }
    await expect(
      previewPrePlanAssessmentPublication(other, { assessmentId: assessment.id }),
    ).rejects.toThrow()
    await expect(sendPrePlanAssessmentPublication(other, command)).rejects.toThrow()
    await expect(
      sendPrePlanAssessmentPublication(owner, { ...command, reviewToken: 'a'.repeat(64) }),
    ).rejects.toThrow()
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { scheduledDate: new Date(assessment.scheduledDate.getTime() + 86400000) },
    })
    try {
      await expect(sendPrePlanAssessmentPublication(owner, command)).rejects.toThrow('changed')
      expect(
        await prisma.workoutPublication.count({
          where: { userId: owner.userId, localWorkoutId: assessment.id },
        }),
      ).toBe(0)
    } finally {
      await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { scheduledDate: assessment.scheduledDate },
      })
    }
  })

  it('uses a run-walk alternative only for explicit beginner or continuous-running limits', async () => {
    const goal = await getGoal(owner, goalId)
    expect(goal.id).toBe(goalId)
    await prisma.goalAssessment.deleteMany({ where: { userId: owner.userId, goalId } })
    await prisma.athleteProfile.upsert({
      where: { userId: owner.userId },
      create: { userId: owner.userId, runningBackground: 'new_runner' },
      update: { runningBackground: 'new_runner' },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId })
    expect(assessment.definition).toMatchObject({ name: 'Optional easy run walk assessment' })
    expect(JSON.stringify(assessment.definition)).toContain('Easy walk recover fully')
  })

  it('records a six-minute partial effort as useful evidence without requiring HR or full duration', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic partial assessment goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const activity = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(360000),
        elapsedMs: BigInt(420000),
        movingMs: BigInt(350000),
        distanceMeters: new Prisma.Decimal(900),
        avgHrBpm: null,
        maxHrBpm: null,
      },
    })
    await expect(
      recordPrePlanAssessmentActivity(owner, assessment.id, activity.id),
    ).resolves.toMatchObject({
      status: 'READY_TO_PLAN',
      result: {
        durationSeconds: 360,
        elapsedDurationSeconds: 420,
        movingDurationSeconds: 350,
        averageHrBpm: null,
        reliability: 'paired_observation',
      },
    })
    await expect(
      recordPrePlanAssessmentActivity(other, assessment.id, activity.id),
    ).rejects.toThrow()
    await prisma.activity.update({
      where: { id: activity.id },
      data: { totalMs: BigInt(420000), elapsedMs: BigInt(480000) },
    })
    await prisma.activityLap.create({
      data: {
        userId: owner.userId,
        activityId: activity.id,
        lapIndex: 0,
        sourceRecordType: 'FIT_LAP',
        timerMs: BigInt(420000),
      },
    })
    expect((await getPrePlanAssessment(owner, goal.id))?.result).toMatchObject({
      durationSeconds: 420,
      splits: [{ index: 0, durationSeconds: 420 }],
    })
    const setup = await openPlanExport(owner, { goalId: goal.id })
    const today = healthLocalDay(new Date().toISOString(), setup.constraints.timezone)
    const issued = await issuePlanExport(owner, {
      draftId: setup.draftId,
      expectedVersion: setup.version,
      allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
      consent: defaultExportConsent,
    })
    const request = await getIssuedPlanExport(owner, issued.requestId)
    expect(request.trainingContext.prePlanAssessment?.observation).toMatchObject({
      durationSeconds: 420,
      splits: [{ index: 0, durationSeconds: 420 }],
    })
  })

  it('hides unverified Garmin records and allows moving an assessment to a future local day', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic retry goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const hidden = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: 'LEGACY_UNVERIFIED',
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(120000),
        distanceMeters: 300,
      },
    })
    expect(
      (await listPrePlanAssessmentActivities(owner, assessment.id)).some(
        (row) => row.id === hidden.id,
      ),
    ).toBe(false)
    await expect(recordPrePlanAssessmentActivity(owner, assessment.id, hidden.id)).rejects.toThrow()
    await expect(reschedulePrePlanAssessment(other, assessment.id, '2090-01-01')).rejects.toThrow()
    await expect(reschedulePrePlanAssessment(owner, assessment.id, '2000-01-01')).rejects.toThrow()
    expect(await reschedulePrePlanAssessment(owner, assessment.id, '2090-01-01')).toMatchObject({
      scheduledDate: new Date('2090-01-01T00:00:00Z'),
      status: 'PENDING',
    })
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'NO_DATA' },
    })
    const calendar = await getTrainingCalendar(owner, { date: '2090-01-01', view: 'week' })
    expect(
      calendar.days.flatMap((day) => day.workouts).some((workout) => workout.id === assessment.id),
    ).toBe(true)
  })

  it('serializes concurrent recording and skipping of an assessment', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic concurrent goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const activity = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(120000),
        distanceMeters: 300,
      },
    })
    const results = await Promise.allSettled([
      recordPrePlanAssessmentActivity(owner, assessment.id, activity.id),
      skipPrePlanAssessmentForGoal(owner, goal.id),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    const saved = await getPrePlanAssessment(owner, goal.id)
    expect(['READY_TO_PLAN', 'SKIPPED']).toContain(saved?.status)
    expect(saved?.status === 'READY_TO_PLAN' ? saved.activityId : saved?.activityId === null).toBe(
      saved?.status === 'READY_TO_PLAN' ? activity.id : true,
    )
  })

  it('keeps a rejected remote cancellation actionable until Intervals confirms it', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-publish` } })
    const athlete = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const goal = await prisma.goal.create({
      data: {
        userId: user.id,
        name: 'Synthetic publication goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const provider = await publicationProviderFixture()
    const nativeFetch = globalThis.fetch
    vi.stubEnv('CREDENTIAL_ENCRYPTION_ACTIVE_VERSION', '1')
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY_V1', Buffer.alloc(32, 11).toString('base64'))
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('https://intervals.icu/')
        ? provider.fetcher(input, init)
        : nativeFetch(input, init),
    )
    try {
      const key = `assessment-${randomUUID()}`
      await saveProviderApiKey(athlete, 'INTERVALS', key)
      const assessment = await startPrePlanAssessment(athlete, {
        goalId: goal.id,
        maxSessionMinutes: 10,
      })
      const setup = await openPlanExport(athlete, { goalId: goal.id })
      const today = healthLocalDay(new Date().toISOString(), setup.constraints.timezone)
      const exportCommand = {
        draftId: setup.draftId,
        expectedVersion: setup.version,
        allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
        consent: defaultExportConsent,
      }
      const preview = await previewPrePlanAssessmentPublication(athlete, {
        assessmentId: assessment.id,
      })
      const change = preview.changes[0]
      const sent = await sendPrePlanAssessmentPublication(athlete, {
        planId: assessment.id,
        expectedRevisionId: assessment.id,
        workoutId: assessment.id,
        reviewToken: change.reviewToken,
        confirm: true,
      })
      expect(sent.status).toBe('PUBLISHED')
      expect(provider.events.get(key)?.size).toBe(1)
      const tomorrow = addHealthDays(assessment.scheduledDate.toISOString().slice(0, 10), 1)
      await reschedulePrePlanAssessment(athlete, assessment.id, tomorrow)
      const updatePreview = await previewPrePlanAssessmentPublication(athlete, {
        assessmentId: assessment.id,
      })
      provider.control.rejectNextWrite = true
      const failedUpdate = await sendPrePlanAssessmentPublication(athlete, {
        planId: assessment.id,
        expectedRevisionId: assessment.id,
        workoutId: assessment.id,
        reviewToken: updatePreview.changes[0].reviewToken,
        confirm: true,
      })
      expect(failedUpdate.status).toBe('UNCERTAIN')
      await skipPrePlanAssessmentForGoal(athlete, goal.id)
      provider.control.rejectNextWrite = true
      await expect(
        cancelPrePlanAssessmentPublication(athlete, assessment.id),
      ).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
      expect(provider.events.get(key)?.size).toBe(1)
      await expect(openPlanExport(athlete, { goalId: goal.id })).rejects.toThrow(
        'assessment cancellation is not confirmed',
      )
      await expect(issuePlanExport(athlete, exportCommand)).rejects.toThrow(
        'assessment cancellation is not confirmed',
      )
      await expect(startPrePlanAssessment(athlete, { goalId: goal.id })).rejects.toThrow(
        'assessment cancellation is not confirmed',
      )
      await expect(
        cancelPrePlanAssessmentPublication(athlete, assessment.id),
      ).resolves.toMatchObject({ status: 'CANCELLED' })
      expect(provider.events.get(key)?.size).toBe(0)
      await expect(issuePlanExport(athlete, exportCommand)).resolves.toHaveProperty('requestId')
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      await provider.close()
    }
  })
  it('allows skipping after a first publication failure before any remote write', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-offline` } })
    const athlete = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const goal = await prisma.goal.create({
      data: {
        userId: user.id,
        name: 'Offline assessment',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(athlete, { goalId: goal.id })
    const preview = await previewPrePlanAssessmentPublication(athlete, {
      assessmentId: assessment.id,
    })
    const sent = await sendPrePlanAssessmentPublication(athlete, {
      planId: assessment.id,
      expectedRevisionId: assessment.id,
      workoutId: assessment.id,
      reviewToken: preview.changes[0].reviewToken,
      confirm: true,
    })
    expect(sent.status).toBe('FAILED')
    await skipPrePlanAssessmentForGoal(athlete, goal.id)
    await expect(cancelPrePlanAssessmentPublication(athlete, assessment.id)).resolves.toBeNull()
    await expect(openPlanExport(athlete, { goalId: goal.id })).resolves.toHaveProperty('draftId')
  })
})
