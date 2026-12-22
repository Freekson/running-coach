import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { getPrismaClient } from '@/server/db/client'
import { getOwnerContext } from '@/server/authorization/ownership'
import { createPlanDraft } from './drafts'
import {
  preparePrePlanAssessmentPublication,
  recordPrePlanAssessmentActivity,
  startPrePlanAssessment,
} from './assessment/preplan'
import { previewPrePlanAssessmentPublication, previewRevisionPublication } from './publication'
import { issuePlanExport, openPlanExport, validatePlanExportArtifact } from './exchange/export'
import { previewPlanImport } from './exchange/import'
import { approvePlanImport } from './exchange/approve'
import { adaptiveMacroFixture } from './exchange/fixtures'
import { definitionFixture } from './fixtures'
import { defaultExportConsent } from '@/lib/plan-export'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { listApprovedPlans } from './refresh'
import { cleanupEndedPlan, endTrainingPlan } from './lifecycle'
import { getPlansOverview } from './overview'
import { getTrainingCalendar } from './calendar'
import { renameTrainingPlan } from './name'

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

describe.skipIf(!enabled)('one active plan per owner', () => {
  let prisma: PrismaClient
  const prefix = `single-plan-${randomUUID()}`
  let first: string
  let other: string
  let firstGoal: string
  let otherGoal: string

  beforeAll(async () => {
    prisma = await getPrismaClient()
    first = (await prisma.user.create({ data: { authSubject: `${prefix}-first` } })).id
    other = (await prisma.user.create({ data: { authSubject: `${prefix}-other` } })).id
    const goal = {
      name: 'Synthetic goal',
      type: 'COMPLETION',
      surface: 'ANY',
      distanceMeters: 5000,
    }
    firstGoal = (await prisma.goal.create({ data: { ...goal, userId: first } })).id
    otherGoal = (await prisma.goal.create({ data: { ...goal, userId: other } })).id
  }, 30000)

  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })

  it('serializes competing creations and permits a different owner and a replacement', async () => {
    const attempts = await Promise.allSettled([
      prisma.trainingPlan.create({ data: { userId: first, goalId: firstGoal } }),
      prisma.trainingPlan.create({ data: { userId: first, goalId: firstGoal } }),
    ])
    expect(attempts.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((item) => item.status === 'rejected')).toHaveLength(1)
    await expect(
      prisma.trainingPlan.create({ data: { userId: other, goalId: otherGoal } }),
    ).resolves.toMatchObject({ status: 'ACTIVE' })
    await prisma.trainingPlan.updateMany({
      where: { userId: first, status: 'ACTIVE' },
      data: { status: 'CANCELED', endedAt: new Date() },
    })
    await expect(
      prisma.trainingPlan.create({ data: { userId: first, goalId: firstGoal } }),
    ).resolves.toMatchObject({ status: 'ACTIVE' })
  })

  it('keeps assessment setups and their goals scoped to the same owner', async () => {
    await expect(
      prisma.planSetup.create({ data: { userId: first, goalId: otherGoal } }),
    ).rejects.toThrow()
    const setup = await prisma.planSetup.create({ data: { userId: first, goalId: firstGoal } })
    const workout = {
      setupId: setup.id,
      policyVersion: 'initial-assessment-v2',
      status: 'PENDING',
      scheduledDate: new Date('2090-01-01'),
      timezone: 'UTC',
      definition: {},
    }
    await expect(
      prisma.goalAssessment.create({ data: { ...workout, userId: other } }),
    ).rejects.toThrow()
    await expect(
      prisma.goalAssessment.create({ data: { ...workout, userId: first } }),
    ).resolves.toMatchObject({ setupId: setup.id })
  })

  it('enforces owner-scoped parent links independently of the goal', async () => {
    const foreignDraft = await prisma.planDraft.create({
      data: {
        userId: other,
        goalId: otherGoal,
        sessionsPerWeek: 1,
        availableWeekdays: [1],
        timezone: 'UTC',
      },
    })
    await expect(
      prisma.planSetup.create({
        data: { userId: first, goalId: firstGoal, draftId: foreignDraft.id },
      }),
    ).rejects.toThrow()

    const constraints = await prisma.$queryRaw<{ conname: string; definition: string }[]>`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname IN (
        'plan_setups_owner_draft_fkey', 'plan_exchange_requests_owner_draft_fkey',
        'plan_drafts_owner_plan_fkey', 'plan_revisions_owner_plan_fkey'
      )
    `
    expect(constraints).toHaveLength(4)
    for (const constraint of constraints) {
      expect(constraint.definition).toMatch(/FOREIGN KEY \(user_id, (draft_id|plan_id)\)/)
      expect(constraint.definition).toContain('REFERENCES')
      expect(constraint.definition).toContain('(user_id, id)')
    }
  })

  it('keeps general fitness independent of goals and enforces immutable purpose', async () => {
    await prisma.trainingPlan.updateMany({
      where: { userId: first, status: 'ACTIVE' },
      data: { status: 'CANCELED', endedAt: new Date() },
    })
    const plan = await prisma.trainingPlan.create({
      data: { userId: first, purpose: 'RUNNING_FITNESS' },
    })
    expect(plan.goalId).toBeNull()
    await expect(
      prisma.trainingPlan.create({ data: { userId: first, purpose: 'RUNNING_FITNESS' } }),
    ).rejects.toThrow()
    await expect(
      prisma.trainingPlan.update({
        where: { id: plan.id },
        data: { purpose: 'GOAL', goalId: firstGoal },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.trainingPlan.create({
        data: { userId: other, purpose: 'RUNNING_FITNESS', goalId: otherGoal },
      }),
    ).rejects.toThrow()
    const draft = await prisma.planDraft.create({
      data: {
        userId: first,
        purpose: 'RUNNING_FITNESS',
        planId: plan.id,
        sessionsPerWeek: 1,
        availableWeekdays: [1],
        timezone: 'UTC',
      },
    })
    await expect(
      prisma.planDraft.create({
        data: {
          userId: other,
          purpose: 'RUNNING_FITNESS',
          planId: plan.id,
          sessionsPerWeek: 1,
          availableWeekdays: [1],
          timezone: 'UTC',
        },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.planSetup.create({
        data: { userId: first, purpose: 'RUNNING_FITNESS', draftId: draft.id },
      }),
    ).resolves.toMatchObject({ goalId: null })
    await expect(
      prisma.planSetup.create({ data: { userId: other, goalId: otherGoal, draftId: draft.id } }),
    ).rejects.toThrow()
  })

  it('creates a general-fitness draft without creating or selecting a goal', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-fitness` } })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const draft = await createPlanDraft(owner, { purpose: 'RUNNING_FITNESS' })
    expect(draft).toMatchObject({ userId: user.id, goalId: null, purpose: 'RUNNING_FITNESS' })
    expect(await prisma.goal.count({ where: { userId: user.id } })).toBe(0)
    const assessment = await startPrePlanAssessment(owner, {
      purpose: 'RUNNING_FITNESS',
      draftId: draft.id,
    })
    expect(
      await prisma.planSetup.findUniqueOrThrow({ where: { id: assessment.setupId } }),
    ).toMatchObject({
      userId: user.id,
      purpose: 'RUNNING_FITNESS',
      goalId: null,
      draftId: draft.id,
    })
    const assessmentDate = assessment.scheduledDate.toISOString().slice(0, 10)
    await expect(
      preparePrePlanAssessmentPublication(owner, {
        goalId: null,
        assessmentId: assessment.id,
        selectedDate: assessmentDate,
        expectedDate: assessmentDate,
      }),
    ).resolves.toMatchObject({ scheduledDate: assessmentDate })
    await expect(
      previewPrePlanAssessmentPublication(owner, { assessmentId: assessment.id }),
    ).resolves.toBeDefined()
    const accountId = `${prefix}-garmin`
    await prisma.integrationConnection.create({
      data: {
        userId: user.id,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'CONNECTED',
        externalAccountId: accountId,
      },
    })
    const activity = await prisma.activity.create({
      data: {
        userId: user.id,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(1200000),
      },
    })
    await expect(
      recordPrePlanAssessmentActivity(owner, assessment.id, activity.id),
    ).resolves.toMatchObject({ status: 'READY_TO_PLAN' })
    expect((await getPlansOverview(owner)).assessments).toEqual([
      expect.objectContaining({
        assessmentId: assessment.id,
        goalId: null,
        goalName: 'Running fitness',
      }),
    ])
    const setup = await openPlanExport(owner, { goalId: null }, { initialOnly: true })
    expect(setup.draftId).toBe(draft.id)
    const start = addHealthDays(healthLocalDay(new Date().toISOString(), draft.timezone), 1)
    const end = addHealthDays(start, 13)
    const artifact = await issuePlanExport(owner, {
      draftId: draft.id,
      expectedVersion: draft.version,
      allowedDetailWindow: { startDate: start, endDate: end },
      consent: defaultExportConsent,
    })
    const request = JSON.parse(artifact.json).request
    expect(request).toMatchObject({ schemaVersion: 3, goal: null, purpose: 'RUNNING_FITNESS' })
    expect(artifact.sourceRevision).toBeDefined()
    await expect(
      validatePlanExportArtifact(owner, {
        requestId: artifact.requestId,
        sourceRevision: artifact.sourceRevision,
      }),
    ).resolves.toMatchObject({ requestId: artifact.requestId })
    const scheduledDate = Array.from({ length: 14 }, (_, offset) =>
      addHealthDays(start, offset),
    ).find((date) => draft.availableWeekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay()))
    if (!scheduledDate) throw new Error('Missing available training day')
    const response = JSON.stringify({
      schemaVersion: 3,
      mode: 'initial',
      requestId: artifact.requestId,
      draftVersion: draft.version,
      macroPlan: adaptiveMacroFixture(start),
      detailWindow: { startDate: start, endDate: end },
      workouts: [{ workoutId: randomUUID(), scheduledDate, definition: definitionFixture }],
    })
    const command = { goalId: null, draftId: draft.id, requestId: artifact.requestId }
    const foreignOwner = getOwnerContext({ id: other, role: 'USER', email: null })
    expect(await previewPlanImport(foreignOwner, command, response)).toMatchObject({ valid: false })
    await expect(
      approvePlanImport(foreignOwner, { ...command, approve: true }, response),
    ).resolves.toMatchObject({ approved: false })
    const preview = await previewPlanImport(owner, command, response)
    if (!preview.valid) throw new Error(JSON.stringify(preview.errors))
    const approved = await approvePlanImport(
      owner,
      {
        ...command,
        approve: true,
        acknowledgedWarningIds: preview.preview.warnings.map((warning) => warning.id),
        warningRationale: 'Reviewed synthetic workout',
      },
      response,
      '  My fitness plan  ',
    )
    expect(approved).toMatchObject({ approved: true })
    if (!approved.approved) throw new Error('Fitness plan was not approved')
    expect(
      await prisma.trainingPlan.findFirstOrThrow({ where: { userId: user.id } }),
    ).toMatchObject({
      purpose: 'RUNNING_FITNESS',
      goalId: null,
      name: 'My fitness plan',
    })
    const beforeRename = await prisma.planRevision.findMany({ where: { planId: approved.planId } })
    const beforeWorkouts = await prisma.plannedWorkout.findMany({
      where: { planId: approved.planId },
    })
    await expect(
      renameTrainingPlan(foreignOwner, { planId: approved.planId, name: 'Someone else' }),
    ).rejects.toThrow('Resource not found')
    await renameTrainingPlan(owner, { planId: approved.planId, name: '  New name  ' })
    expect(
      await prisma.trainingPlan.findUniqueOrThrow({ where: { id: approved.planId } }),
    ).toMatchObject({
      name: 'New name',
      currentRevisionId: approved.revisionId,
    })
    expect(await prisma.planRevision.findMany({ where: { planId: approved.planId } })).toEqual(
      beforeRename,
    )
    expect(await prisma.plannedWorkout.findMany({ where: { planId: approved.planId } })).toEqual(
      beforeWorkouts,
    )
    expect((await getPlansOverview(owner)).plans[0]).toMatchObject({ name: 'New name' })
    await renameTrainingPlan(owner, { planId: approved.planId, name: '   ' })
    expect(
      await prisma.trainingPlan.findUniqueOrThrow({ where: { id: approved.planId } }),
    ).toMatchObject({ name: null })
    expect((await getPlansOverview(owner)).plans).toEqual([
      expect.objectContaining({ id: approved.planId, goalId: null, goalName: 'Running fitness' }),
    ])
    await expect(
      previewRevisionPublication(owner, {
        planId: approved.planId,
        expectedRevisionId: approved.revisionId,
      }),
    ).resolves.toBeDefined()
    const calendar = await getTrainingCalendar(
      owner,
      { date: scheduledDate, view: 'week' },
      new Date(),
      'UTC',
    )
    expect(
      calendar.days
        .flatMap((day) => day.workouts)
        .some((workout) => workout.planId === approved.planId),
    ).toBe(true)
    expect(await listApprovedPlans(owner)).toEqual([
      expect.objectContaining({ id: approved.planId, goalId: null, goalName: 'Running fitness' }),
    ])
    const refresh = await openPlanExport(
      owner,
      { goalId: null },
      {
        planId: approved.planId,
        expectedRevisionId: approved.revisionId,
      },
    )
    const refreshArtifact = await issuePlanExport(owner, {
      draftId: refresh.draftId,
      expectedVersion: refresh.version,
      allowedDetailWindow: { startDate: start, endDate: end },
      consent: defaultExportConsent,
    })
    const refreshRequest = JSON.parse(refreshArtifact.json).request
    expect(refreshRequest).toMatchObject({ schemaVersion: 3, goal: null, mode: 'refresh' })
    const refreshResponse = JSON.stringify({
      schemaVersion: 3,
      mode: 'refresh',
      requestId: refreshArtifact.requestId,
      draftVersion: refresh.version,
      baseRevisionId: approved.revisionId,
      baseRevisionNumber: approved.revisionNumber,
      macroPlan: adaptiveMacroFixture(start),
      detailWindow: { startDate: start, endDate: end },
      operations: [],
    })
    const refreshCommand = {
      goalId: null,
      draftId: refresh.draftId,
      requestId: refreshArtifact.requestId,
    }
    const refreshPreview = await previewPlanImport(owner, refreshCommand, refreshResponse)
    if (!refreshPreview.valid) throw new Error(JSON.stringify(refreshPreview.errors))
    const refreshed = await approvePlanImport(
      owner,
      {
        ...refreshCommand,
        approve: true,
        acknowledgedWarningIds: refreshPreview.preview.warnings.map((warning) => warning.id),
        warningRationale: 'Reviewed synthetic update',
      },
      refreshResponse,
    )
    expect(refreshed).toMatchObject({ approved: true, planId: approved.planId, revisionNumber: 2 })
    await expect(createPlanDraft(owner, { purpose: 'RUNNING_FITNESS' })).rejects.toThrow(
      'already have an active plan',
    )
    if (!refreshed.approved) throw new Error('Fitness update was not approved')
    await endTrainingPlan(owner, {
      planId: refreshed.planId,
      expectedRevisionId: refreshed.revisionId,
      status: 'CANCELED',
      removeRemoteWorkouts: true,
      confirm: true,
    })
    await expect(
      cleanupEndedPlan(owner, {
        planId: refreshed.planId,
        expectedRevisionId: refreshed.revisionId,
        confirm: true,
      }),
    ).resolves.toEqual({ finished: true })
    await expect(createPlanDraft(owner, { purpose: 'RUNNING_FITNESS' })).resolves.toMatchObject({
      goalId: null,
    })
  })

  it('starts fitness assessment before a draft and binds the recorded result to the new draft', async () => {
    const user = await prisma.user.create({ data: { authSubject: `${prefix}-assessment-first` } })
    const owner = getOwnerContext({ id: user.id, role: 'USER', email: null })
    const assessment = await startPrePlanAssessment(owner, { purpose: 'RUNNING_FITNESS' })
    const accountId = `${prefix}-assessment-first-garmin`
    await prisma.integrationConnection.create({
      data: {
        userId: user.id,
        provider: 'GARMIN',
        authMethod: 'API_KEY',
        status: 'CONNECTED',
        externalAccountId: accountId,
      },
    })
    const activity = await prisma.activity.create({
      data: {
        userId: user.id,
        sourceProvider: 'GARMIN',
        garminAccountId: accountId,
        sportType: 'RUNNING',
        startedAt: new Date(),
        listStartedAt: new Date(),
        totalMs: BigInt(1200000),
      },
    })
    await recordPrePlanAssessmentActivity(owner, assessment.id, activity.id)
    const setup = await openPlanExport(owner, { goalId: null }, { initialOnly: true })
    expect(
      await prisma.planSetup.findUniqueOrThrow({ where: { id: assessment.setupId } }),
    ).toMatchObject({
      purpose: 'RUNNING_FITNESS',
      goalId: null,
      draftId: setup.draftId,
    })
    expect(await prisma.goal.count({ where: { userId: user.id } })).toBe(0)
  })
})
