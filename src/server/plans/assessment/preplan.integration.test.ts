import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { Prisma, type PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext, type OwnerContext } from '@/server/authorization/ownership'
import { getGoal } from '@/server/goals/goals'
import {
  previewPrePlanAssessmentPublication,
  sendPrePlanAssessmentPublication,
  cancelPrePlanAssessmentPublication,
} from '@/server/plans/publication'
import { publicationProviderFixture } from '@/server/intervals/publication.fixtures'
import {
  publicationPayloadHash,
  publicationPayloadSchema,
} from '@/server/intervals/publication-contract'
import { saveProviderApiKey } from '@/server/provider/vault'
import {
  openPlanExport,
  issuePlanExport,
  getIssuedPlanExport,
} from '@/server/plans/exchange/export'
import { defaultExportConsent } from '@/lib/plan-export'
import { previewPlanImport } from '@/server/plans/exchange/import'
import { approvePlanImport } from '@/server/plans/exchange/approve'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { getTrainingCalendar } from '@/server/plans/calendar'
import { workoutDefinitionSchema } from '@/schemas/workout-definition.v1'
import { estimateWorkout } from '@/lib/workout-estimate'
import { createPlanDraft, updatePlanDraftConstraints } from '@/server/plans/drafts'
import { deletePlanDraft } from '@/server/plans/lifecycle'
import { deleteAssessmentSetup } from './delete-setup'
import { constraintsFromDraft } from '@/server/plans/content'
import { getPlansOverview } from '@/server/plans/overview'
import { findInitialDraftForGoal } from '@/server/plans/exchange/resume'
import {
  getPrePlanAssessment,
  listPrePlanAssessmentStates,
  recordPrePlanAssessmentActivity,
  listPrePlanAssessmentActivities,
  reschedulePrePlanAssessment,
  preparePrePlanAssessmentPublication,
  skipPrePlanAssessmentForGoal,
  startPrePlanAssessment,
  updatePrePlanAssessmentSettings,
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
  let accountId: string
  const prefix = `run110-${randomUUID()}`

  beforeAll(async () => {
    prisma = await getPrismaClient()
  }, 30000)
  beforeEach(async () => {
    accountId = `assessment-${randomUUID()}`
    const first = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
    const second = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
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
    expect(first.definition).toMatchObject({ name: 'Easy running assessment' })
    expect(await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    expect(await prisma.planRevision.count({ where: { userId: owner.userId, goalId } })).toBe(0)
    await expect(getPrePlanAssessment(other, goalId)).resolves.toBeNull()
    await expect(getPrePlanAssessment(owner, goalId)).resolves.toMatchObject({ id: first.id })
    expect(await listPrePlanAssessmentStates(owner)).toContainEqual(
      expect.objectContaining({
        goalId,
        recorded: false,
        pending: true,
      }),
    )
    expect(await listPrePlanAssessmentStates(other)).toEqual([])
  })

  it('uses the owner-scoped draft schedule and rejects another owner draft', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic short session',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const draft = await createPlanDraft(owner, { goalId: goal.id })
    await prisma.planDraft.update({
      where: { id: draft.id },
      data: { maxSessionMinutes: 10, availableWeekdays: [1], sessionsPerWeek: 1, timezone: 'UTC' },
    })
    await expect(
      startPrePlanAssessment(other, { goalId: goal.id, draftId: draft.id }),
    ).rejects.toThrow()
    await expect(
      startPrePlanAssessment(owner, { goalId: goal.id, draftId: draft.id }),
    ).rejects.toThrow(/at least 20 minutes/)
    await prisma.planDraft.update({ where: { id: draft.id }, data: { maxSessionMinutes: 20 } })
    const assessment = await startPrePlanAssessment(owner, {
      goalId: goal.id,
      draftId: draft.id,
      maxSessionMinutes: 5,
    })
    expect(assessment.scheduledDate.getUTCDay()).toBe(1)
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(assessment.definition)).durationSeconds.max,
    ).toBe(1200)
  })

  it('does not discard a chosen assessment when its draft is deleted', async () => {
    const draft = await createPlanDraft(owner, { goalId })
    const assessment = await startPrePlanAssessment(owner, { goalId, draftId: draft.id })
    const command = { draftId: draft.id, expectedVersion: draft.version, confirm: true }
    await expect(deletePlanDraft(other, command)).rejects.toThrow()
    await expect(deletePlanDraft(owner, command)).rejects.toThrow(/complete the assessment/i)
    expect(await prisma.goalAssessment.findUnique({ where: { id: assessment.id } })).not.toBeNull()
  })

  it('deletes an unfinished assessment and its draft without deleting the goal or activity', async () => {
    const draft = await createPlanDraft(owner, { goalId })
    const assessment = await startPrePlanAssessment(owner, { goalId, draftId: draft.id })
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
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'READY_TO_PLAN', activityId: activity.id },
    })
    const command = { assessmentId: assessment.id, draftId: draft.id, confirm: true }
    await expect(deleteAssessmentSetup(other, command)).rejects.toThrow()
    await expect(deleteAssessmentSetup(owner, { ...command, confirm: false })).rejects.toThrow()
    await expect(deleteAssessmentSetup(owner, command)).resolves.toEqual({ draftId: draft.id })
    expect(await prisma.goalAssessment.findUnique({ where: { id: assessment.id } })).toBeNull()
    expect(await prisma.planDraft.findUnique({ where: { id: draft.id } })).toBeNull()
    expect(await prisma.goal.findUnique({ where: { id: goalId } })).not.toBeNull()
    expect(await prisma.activity.findUnique({ where: { id: activity.id } })).not.toBeNull()
    expect((await getPlansOverview(owner)).assessments).toEqual([])
  })

  it('deletes the displayed older draft even when it was not bound to the assessment', async () => {
    const assessment = await startPrePlanAssessment(owner, { goalId })
    const foreignGoal = await prisma.goal.create({
      data: {
        userId: other.userId,
        name: 'Foreign goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const foreignDraft = await createPlanDraft(other, { goalId: foreignGoal.id })
    await expect(
      deleteAssessmentSetup(owner, {
        assessmentId: assessment.id,
        draftId: foreignDraft.id,
        confirm: true,
      }),
    ).rejects.toThrow()
    expect(await prisma.goalAssessment.findUnique({ where: { id: assessment.id } })).not.toBeNull()
    expect(await prisma.planDraft.findUnique({ where: { id: foreignDraft.id } })).not.toBeNull()
    const draft = await createPlanDraft(owner, { goalId })
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ assessmentId: assessment.id, draftId: draft.id }),
    )
    await expect(
      deleteAssessmentSetup(owner, {
        assessmentId: assessment.id,
        draftId: draft.id,
        confirm: true,
      }),
    ).resolves.toEqual({ draftId: draft.id })
    expect(await prisma.planDraft.findUnique({ where: { id: draft.id } })).toBeNull()
  })

  it('keeps a concurrent assessment start within the saved draft limit', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Concurrent assessment limit',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const draft = await createPlanDraft(owner, { goalId: goal.id })
    await prisma.planDraft.update({ where: { id: draft.id }, data: { maxSessionMinutes: 20 } })
    const [started, updated] = await Promise.allSettled([
      startPrePlanAssessment(owner, {
        goalId: goal.id,
        draftId: draft.id,
        continuousRunning: 'yes',
      }),
      updatePlanDraftConstraints(
        owner,
        draft.id,
        { ...constraintsFromDraft(draft), maxSessionMinutes: 10 },
        draft.version,
      ),
    ])
    if (started.status === 'rejected') {
      expect(String(started.reason)).toMatch(/at least 20 minutes/i)
      expect(updated.status).toBe('fulfilled')
      return
    }
    expect(updated.status).toBe('rejected')
    if (updated.status === 'rejected')
      expect(String(updated.reason)).toMatch(/complete the pending assessment/i)
    const savedDraft = await prisma.planDraft.findUniqueOrThrow({ where: { id: draft.id } })
    const assessment = await prisma.goalAssessment.findFirstOrThrow({
      where: { userId: owner.userId, setup: { goalId: goal.id }, status: 'PENDING' },
    })
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(assessment.definition)).durationSeconds.max,
    ).toBeLessThanOrEqual((savedDraft.maxSessionMinutes ?? 20) * 60)
  })

  it('does not skip an assessment after recording and preserves the recorded activity', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Assessment recovery',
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
        startedAt: new Date('2000-01-01T00:00:00Z'),
        listStartedAt: new Date('2000-01-01T00:00:00Z'),
        totalMs: BigInt(120000),
      },
    })
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'RECORDED', activityId: activity.id },
    })
    await expect(skipPrePlanAssessmentForGoal(other, goal.id)).rejects.toThrow()
    await expect(skipPrePlanAssessmentForGoal(owner, goal.id)).rejects.toThrow(
      /complete your easy assessment/i,
    )
    expect(
      await prisma.goalAssessment.findUniqueOrThrow({ where: { id: assessment.id } }),
    ).toMatchObject({
      status: 'RECORDED',
      activityId: activity.id,
    })
  })

  it('does not shorten an unfinished assessment for a different owned draft', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Assessment with two drafts',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const first = await createPlanDraft(owner, { goalId: goal.id })
    const second = await createPlanDraft(owner, { goalId: goal.id })
    await prisma.planDraft.update({ where: { id: first.id }, data: { maxSessionMinutes: 20 } })
    await prisma.planDraft.update({ where: { id: second.id }, data: { maxSessionMinutes: 10 } })
    const started = await startPrePlanAssessment(owner, {
      goalId: goal.id,
      draftId: first.id,
      continuousRunning: 'yes',
    })
    await expect(
      startPrePlanAssessment(other, { goalId: goal.id, draftId: second.id }),
    ).rejects.toThrow()
    await expect(
      startPrePlanAssessment(owner, { goalId: goal.id, draftId: second.id }),
    ).rejects.toThrow(/at least 20 minutes/)
    await prisma.planDraft.update({ where: { id: second.id }, data: { maxSessionMinutes: 20 } })
    await expect(
      startPrePlanAssessment(owner, { goalId: goal.id, draftId: second.id }),
    ).rejects.toThrow()
    const returned = await startPrePlanAssessment(owner, { goalId: goal.id, draftId: first.id })
    expect(returned.id).toBe(started.id)
    expect(returned.result).toMatchObject({
      assessmentSetup: { draftId: first.id, maxSessionMinutes: 20 },
    })
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(returned.definition)).durationSeconds.max,
    ).toBe(1200)
  })

  it('retains the original draft cap when editing without a draft link', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Bounded assessment',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const draft = await createPlanDraft(owner, { goalId: goal.id })
    await prisma.planDraft.update({ where: { id: draft.id }, data: { maxSessionMinutes: 20 } })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id, draftId: draft.id })
    await updatePrePlanAssessmentSettings(owner, {
      assessmentId: assessment.id,
      goalId: goal.id,
      expectedUpdatedAt: assessment.updatedAt.toISOString(),
      continuousRunning: 'unsure',
      maxSessionMinutes: 10,
    })
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { result: { assessmentSetup: { draftId: draft.id, maxSessionMinutes: 10 } } },
    })
    await prisma.planDraft.update({ where: { id: draft.id }, data: { maxSessionMinutes: 10 } })
    const shortened = await prisma.goalAssessment.findUniqueOrThrow({
      where: { id: assessment.id },
    })
    const input = {
      assessmentId: assessment.id,
      goalId: goal.id,
      expectedUpdatedAt: shortened.updatedAt.toISOString(),
      continuousRunning: 'unsure',
      maxSessionMinutes: 20,
    }
    await expect(updatePrePlanAssessmentSettings(other, input)).rejects.toThrow()
    const updated = await updatePrePlanAssessmentSettings(owner, input)
    expect(
      estimateWorkout(workoutDefinitionSchema.parse(updated.definition)).durationSeconds.max,
    ).toBeLessThanOrEqual(600)
    expect(updated.result).toMatchObject({
      assessmentSetup: { draftId: draft.id, maxSessionMinutes: 10 },
    })
    const today = healthLocalDay(new Date().toISOString(), updated.timezone)
    await prisma.goalAssessment.update({
      where: { id: updated.id },
      data: { scheduledDate: new Date(`${addHealthDays(today, -1)}T00:00:00.000Z`) },
    })
    const rescheduled = await reschedulePrePlanAssessment(owner, updated.id, today)
    expect(rescheduled.result).toMatchObject({
      assessmentSetup: { draftId: draft.id, maxSessionMinutes: 10 },
      missedSessions: [expect.objectContaining({ id: updated.id })],
    })
  })

  it('uses the saved legacy novice report when assessment settings change', async () => {
    const user = await prisma.user.create({
      data: { authSubject: `${prefix}-legacy-${randomUUID()}` },
    })
    const athlete = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const goal = await prisma.goal.create({
      data: {
        userId: user.id,
        name: 'Legacy assessment',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const draft = await createPlanDraft(athlete, { goalId: goal.id })
    await prisma.planExchangeRequest.create({
      data: {
        id: randomUUID(),
        userId: user.id,
        goalId: goal.id,
        draftId: draft.id,
        draftVersion: draft.version,
        schemaVersion: 1,
        generatedAt: new Date(),
        snapshot: { trainingContext: { athleteReport: { experience: 'new_runner' } } },
      },
    })
    const assessment = await startPrePlanAssessment(athlete, {
      goalId: goal.id,
      draftId: draft.id,
      continuousRunning: 'unsure',
    })
    expect(workoutDefinitionSchema.parse(assessment.definition).name).toBe(
      'Easy run walk assessment',
    )
    const updated = await updatePrePlanAssessmentSettings(athlete, {
      assessmentId: assessment.id,
      goalId: goal.id,
      expectedUpdatedAt: assessment.updatedAt.toISOString(),
      continuousRunning: 'unsure',
      maxSessionMinutes: 10,
    })
    expect(workoutDefinitionSchema.parse(updated.definition).name).toBe('Easy run walk assessment')
  })

  it('shows a past published assessment honestly without moving it or exposing it to another owner', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic past published assessment',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const definition = workoutDefinitionSchema.parse(assessment.definition)
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: {
        timezone: 'UTC',
        scheduledDate: new Date('2090-01-01T00:00:00Z'),
        definition: { ...definition, name: 'Optional easy running assessment' },
      },
    })
    await prisma.workoutPublication.create({
      data: {
        userId: owner.userId,
        localWorkoutId: assessment.id,
        approvedRevisionId: assessment.id,
        publishRevision: 1,
        operation: 'CREATE',
        status: 'SUCCESS',
        externalId: `synthetic-${randomUUID()}`,
        remoteEventId: 42,
        payloadHash: 'a'.repeat(64),
        payload: {},
      },
    })
    const now = new Date('2090-01-02T12:00:00Z')
    const calendar = await getTrainingCalendar(owner, { date: '2090-01-01', view: 'week' }, now)
    expect(
      calendar.days.flatMap((day) => day.workouts).find((item) => item.id === assessment.id),
    ).toMatchObject({ date: '2090-01-01', status: 'missed', name: 'Easy running assessment' })
    expect((await getPrePlanAssessment(owner, goal.id))?.scheduledDate.toISOString()).toBe(
      '2090-01-01T00:00:00.000Z',
    )
    const foreign = await getTrainingCalendar(other, { date: '2090-01-01', view: 'week' }, now)
    expect(
      foreign.days.flatMap((day) => day.workouts).some((item) => item.id === assessment.id),
    ).toBe(false)
  })

  it('shows the owner one assessment process through recording and retains the exact draft', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic assessment process',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    const today = healthLocalDay(new Date().toISOString(), 'UTC')
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { timezone: 'UTC', scheduledDate: new Date(`${today}T00:00:00Z`) },
    })
    const calendar = await getTrainingCalendar(owner, { date: today, view: 'week' })
    expect(calendar.days.flatMap((day) => day.workouts)).toContainEqual(
      expect.objectContaining({ id: assessment.id, assessmentPlanningActive: true }),
    )
    const draft = await createPlanDraft(owner, { goalId: goal.id })
    await prisma.activity.create({
      data: {
        userId: other.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: 'foreign-synthetic-account',
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(120000),
      },
    })
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ goalId: goal.id, stage: 'scheduled', draftId: draft.id }),
    )
    expect((await getPlansOverview(other)).assessments).not.toContainEqual(
      expect.objectContaining({ goalId: goal.id }),
    )
    expect(await findInitialDraftForGoal(owner, goal.id)).toBe(draft.id)
    expect(await findInitialDraftForGoal(other, goal.id)).toBeNull()
    expect(
      await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId: goal.id } }),
    ).toBe(0)
    const run = await prisma.activity.create({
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
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ goalId: goal.id, stage: 'record', draftId: draft.id }),
    )
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'NO_DATA' },
    })
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ goalId: goal.id, stage: 'needs_attention' }),
    )
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'RECORDED', activityId: run.id },
    })
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ goalId: goal.id, stage: 'record' }),
    )
    expect(await listPrePlanAssessmentActivities(owner, assessment.id)).toContainEqual(
      expect.objectContaining({ id: run.id }),
    )
    await expect(recordPrePlanAssessmentActivity(other, assessment.id, run.id)).rejects.toThrow()
    await recordPrePlanAssessmentActivity(owner, assessment.id, run.id)
    expect((await getPlansOverview(owner)).assessments).toContainEqual(
      expect.objectContaining({ goalId: goal.id, stage: 'ready', draftId: draft.id }),
    )
  })

  it('prepares a current assessment date for publication without overwriting another user or tab', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic assessment publication date',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId: goal.id })
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { timezone: 'Pacific/Kiritimati', scheduledDate: new Date('2090-01-01T00:00:00Z') },
    })
    const payload = publicationPayloadSchema.parse({
      localWorkoutId: assessment.id,
      revisionId: assessment.id,
      approved: true,
      cancelled: false,
      locked: false,
      workout: assessment.definition,
      schedule: { localDate: '2090-01-01', timeZone: 'Pacific/Kiritimati' },
    })
    await prisma.workoutPublication.create({
      data: {
        userId: owner.userId,
        localWorkoutId: assessment.id,
        approvedRevisionId: assessment.id,
        publishRevision: 1,
        operation: 'CREATE',
        status: 'SUCCESS',
        externalId: `synthetic-${randomUUID()}`,
        remoteEventId: 123,
        payloadHash: publicationPayloadHash(payload),
        payload,
      },
    })
    const input = {
      goalId: goal.id,
      assessmentId: assessment.id,
      selectedDate: '2090-01-03',
      expectedDate: '2090-01-01',
    }
    const now = new Date('2090-01-02T12:00:00Z')
    await expect(preparePrePlanAssessmentPublication(other, input, now)).rejects.toThrow()
    const saved = await preparePrePlanAssessmentPublication(owner, input, now)
    expect(saved).toMatchObject({ scheduledDate: '2090-01-03', today: '2090-01-03' })
    expect(saved.assessmentId).not.toBe(assessment.id)
    expect(await preparePrePlanAssessmentPublication(owner, input, now)).toEqual(saved)
    const calendar = await getTrainingCalendar(owner, { date: '2090-01-01', view: 'month' }, now)
    const sessions = calendar.days.flatMap((day) => day.workouts)
    expect(sessions).toContainEqual(
      expect.objectContaining({ id: assessment.id, date: '2090-01-01', status: 'missed' }),
    )
    expect(sessions).toContainEqual(
      expect.objectContaining({ id: saved.assessmentId, date: '2090-01-03', status: 'planned' }),
    )
    const foreign = await getTrainingCalendar(other, { date: '2090-01-01', view: 'week' }, now)
    expect(
      foreign.days.flatMap((day) => day.workouts).some((item) => item.id === assessment.id),
    ).toBe(false)
    const preview = await previewPrePlanAssessmentPublication(owner, {
      assessmentId: saved.assessmentId,
    })
    expect(preview.changes[0]?.after.scheduledDate).toBe('2090-01-03')
    expect(preview.changes[0]?.operation).toBe('CREATE')
    await expect(
      preparePrePlanAssessmentPublication(
        owner,
        {
          ...input,
          assessmentId: saved.assessmentId,
          expectedDate: '2090-01-03',
          selectedDate: '2090-01-07',
        },
        now,
      ),
    ).resolves.toMatchObject({ scheduledDate: '2090-01-07' })
    expect(
      (await previewPrePlanAssessmentPublication(owner, { assessmentId: saved.assessmentId }))
        .changes[0]?.after.scheduledDate,
    ).toBe('2090-01-07')
    await prisma.goalAssessment.update({
      where: { id: saved.assessmentId },
      data: { scheduledDate: new Date('2090-01-05T00:00:00Z') },
    })
    await expect(preparePrePlanAssessmentPublication(owner, input, now)).rejects.toThrow()
    expect((await getPrePlanAssessment(owner, goal.id))?.scheduledDate.toISOString()).toBe(
      '2090-01-05T00:00:00.000Z',
    )
    expect(
      await prisma.workoutPublication.findFirst({
        where: { userId: owner.userId, localWorkoutId: assessment.id },
      }),
    ).toMatchObject({ status: 'SUCCESS', remoteEventId: 123 })
    await expect(skipPrePlanAssessmentForGoal(owner, goal.id)).rejects.toThrow(
      /complete your easy assessment/i,
    )
    const afterRejectedSkip = await getTrainingCalendar(
      owner,
      { date: '2090-01-01', view: 'week' },
      now,
    )
    expect(afterRejectedSkip.days.flatMap((day) => day.workouts)).toContainEqual(
      expect.objectContaining({ id: assessment.id, date: '2090-01-01', status: 'missed' }),
    )
  })

  it('restarts a skipped assessment and resumes the same session without publication', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic restart assessment',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    const skipped = await skipPrePlanAssessmentForGoal(owner, goal.id)
    expect(skipped.status).toBe('SKIPPED')
    expect(await listPrePlanAssessmentStates(owner)).toContainEqual(
      expect.objectContaining({
        goalId: goal.id,
        recorded: false,
        pending: false,
        skipped: true,
      }),
    )
    const setup = await openPlanExport(owner, { goalId: goal.id })
    const today = healthLocalDay(new Date().toISOString(), setup.constraints.timezone)
    const artifact = await issuePlanExport(owner, {
      draftId: setup.draftId,
      expectedVersion: setup.version,
      allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
      consent: defaultExportConsent,
    })
    const request = JSON.parse(artifact.json).request
    expect(request.assessmentChoice).toBe('skipped')
    const command = { goalId: goal.id, draftId: setup.draftId, requestId: artifact.requestId }
    const validation = await previewPlanImport(owner, command, '{}')
    expect(validation.valid).toBe(false)
    if (!validation.valid) expect(validation.errors[0].code).not.toBe('assessment_pending')
    await expect(startPrePlanAssessment(other, { goalId: goal.id })).rejects.toThrow()
    const started = await startPrePlanAssessment(owner, { goalId: goal.id, restartSkipped: true })
    expect(started).toMatchObject({ id: skipped.id, status: 'PENDING' })
    const resumed = await startPrePlanAssessment(owner, { goalId: goal.id })
    expect(resumed.id).toBe(started.id)
    expect(
      await prisma.goalAssessment.count({
        where: { userId: owner.userId, setup: { goalId: goal.id } },
      }),
    ).toBe(1)
    expect(
      await prisma.workoutPublication.count({
        where: { userId: owner.userId, localWorkoutId: started.id },
      }),
    ).toBe(0)
    expect(
      await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId: goal.id } }),
    ).toBe(0)
  })

  it('blocks new requests and approval of old requests while an assessment is unresolved', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic pending guard goal',
        type: 'COMPLETION',
        distanceMeters: 5000,
        surface: 'ANY',
      },
    })
    await expect(openPlanExport(owner, { goalId: goal.id })).rejects.toThrow(
      /complete your easy assessment/i,
    )
    const draft = await createPlanDraft(owner, { goalId: goal.id })
    const today = healthLocalDay(new Date().toISOString(), draft.timezone)
    const selection = {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
      consent: defaultExportConsent,
    }
    await expect(issuePlanExport(owner, selection)).rejects.toThrow(
      /complete your easy assessment/i,
    )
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
    await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)
    expect(await listPrePlanAssessmentStates(owner)).toContainEqual(
      expect.objectContaining({
        goalId: goal.id,
        recorded: true,
        pending: false,
      }),
    )
    const setup = await openPlanExport(owner, { goalId: goal.id })
    expect(setup.draftId).toBe(draft.id)
    await issuePlanExport(owner, selection)
    await prisma.activity.update({ where: { id: activity.id }, data: { elapsedMs: BigInt(1000) } })
    expect((await getPrePlanAssessment(owner, goal.id))?.result).toBeNull()
    await expect(issuePlanExport(owner, selection)).rejects.toThrow(
      /complete your easy assessment/i,
    )
    const replacement = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(90000),
        distanceMeters: 250,
      },
    })
    expect(
      await recordPrePlanAssessmentActivity(owner, assessment.id, replacement.id),
    ).toMatchObject({ status: 'READY_TO_PLAN', activityId: replacement.id })
    const issued = await issuePlanExport(owner, selection)
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'PENDING' },
    })
    await expect(issuePlanExport(owner, selection)).rejects.toThrow(
      /complete your easy assessment/i,
    )
    const command = {
      goalId: goal.id,
      draftId: draft.id,
      requestId: issued.requestId,
      acknowledgedWarningIds: [],
    }
    expect(await previewPlanImport(owner, command, '{}')).toMatchObject({
      valid: false,
      errors: [{ code: 'assessment_pending' }],
    })
    expect(await approvePlanImport(owner, { ...command, approve: true }, '{}')).toMatchObject({
      approved: false,
      validation: { valid: false, errors: [{ code: 'assessment_pending' }] },
    })
    expect((await previewPlanImport(other, command, '{}')).valid).toBe(false)
    expect(
      await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId: goal.id } }),
    ).toBe(0)
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: { status: 'NO_DATA' },
    })
    await expect(issuePlanExport(owner, selection)).rejects.toThrow(
      /complete your easy assessment/i,
    )
  })

  it('requires an owner-scoped current review before sending an assessment', async () => {
    await startPrePlanAssessment(owner, { goalId })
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
    await prisma.goalAssessment.deleteMany({ where: { userId: owner.userId, setup: { goalId } } })
    await prisma.athleteProfile.upsert({
      where: { userId: owner.userId },
      create: { userId: owner.userId, runningBackground: 'new_runner' },
      update: { runningBackground: 'new_runner' },
    })
    const assessment = await startPrePlanAssessment(owner, { goalId })
    expect(assessment.definition).toMatchObject({ name: 'Easy run walk assessment' })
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
      recordPrePlanAssessmentActivity(owner, assessment.id, activity.id, {
        effort: 'hard',
        discomfort: true,
        stoppedEarly: true,
      }),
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
      consent: { ...defaultExportConsent, assessmentFeedback: true },
    })
    const request = await getIssuedPlanExport(owner, issued.requestId)
    expect(request.trainingContext.prePlanAssessment?.observation).toMatchObject({
      durationSeconds: 420,
      splits: [{ index: 0, durationSeconds: 420 }],
    })
    expect(request.trainingContext.prePlanAssessment?.feedback).toMatchObject({
      effort: 'hard',
      discomfort: true,
      stoppedEarly: true,
    })
    const legacySettings = await issuePlanExport(owner, {
      draftId: setup.draftId,
      expectedVersion: setup.version,
      allowedDetailWindow: { startDate: today, endDate: addHealthDays(today, 13) },
      consent: { ...defaultExportConsent, assessmentFeedback: false },
    })
    expect(
      (await getIssuedPlanExport(owner, legacySettings.requestId)).trainingContext.prePlanAssessment
        ?.feedback,
    ).toMatchObject({ effort: 'hard', discomfort: true, stoppedEarly: true })
  })

  it('keeps contradictory activity data pending and allows a partial observation on retry', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic inconsistent assessment',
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
        totalMs: BigInt(60000),
        elapsedMs: BigInt(30000),
        distanceMeters: 300,
      },
    })
    expect(await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)).toMatchObject({
      status: 'NO_DATA',
      activityId: null,
    })
    await prisma.activity.update({
      where: { id: activity.id },
      data: { totalMs: BigInt(1000), elapsedMs: BigInt(1000), distanceMeters: 300 },
    })
    expect(await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)).toMatchObject({
      status: 'NO_DATA',
      activityId: null,
    })
    await prisma.activity.update({
      where: { id: activity.id },
      data: { totalMs: BigInt(120000), elapsedMs: null, distanceMeters: null },
    })
    expect(await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)).toMatchObject({
      status: 'READY_TO_PLAN',
      result: { reliability: 'partial_observation' },
    })
  })

  it('shows a rescheduled assessment separately from an unusable linked activity', async () => {
    const today = healthLocalDay(new Date().toISOString(), 'UTC')
    const yesterday = addHealthDays(today, -1)
    const tomorrow = addHealthDays(today, 1)
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic rescheduled assessment',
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
        startedAt: new Date(`${yesterday}T12:00:00Z`),
        listStartedAt: new Date(`${yesterday}T12:00:00Z`),
        totalMs: BigInt(60000),
        elapsedMs: BigInt(30000),
        distanceMeters: 300,
      },
    })
    await prisma.goalAssessment.update({
      where: { id: assessment.id },
      data: {
        status: 'RECORDED',
        activityId: activity.id,
        timezone: 'UTC',
        scheduledDate: new Date(`${yesterday}T00:00:00Z`),
      },
    })
    expect(await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)).toMatchObject({
      status: 'NO_DATA',
      activityId: activity.id,
    })
    const moved = await reschedulePrePlanAssessment(owner, assessment.id, tomorrow)
    const calendar = await getTrainingCalendar(owner, { date: tomorrow, view: 'month' })
    expect(calendar.days.find((day) => day.date === tomorrow)?.workouts).toContainEqual(
      expect.objectContaining({ id: moved.id, status: 'planned', activity: null }),
    )
    const history = await getTrainingCalendar(owner, { date: yesterday, view: 'month' })
    expect(history.days.find((day) => day.date === yesterday)?.activities).toContainEqual(
      expect.objectContaining({ id: activity.id }),
    )
    expect(history.days.find((day) => day.date === yesterday)?.workouts).toContainEqual(
      expect.objectContaining({ id: assessment.id, status: 'missed' }),
    )
    const foreign = await getTrainingCalendar(other, { date: tomorrow, view: 'month' })
    expect(foreign.days.flatMap((day) => day.workouts).some((item) => item.id === moved.id)).toBe(
      false,
    )
    expect(
      foreign.days.flatMap((day) => day.activities).some((item) => item.id === activity.id),
    ).toBe(false)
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

  it('records a started assessment while rejecting a concurrent skip', async () => {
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
    expect(saved).toMatchObject({ status: 'READY_TO_PLAN', activityId: activity.id })
  })

  it('retries unfinished plan deletion until Intervals removes its workout', async () => {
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
      await saveProviderApiKey(owner, 'INTERVALS', key)
      const draft = await createPlanDraft(owner, { goalId })
      const assessment = await startPrePlanAssessment(owner, { goalId, draftId: draft.id })
      const preview = await previewPrePlanAssessmentPublication(owner, {
        assessmentId: assessment.id,
      })
      await sendPrePlanAssessmentPublication(owner, {
        planId: assessment.id,
        expectedRevisionId: assessment.id,
        workoutId: assessment.id,
        reviewToken: preview.changes[0].reviewToken,
        confirm: true,
      })
      expect(provider.events.get(key)?.size).toBe(1)
      await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { scheduledDate: new Date('2020-01-01T00:00:00Z') },
      })
      const command = { assessmentId: assessment.id, draftId: draft.id, confirm: true }
      provider.control.rejectNextWrite = true
      await expect(deleteAssessmentSetup(owner, command)).rejects.toThrow(/retry deleting/i)
      expect(provider.events.get(key)?.size).toBe(1)
      expect((await getPlansOverview(owner)).assessments).toContainEqual(
        expect.objectContaining({ assessmentId: assessment.id, stage: 'deleting' }),
      )
      await expect(startPrePlanAssessment(owner, { goalId })).rejects.toThrow(/finish deleting/i)
      await expect(createPlanDraft(owner, { goalId })).rejects.toThrow(/finish deleting/i)
      await expect(deleteAssessmentSetup(other, command)).rejects.toThrow()
      await prisma.goal.update({ where: { id: goalId }, data: { archived: true } })
      expect((await getPlansOverview(owner)).assessments).toContainEqual(
        expect.objectContaining({ assessmentId: assessment.id, stage: 'deleting' }),
      )
      await expect(deleteAssessmentSetup(owner, command)).resolves.toEqual({ draftId: draft.id })
      expect(provider.events.get(key)?.size).toBe(0)
      expect(await prisma.goalAssessment.findUnique({ where: { id: assessment.id } })).toBeNull()
      expect(await prisma.planDraft.findUnique({ where: { id: draft.id } })).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      await provider.close()
    }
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
      const draft = await createPlanDraft(athlete, { goalId: goal.id })
      const today = healthLocalDay(new Date().toISOString(), draft.timezone)
      const exportCommand = {
        draftId: draft.id,
        expectedVersion: draft.version,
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
      expect(sent.status).toBe('SUCCESS')
      expect(provider.calls.some((call) => call.path.endsWith('/download.fit'))).toBe(false)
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
      expect(failedUpdate.status).toBe('FAILED')
      await expect(skipPrePlanAssessmentForGoal(athlete, goal.id)).rejects.toThrow(
        /complete your easy assessment/i,
      )
      // Exercise recovery of a skip saved by an older application version.
      await prisma.goalAssessment.update({
        where: { id: assessment.id },
        data: { status: 'SKIPPED' },
      })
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
      await expect(
        startPrePlanAssessment(athlete, { goalId: goal.id, restartSkipped: true }),
      ).rejects.toThrow('assessment cancellation is not confirmed')
      await expect(
        cancelPrePlanAssessmentPublication(athlete, assessment.id),
      ).resolves.toMatchObject({ status: 'SUCCESS' })
      expect(provider.events.get(key)?.size).toBe(0)
      await expect(issuePlanExport(athlete, exportCommand)).resolves.toMatchObject({
        requestId: expect.any(String),
      })
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      await provider.close()
    }
  })
  it('reschedules a missed assessment after reconciling its superseded write without shortening it', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-reconciled` } })
    const athlete = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const goal = await prisma.goal.create({
      data: {
        userId: athlete.userId,
        name: 'Reconciled assessment',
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
      await saveProviderApiKey(athlete, 'INTERVALS', `assessment-${randomUUID()}`)
      const draft = await createPlanDraft(athlete, { goalId: goal.id })
      await prisma.planDraft.update({
        where: { id: draft.id },
        data: { maxSessionMinutes: 20, timezone: 'UTC' },
      })
      const assessment = await startPrePlanAssessment(athlete, {
        goalId: goal.id,
        draftId: draft.id,
        continuousRunning: 'yes',
      })
      const originalDate = assessment.scheduledDate.toISOString().slice(0, 10)
      const preview = await previewPrePlanAssessmentPublication(athlete, {
        assessmentId: assessment.id,
      })
      provider.control.loseWriteResponse = true
      const uncertain = await sendPrePlanAssessmentPublication(athlete, {
        planId: assessment.id,
        expectedRevisionId: assessment.id,
        workoutId: assessment.id,
        reviewToken: preview.changes[0].reviewToken,
        confirm: true,
      })
      expect(uncertain.status).toBe('FAILED')
      await prisma.planDraft.update({ where: { id: draft.id }, data: { maxSessionMinutes: 10 } })
      const recovery = await previewPrePlanAssessmentPublication(athlete, {
        assessmentId: assessment.id,
      })
      expect(recovery.changes[0].recovery).toBeDefined()
      const reconciled = await sendPrePlanAssessmentPublication(athlete, {
        planId: assessment.id,
        expectedRevisionId: assessment.id,
        workoutId: assessment.id,
        reviewToken: recovery.changes[0].reviewToken,
        confirm: true,
      })
      expect(reconciled.status).toBe('FAILED')
      const receipt = await prisma.workoutPublication.findUniqueOrThrow({
        where: {
          userId_provider_localWorkoutId: {
            userId: athlete.userId,
            provider: 'INTERVALS',
            localWorkoutId: assessment.id,
          },
        },
      })
      expect(receipt).toMatchObject({
        pendingWrite: null,
        leaseToken: null,
        lastConfirmedPayload: receipt.payload,
      })
      const today = addHealthDays(originalDate, 1)
      const selectedDate = addHealthDays(originalDate, 2)
      const now = new Date(`${today}T12:00:00Z`)
      const command = {
        goalId: goal.id,
        assessmentId: assessment.id,
        expectedDate: originalDate,
        selectedDate,
      }
      await expect(preparePrePlanAssessmentPublication(other, command, now)).rejects.toThrow()
      const saved = await preparePrePlanAssessmentPublication(athlete, command, now)
      await expect(
        startPrePlanAssessment(athlete, { goalId: goal.id, draftId: draft.id }, now),
      ).rejects.toThrow(/at least 20 minutes/)
      const updated = await prisma.goalAssessment.findUniqueOrThrow({
        where: { id: saved.assessmentId },
      })
      expect(
        estimateWorkout(workoutDefinitionSchema.parse(updated.definition)).durationSeconds.max,
      ).toBe(1200)
      expect(updated.result).toMatchObject({
        missedSessions: [expect.objectContaining({ id: assessment.id, date: originalDate })],
      })
      expect(
        provider.calls.filter((call) => call.method === 'POST' && call.path === '/events/bulk'),
      ).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      await provider.close()
    }
  })

  it('keeps the assessment required after a publication failure before any remote write', async () => {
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
    await expect(skipPrePlanAssessmentForGoal(athlete, goal.id)).rejects.toThrow(
      /complete your easy assessment/i,
    )
    await expect(cancelPrePlanAssessmentPublication(athlete, assessment.id)).rejects.toThrow()
    await expect(openPlanExport(athlete, { goalId: goal.id })).rejects.toThrow(
      /complete your easy assessment/i,
    )
    expect(
      (await startPrePlanAssessment(athlete, { goalId: goal.id, restartSkipped: true })).status,
    ).toBe('PENDING')
  })
})
