import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPrismaClient } from '@/server/db/client'
import {
  getOwnerContext,
  InvalidOwnerContextError,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { createPlanDraft, getPlanDraft, updatePlanDraftConstraints } from './drafts'
import {
  approvePlanDraft,
  createPlanRefreshDraft,
  getPlanRevision,
  getTrainingPlan,
  listPlanRevisions,
  lockPlannedWorkout,
  saveGeneratedPlan,
  validateGeneratedPlan,
} from './revisions'
import { PlanConflictError, PlanStateError, TerminalPlanError } from './transaction'
import { PlanValidationError, type PlanContent } from './content'
import { constraintsFixture, contentFixture } from './fixtures'
import { adaptiveMacroFixture } from './exchange/fixtures'
import { getGoal } from '@/server/goals/goals'
import { reconcilePlanCompletion } from './automatic-completion'
import { getPlansOverview } from './overview'
import { readPlanDraftResume } from './exchange/resume'
import { cleanupEndedPlan, deletePlanDraft, endTrainingPlan } from './lifecycle'
import { skipCalendarWorkout } from './calendar-skip'
import { getTrainingCalendar } from './calendar'
import { getPlanReminders } from './reminders'
import { listApprovedPlans } from './refresh'
import {
  readApprovedPlanWorkout,
  readTerminalCleanupWorkout,
  previewRevisionPublication,
  sendRevisionPublication,
} from './publication'
import { publicationProviderFixture } from '@/server/intervals/publication.fixtures'
import { saveProviderApiKey, disconnectProvider } from '@/server/provider/vault'
import { seedRecordedAssessment } from './assessment/preplan.integration.fixtures'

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

describe.skipIf(!enabled)('RUN-33 immutable plans and ownership in PostgreSQL', () => {
  let prisma: PrismaClient
  const prefix = `run33-${randomUUID()}`
  let owner: OwnerContext, other: OwnerContext
  let goalId: string, otherGoalId: string
  beforeAll(async () => {
    prisma = await getPrismaClient()
  }, 30000)
  beforeEach(async () => {
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-${randomUUID()}` } })
    const b = await prisma.user.create({
      data: { authSubject: `${prefix}-${randomUUID()}`, role: 'ADMIN' },
    })
    owner = getOwnerContext({ id: a.id, role: 'USER', email: null })
    other = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
    for (const user of [a, b]) {
      await prisma.integrationConnection.create({
        data: {
          userId: user.id,
          provider: 'GARMIN',
          authMethod: 'API_KEY',
          status: 'CONNECTED',
          externalAccountId: `${prefix}-${user.id}`,
        },
      })
    }
    const data = {
      name: 'Synthetic long goal',
      type: 'COMPLETION',
      distanceMeters: 12500,
      surface: 'ANY',
      targetDate: new Date('2090-03-31'),
    }
    goalId = (await prisma.goal.create({ data: { ...data, userId: a.id } })).id
    otherGoalId = (await prisma.goal.create({ data: { ...data, userId: b.id } })).id
  }, 30000)
  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { authSubject: { startsWith: prefix } } })
    await prisma.$disconnect()
  })

  async function initial(content: PlanContent = contentFixture(), who = owner, goal = goalId) {
    const draft = await createPlanDraft(who, { goalId: goal, constraints: constraintsFixture })
    return validate(draft.id, 0, content, who)
  }
  async function validate(draftId: string, version: number, content: PlanContent, who = owner) {
    const draft = await prisma.planDraft.findFirst({
      where: { id: draftId.toLowerCase(), userId: who.userId },
    })
    if (draft && !draft.baseRevisionId) {
      const existing = await prisma.goalAssessment.findFirst({
        where: { userId: who.userId, setup: { draftId: draft.id }, status: 'READY_TO_PLAN' },
      })
      if (!existing) {
        const activity = await prisma.activity.create({
          data: {
            userId: who.userId,
            sourceProvider: 'GARMIN',
            garminAccountId: `${prefix}-${who.userId}`,
            sportType: 'RUNNING',
            startedAt: new Date(),
            listStartedAt: new Date(),
            totalMs: BigInt(120000),
            distanceMeters: 300,
          },
        })
        await prisma.goalAssessment.create({
          data: {
            userId: who.userId,
            setupId: (
              await prisma.planSetup.create({
                data: { userId: who.userId, goalId: draft.goalId, draftId: draft.id },
              })
            ).id,
            policyVersion: 'initial-assessment-v2',
            status: 'READY_TO_PLAN',
            scheduledDate: new Date(),
            timezone: 'UTC',
            definition: contentFixture().workouts[0].definition,
            activityId: activity.id,
          },
        })
      }
    }
    const generated = await saveGeneratedPlan(who, { draftId, expectedVersion: version }, content)
    return validateGeneratedPlan(who, { draftId, expectedVersion: generated.version })
  }
  async function approved(content: PlanContent = contentFixture(), who = owner, goal = goalId) {
    const draft = await initial(content, who, goal)
    return approvePlanDraft(who, {
      draftId: draft.id,
      expectedVersion: draft.version,
      expectedRevisionId: null,
      approve: true,
    })
  }

  async function cancelAndClean(plan: { planId: string; id: string }, who = owner) {
    await endTrainingPlan(who, {
      planId: plan.planId,
      expectedRevisionId: plan.id,
      status: 'CANCELED',
      removeRemoteWorkouts: true,
      confirm: true,
    })
    expect(
      await cleanupEndedPlan(who, {
        planId: plan.planId,
        expectedRevisionId: plan.id,
        confirm: true,
      }),
    ).toEqual({ finished: true })
  }

  it('does not approve an existing initial draft while a skipped assessment cancellation is unresolved', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic cancellation goal',
        type: 'COMPLETION',
        distanceMeters: 12500,
        surface: 'ANY',
        targetDate: new Date('2090-03-31'),
      },
    })
    const draft = await initial(contentFixture(), owner, goal.id)
    const existingAssessment = await prisma.goalAssessment.findFirstOrThrow({
      where: { userId: owner.userId, setup: { goalId: goal.id } },
      orderBy: { createdAt: 'desc' },
    })
    const assessment = await prisma.goalAssessment.update({
      where: { userId_id: { userId: owner.userId, id: existingAssessment.id } },
      data: { status: 'SKIPPED' },
    })
    const receipt = await prisma.workoutPublication.create({
      data: {
        userId: owner.userId,
        localWorkoutId: assessment.id,
        approvedRevisionId: assessment.id,
        publishRevision: 1,
        operation: 'CANCEL',
        status: 'FAILED',
        attemptCount: 1,
        remoteEventId: 123,
        externalId: `assessment-${assessment.id}`,
        payloadHash: 'a'.repeat(64),
        payload: {},
      },
    })
    const command = {
      draftId: draft.id,
      expectedVersion: draft.version,
      expectedRevisionId: null,
      approve: true,
    }
    await expect(approvePlanDraft(owner, command)).rejects.toThrow(
      'assessment cancellation is not confirmed',
    )
    expect(
      await prisma.trainingPlan.count({ where: { userId: owner.userId, goalId: goal.id } }),
    ).toBe(0)
    await prisma.workoutPublication.update({
      where: { id: receipt.id },
      data: { status: 'SUCCESS' },
    })
    await expect(approvePlanDraft(owner, command)).resolves.toHaveProperty('id')
  })

  it('keeps a completed UTC volume Plan completed after the profile timezone changes', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic fixed-zone volume',
        type: 'VOLUME',
        distanceMeters: 50000,
        measurementWindow: 'WEEK',
        surface: 'ANY',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
    })
    const revision = await approved(contentFixture(), owner, goal.id)
    const profile = await prisma.athleteProfile.findUnique({ where: { userId: owner.userId } })
    const activityIds: string[] = []
    try {
      for (const startedAt of ['2026-11-16T12:00:00Z', '2026-11-22T23:30:00Z']) {
        activityIds.push(
          (
            await prisma.activity.create({
              data: {
                userId: owner.userId,
                sourceProvider: 'MANUAL',
                sportType: 'RUNNING',
                startedAt: new Date(startedAt),
                listStartedAt: new Date(startedAt),
                distanceMeters: 25000,
                elapsedMs: BigInt(7200000),
              },
            })
          ).id,
        )
      }
      const before = await getTrainingPlan(owner, revision.planId)
      expect(before.status).toBe('COMPLETED')
      await prisma.athleteProfile.upsert({
        where: { userId: owner.userId },
        create: { userId: owner.userId, preferredTimezone: 'Europe/Berlin' },
        update: { preferredTimezone: 'Europe/Berlin' },
      })
      expect(await getTrainingPlan(owner, revision.planId)).toMatchObject({
        status: 'COMPLETED',
        endedAt: before.endedAt,
        currentRevisionId: revision.id,
      })
    } finally {
      await prisma.activity.deleteMany({ where: { id: { in: activityIds } } })
      if (profile)
        await prisma.athleteProfile.update({
          where: { userId: owner.userId },
          data: { preferredTimezone: profile.preferredTimezone },
        })
      else await prisma.athleteProfile.deleteMany({ where: { userId: owner.userId } })
    }
  })

  it('rejects changing the Plan start through direct draft validation when the saved start constraint is null', async () => {
    const draft = await createPlanDraft(owner, {
      goalId,
      constraints: { ...constraintsFixture, startDate: null },
    })
    const validated = await validate(draft.id, draft.version, contentFixture())
    const first = await approvePlanDraft(owner, {
      draftId: validated.id,
      expectedVersion: validated.version,
      expectedRevisionId: null,
      approve: true,
    })
    const before = await getPlanRevision(owner, first.planId, first.id)
    const refresh = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: refresh.id, expectedVersion: refresh.version },
      { ...contentFixture(), schemaVersion: 2, macroPlan: adaptiveMacroFixture('2089-01-01') },
    )
    await expect(
      validateGeneratedPlan(owner, { draftId: generated.id, expectedVersion: generated.version }),
    ).rejects.toThrow('preserve the approved Plan start')
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(before)
    expect((await listPlanRevisions(owner, first.planId)).map((revision) => revision.id)).toEqual([
      first.id,
    ])
  })

  it('lists only the current owner plans and recoverable drafts, including a different admin', async () => {
    const saved = await approved()
    const foreign = await initial(contentFixture(), other, otherGoalId)
    const ownedList = await getPlansOverview(owner)
    const adminList = await getPlansOverview(other)
    expect(ownedList.plans.some((plan) => plan.id === saved.planId)).toBe(true)
    expect(ownedList.drafts.some((draft) => draft.id === foreign.id)).toBe(false)
    expect(adminList.plans.some((plan) => plan.id === saved.planId)).toBe(false)
    expect(adminList.drafts.some((draft) => draft.id === foreign.id)).toBe(true)
  })
  it('rejects manual completion of an adaptive Plan without changing its status, Goal or approved history', async () => {
    const content: PlanContent = {
      ...contentFixture(),
      schemaVersion: 2,
      macroPlan: adaptiveMacroFixture('2090-01-01'),
    }
    const revision = await approved(content)
    const before = await getPlanRevision(owner, revision.planId, revision.id)
    const command = {
      planId: revision.planId,
      expectedRevisionId: revision.id,
      status: 'COMPLETED',
      removeRemoteWorkouts: false,
      confirm: true,
    }
    await expect(endTrainingPlan(other, command)).rejects.toThrow()
    await expect(endTrainingPlan({ userId: owner.userId }, command)).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )
    await expect(endTrainingPlan(owner, command)).rejects.toThrow()
    expect(await getTrainingPlan(owner, revision.planId)).toMatchObject({
      status: 'ACTIVE',
      completionSource: null,
      endedAt: null,
    })
    expect((await getGoal(owner, goalId)).legacyTargetDate).toBe('2090-03-31')
    expect(await getPlanRevision(owner, revision.planId, revision.id)).toEqual(before)
    await expect(approved({ ...content, workouts: contentFixture().workouts })).rejects.toThrow(
      /already have an active plan/i,
    )
    expect((await getGoal(owner, goalId)).archived).toBe(false)
  })

  it.each([1, 2])(
    'reconciles unsupported manual completion against actual evidence for v%s Plans',
    async (schemaVersion) => {
      const content: PlanContent =
        schemaVersion === 1
          ? contentFixture()
          : {
              ...contentFixture(),
              schemaVersion: 2,
              macroPlan: adaptiveMacroFixture('2090-01-01'),
            }
      const revision = await approved(content)
      const before = await getPlanRevision(owner, revision.planId, revision.id)
      await prisma.trainingPlan.update({
        where: { id: revision.planId },
        data: { status: 'COMPLETED', completionSource: 'USER', endedAt: new Date() },
      })
      expect(await getTrainingPlan(owner, revision.planId)).toMatchObject({
        status: 'ACTIVE',
        completionSource: null,
        endedAt: null,
      })
      expect(await getPlanRevision(owner, revision.planId, revision.id)).toEqual(before)
    },
  )

  it('maintains independent constraints and never writes profile defaults', async () => {
    const profileBefore = await prisma.athleteProfile.findUnique({
      where: { userId: owner.userId },
    })
    const a = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
    const b = await createPlanDraft(owner, {
      goalId,
      constraints: { ...constraintsFixture, sessionsPerWeek: 2 },
    })
    await updatePlanDraftConstraints(owner, b.id, { ...constraintsFixture, sessionsPerWeek: 1 }, 0)
    expect((await getPlanDraft(owner, a.id)).constraints.sessionsPerWeek).toBe(3)
    expect((await getPlanDraft(owner, b.id)).constraints.sessionsPerWeek).toBe(1)
    expect(await prisma.athleteProfile.findUnique({ where: { userId: owner.userId } })).toEqual(
      profileBefore,
    )
  })

  it('rejects case-variant duplicate workout IDs before approval', async () => {
    const c = contentFixture()
    c.workouts.push({ ...c.workouts[0], workoutId: c.workouts[0].workoutId.toUpperCase() })
    const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
    await seedRecordedAssessment(prisma, owner, goalId)
    const generated = await saveGeneratedPlan(owner, { draftId: draft.id, expectedVersion: 0 }, c)
    await expect(
      validateGeneratedPlan(owner, { draftId: draft.id, expectedVersion: generated.version }),
    ).rejects.toBeInstanceOf(PlanValidationError)
    expect((await getPlanDraft(owner, draft.id)).state).toBe('GENERATED')
    expect(await prisma.planRevision.count({ where: { sourceDraftId: draft.id } })).toBe(0)
  })

  it('accepts uppercase IDs while preserving a single logical workout through refresh and locking', async () => {
    const c = contentFixture()
    const workoutId = c.workouts[0].workoutId
    c.workouts[0].workoutId = workoutId.toUpperCase()
    const first = await approved(c)
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId.toUpperCase(),
      baseRevisionId: first.id.toUpperCase(),
    })
    c.workouts[0].scheduledDate = '2090-01-06'
    const ready = await validate(draft.id.toUpperCase(), 0, c)
    const second = await approvePlanDraft(owner, {
      draftId: ready.id.toUpperCase(),
      expectedVersion: ready.version,
      expectedRevisionId: first.id.toUpperCase(),
      approve: true,
    })
    expect(
      (await getPlanRevision(owner, first.planId.toUpperCase(), second.id.toUpperCase())).workouts,
    ).toMatchObject([{ workoutId, scheduledDate: new Date('2090-01-06') }])
    expect(await prisma.plannedWorkout.count({ where: { planId: first.planId } })).toBe(1)
    await lockPlannedWorkout(owner, {
      planId: first.planId.toUpperCase(),
      expectedRevisionId: second.id.toUpperCase(),
      workoutId: workoutId.toUpperCase(),
      completed: true,
    })
    await expect(getTrainingPlan(other, first.planId.toUpperCase())).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
  })

  it('validates omitted future sessions and permits moving one into the shortened horizon', async () => {
    const privateGoal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic moving event',
        type: 'COMPLETION',
        distanceMeters: 12500,
        surface: 'ANY',
        targetDate: new Date('2090-03-31'),
      },
    })
    const c = contentFixture()
    c.workouts[0].scheduledDate = '2090-01-27'
    const first = await approved(c, owner, privateGoal.id)
    const original = await getPlanRevision(owner, first.planId, first.id)
    await prisma.goal.update({
      where: { id: privateGoal.id },
      data: { targetDate: new Date('2090-01-20') },
    })
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    c.macroPlan.endDate = '2090-01-20'
    c.macroPlan.phases[0].endDate = '2090-01-20'
    c.detailWindow.endDate = '2090-01-14'
    c.workouts = []
    const generated = await saveGeneratedPlan(owner, { draftId: draft.id, expectedVersion: 0 }, c)
    const withoutFutureWorkouts = await validateGeneratedPlan(owner, {
      draftId: draft.id,
      expectedVersion: generated.version,
    })
    expect(withoutFutureWorkouts.state).toBe('VALIDATED')
    expect((await getTrainingPlan(owner, first.planId)).currentRevisionId).toBe(first.id)
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(original)
    expect(await listPlanRevisions(owner, first.planId)).toHaveLength(1)
    c.workouts = [
      {
        workoutId: original.workouts[0].workoutId,
        scheduledDate: '2090-01-10',
        definition: contentFixture().workouts[0].definition,
        cancelled: false,
      },
    ]
    const ready = await validate(draft.id, withoutFutureWorkouts.version, c)
    const next = await approvePlanDraft(owner, {
      draftId: draft.id,
      expectedVersion: ready.version,
      expectedRevisionId: first.id,
      approve: true,
    })
    expect((await getPlanRevision(owner, first.planId, next.id)).workouts).toMatchObject([
      {
        workoutId: original.workouts[0].workoutId,
        scheduledDate: new Date('2090-01-10'),
        cancelled: false,
      },
    ])
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(original)
  })

  it('requires explicit approval after generation and validation', async () => {
    const draft = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
    await seedRecordedAssessment(prisma, owner, goalId)
    const command = {
      draftId: draft.id,
      expectedVersion: 0,
      expectedRevisionId: null,
      approve: true,
    }
    await expect(approvePlanDraft(owner, command)).rejects.toBeInstanceOf(PlanStateError)
    const generated = await saveGeneratedPlan(
      owner,
      { draftId: draft.id, expectedVersion: 0 },
      contentFixture(),
    )
    expect(generated.state).toBe('GENERATED')
    await expect(
      approvePlanDraft(owner, { ...command, expectedVersion: generated.version }),
    ).rejects.toBeInstanceOf(PlanStateError)
    expect(await prisma.planRevision.count({ where: { sourceDraftId: draft.id } })).toBe(0)
    const validated = await validateGeneratedPlan(owner, {
      draftId: draft.id,
      expectedVersion: generated.version,
    })
    await expect(
      approvePlanDraft(owner, { ...command, expectedVersion: validated.version, approve: false }),
    ).rejects.toThrow()
    const before = await prisma.workoutPublication.count({ where: { userId: owner.userId } })
    const revision = await approvePlanDraft(owner, {
      ...command,
      expectedVersion: validated.version,
    })
    expect(
      (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: revision.planId } }))
        .currentRevisionId,
    ).toBe(revision.id)
    expect((await getPlanDraft(owner, draft.id)).state).toBe('APPROVED')
    expect(await prisma.workoutPublication.count({ where: { userId: owner.userId } })).toBe(before)
    await expect(
      updatePlanDraftConstraints(owner, draft.id, constraintsFixture, validated.version + 1),
    ).rejects.toBeInstanceOf(PlanStateError)
  })

  it('invalidates generated content and validation after a constraints edit', async () => {
    const draft = await initial()
    const updated = await updatePlanDraftConstraints(
      owner,
      draft.id,
      { ...constraintsFixture, sessionsPerWeek: 2 },
      draft.version,
    )
    expect(updated).toMatchObject({ state: 'DRAFT', content: null, version: draft.version + 1 })
    await expect(
      saveGeneratedPlan(
        owner,
        { draftId: draft.id, expectedVersion: draft.version },
        contentFixture(),
      ),
    ).rejects.toBeInstanceOf(PlanConflictError)
  })

  it('stores immutable full membership, cancels omitted future sessions and extends the detail window', async () => {
    const c = contentFixture()
    const stableId = c.workouts[0].workoutId
    c.workouts.push({ ...c.workouts[0], workoutId: randomUUID(), scheduledDate: '2090-01-20' })
    const first = await approved(c)
    const firstSnapshot = await getPlanRevision(owner, first.planId, first.id)
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const next = contentFixture()
    next.detailWindow = { startDate: '2090-01-15', endDate: '2090-02-11' }
    next.workouts = [{ ...c.workouts[0], scheduledDate: '2090-01-16' }]
    const ready = await validate(draft.id, 0, next)
    const second = await approvePlanDraft(owner, {
      draftId: ready.id,
      expectedVersion: ready.version,
      expectedRevisionId: first.id,
      approve: true,
    })
    const snapshot = await getPlanRevision(owner, first.planId, second.id)
    expect(
      snapshot.workouts
        .find((w) => w.workoutId === stableId)
        ?.scheduledDate.toISOString()
        .slice(0, 10),
    ).toBe('2090-01-16')
    expect(snapshot.workouts.find((w) => w.workoutId === c.workouts[1].workoutId)?.cancelled).toBe(
      true,
    )
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(firstSnapshot)
    expect((await listPlanRevisions(owner, first.planId)).map((r) => r.revisionNumber)).toEqual([
      2, 1,
    ])
    expect(await prisma.plannedWorkout.count({ where: { planId: first.planId } })).toBe(2)
  })

  it.each([false, true])(
    'preserves locked/completed sessions (completed=%s)',
    async (completed) => {
      const c = contentFixture()
      const first = await approved(c)
      await lockPlannedWorkout(owner, {
        planId: first.planId,
        expectedRevisionId: first.id,
        workoutId: c.workouts[0].workoutId,
        completed,
      })
      const draft = await createPlanRefreshDraft(owner, {
        planId: first.planId,
        baseRevisionId: first.id,
      })
      const changed = structuredClone(c)
      changed.workouts[0].definition.name = 'Unsafe change'
      const generated = await saveGeneratedPlan(
        owner,
        { draftId: draft.id, expectedVersion: 0 },
        changed,
      )
      await expect(
        validateGeneratedPlan(owner, { draftId: draft.id, expectedVersion: generated.version }),
      ).rejects.toBeInstanceOf(PlanValidationError)
      const omitted = await validate(draft.id, generated.version, { ...c, workouts: [] })
      const revision = await approvePlanDraft(owner, {
        draftId: draft.id,
        expectedVersion: omitted.version,
        expectedRevisionId: first.id,
        approve: true,
      })
      expect((await getPlanRevision(owner, first.planId, revision.id)).workouts[0]).toMatchObject({
        workoutId: c.workouts[0].workoutId,
        cancelled: false,
        definition: c.workouts[0].definition,
      })
    },
  )

  it('rechecks locks acquired after validation and rolls back approval', async () => {
    const c = contentFixture(),
      first = await approved(c)
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    c.workouts[0].definition.name = 'Later change'
    const ready = await validate(draft.id, 0, c)
    await lockPlannedWorkout(owner, {
      planId: first.planId,
      expectedRevisionId: first.id,
      workoutId: c.workouts[0].workoutId,
      completed: true,
    })
    await expect(
      approvePlanDraft(owner, {
        draftId: ready.id,
        expectedVersion: ready.version,
        expectedRevisionId: first.id,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(PlanValidationError)
    expect(await listPlanRevisions(owner, first.planId)).toHaveLength(1)
  })

  it('allows only one concurrent approval and rejects stale refresh bases', async () => {
    const first = await approved()
    const a = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const b = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    expect(b.id).toBe(a.id)
    const ready = await validate(a.id, 0, contentFixture())
    const results = await Promise.allSettled(
      [ready, ready].map((d) =>
        approvePlanDraft(owner, {
          draftId: d.id,
          expectedVersion: d.version,
          expectedRevisionId: first.id,
          approve: true,
        }),
      ),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    for (const r of results)
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(PlanConflictError)
    expect(await listPlanRevisions(owner, first.planId)).toHaveLength(2)
    await expect(
      createPlanRefreshDraft(owner, { planId: first.planId, baseRevisionId: first.id }),
    ).rejects.toBeInstanceOf(PlanConflictError)
  })

  it('atomically rejects concurrent initial approval of the same draft', async () => {
    const draft = await initial()
    const planCount = await prisma.trainingPlan.count({ where: { userId: owner.userId } })
    const command = {
      draftId: draft.id,
      expectedVersion: draft.version,
      expectedRevisionId: null,
      approve: true,
    }
    const results = await Promise.allSettled([
      approvePlanDraft(owner, command),
      approvePlanDraft(owner, command),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await prisma.planRevision.count({ where: { sourceDraftId: draft.id } })).toBe(1)
    expect(await prisma.trainingPlan.count({ where: { userId: owner.userId } })).toBe(planCount + 1)
  })

  it('rejects cross-owner and mismatched nested plan, goal, draft and workout associations', async () => {
    const c = contentFixture()
    const a = await approved(c),
      b = await approved(contentFixture(), other, otherGoalId)
    await cancelAndClean(b, other)
    const draft = await createPlanRefreshDraft(owner, { planId: a.planId, baseRevisionId: a.id })
    const denied = [
      () => createPlanDraft(owner, { goalId: otherGoalId }),
      () => getPlanDraft(other, draft.id),
      () =>
        saveGeneratedPlan(
          other,
          { draftId: draft.id, expectedVersion: draft.version },
          contentFixture(),
        ),
      () => validateGeneratedPlan(other, { draftId: draft.id, expectedVersion: draft.version }),
      () =>
        approvePlanDraft(other, {
          draftId: draft.id,
          expectedVersion: draft.version,
          expectedRevisionId: null,
          approve: true,
        }),
      () => createPlanRefreshDraft(other, { planId: a.planId, baseRevisionId: a.id }),
      () => createPlanRefreshDraft(owner, { planId: a.planId, baseRevisionId: b.id }),
      () => getPlanRevision(other, a.planId, a.id),
      () => getTrainingPlan(other, a.planId),
      () => getPlanRevision(owner, a.planId, b.id),
      () => listPlanRevisions(other, a.planId),
      () =>
        lockPlannedWorkout(other, {
          planId: a.planId,
          expectedRevisionId: a.id,
          workoutId: c.workouts[0].workoutId,
          completed: true,
        }),
      () =>
        lockPlannedWorkout(owner, {
          planId: b.planId,
          expectedRevisionId: b.id,
          workoutId: c.workouts[0].workoutId,
          completed: true,
        }),
    ]
    for (const run of denied) await expect(run()).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(
      prisma.planDraft.create({
        data: { userId: owner.userId, goalId: otherGoalId, ...constraintsFixture, startDate: null },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.planDraft.create({
        data: {
          userId: owner.userId,
          goalId,
          planId: b.planId,
          ...constraintsFixture,
          startDate: null,
        },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.trainingPlan.update({ where: { id: a.planId }, data: { currentRevisionId: b.id } }),
    ).rejects.toThrow()
    const stolen = contentFixture()
    stolen.workouts[0].workoutId = c.workouts[0].workoutId
    const stolenDraft = await createPlanDraft(other, {
      goalId: otherGoalId,
      constraints: constraintsFixture,
    })
    await seedRecordedAssessment(prisma, other, otherGoalId)
    const generated = await saveGeneratedPlan(
      other,
      {
        draftId: stolenDraft.id,
        expectedVersion: 0,
      },
      stolen,
    )
    await expect(
      validateGeneratedPlan(other, { draftId: generated.id, expectedVersion: generated.version }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
  })

  it('requires an issued authenticated owner on every persistence entry point', async () => {
    const forged = { userId: owner.userId },
      id = randomUUID()
    const denied = [
      () => createPlanDraft(forged, { goalId }),
      () => getPlanDraft(forged, id),
      () => updatePlanDraftConstraints(forged, id, constraintsFixture, 0),
      () => saveGeneratedPlan(forged, { draftId: id, expectedVersion: 0 }, contentFixture()),
      () => validateGeneratedPlan(forged, { draftId: id, expectedVersion: 0 }),
      () =>
        approvePlanDraft(forged, {
          draftId: id,
          expectedVersion: 0,
          expectedRevisionId: null,
          approve: true,
        }),
      () => createPlanRefreshDraft(forged, { planId: id, baseRevisionId: id }),
      () => getPlanRevision(forged, id, id),
      () => getTrainingPlan(forged, id),
      () => listPlanRevisions(forged, id),
      () =>
        lockPlannedWorkout(forged, {
          planId: id,
          expectedRevisionId: id,
          workoutId: id,
          completed: true,
        }),
    ]
    for (const run of denied) await expect(run()).rejects.toBeInstanceOf(InvalidOwnerContextError)
  })

  it('rejects wrong-plan references even when both plans have the same owner and goal', async () => {
    const b = await approved()
    await cancelAndClean(b)
    const a = await approved()
    const draft = await createPlanRefreshDraft(owner, { planId: a.planId, baseRevisionId: a.id })
    await expect(
      createPlanRefreshDraft(owner, { planId: a.planId, baseRevisionId: b.id }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(
      prisma.trainingPlan.update({ where: { id: a.planId }, data: { currentRevisionId: b.id } }),
    ).rejects.toThrow()
    await expect(
      prisma.planDraft.update({ where: { id: draft.id }, data: { planId: b.planId } }),
    ).rejects.toThrow()
    await expect(
      prisma.planRevision.create({
        data: {
          userId: owner.userId,
          goalId,
          planId: b.planId,
          sourceDraftId: draft.id,
          revisionNumber: 2,
          parentRevisionId: b.id,
          snapshot: { schemaVersion: 1 },
        },
      }),
    ).rejects.toThrow()
    expect((await getTrainingPlan(owner, a.planId)).currentRevisionId).toBe(a.id)
    expect((await getTrainingPlan(owner, b.planId)).currentRevisionId).toBe(b.id)
  })

  it('enforces database immutability, including late membership inserts', async () => {
    const c = contentFixture(),
      r = await approved(c)
    await expect(
      prisma.planRevision.update({ where: { id: r.id }, data: { snapshot: {} } }),
    ).rejects.toThrow()
    await expect(prisma.planRevision.delete({ where: { id: r.id } })).rejects.toThrow()
    await expect(
      prisma.planRevisionWorkout.updateMany({
        where: { revisionId: r.id },
        data: { cancelled: true },
      }),
    ).rejects.toThrow()
    await expect(
      prisma.planRevisionWorkout.deleteMany({ where: { revisionId: r.id } }),
    ).rejects.toThrow()
    const extra = await prisma.plannedWorkout.create({
      data: { userId: owner.userId, planId: r.planId },
    })
    await expect(
      prisma.planRevisionWorkout.create({
        data: {
          userId: owner.userId,
          planId: r.planId,
          revisionId: r.id,
          workoutId: extra.id,
          scheduledDate: new Date('2090-01-10'),
          timezone: 'UTC',
          definition: c.workouts[0].definition,
        },
      }),
    ).rejects.toThrow()
    await lockPlannedWorkout(owner, {
      planId: r.planId,
      expectedRevisionId: r.id,
      workoutId: c.workouts[0].workoutId,
      completed: true,
    })
    await expect(
      prisma.plannedWorkout.update({
        where: { id: c.workouts[0].workoutId },
        data: { lockedAt: null, completedAt: null },
      }),
    ).rejects.toThrow()
  })

  it('rejects approval if the goal changes after validation', async () => {
    const draft = await initial()
    await prisma.goal.update({
      where: { id: goalId },
      data: { name: 'Changed synthetic goal', updatedAt: new Date('2080-01-01') },
    })
    await expect(
      approvePlanDraft(owner, {
        draftId: draft.id,
        expectedVersion: draft.version,
        expectedRevisionId: null,
        approve: true,
      }),
    ).rejects.toBeInstanceOf(PlanConflictError)
    expect(await prisma.planRevision.count({ where: { sourceDraftId: draft.id } })).toBe(0)
  })

  it('rechecks the local date at approval and preserves sessions that became history', async () => {
    const c = contentFixture(),
      first = await approved(c)
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const changed = structuredClone(c)
    changed.workouts[0].definition.name = 'Unsafe historical rewrite'
    const ready = await validate(draft.id, 0, changed)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2090-01-06T12:00:00Z'))
    try {
      await expect(
        approvePlanDraft(owner, {
          draftId: ready.id,
          expectedVersion: ready.version,
          expectedRevisionId: first.id,
          approve: true,
        }),
      ).rejects.toBeInstanceOf(PlanValidationError)
      expect((await getTrainingPlan(owner, first.planId)).currentRevisionId).toBe(first.id)
      const preserved = await validate(draft.id, ready.version, { ...c, workouts: [] })
      const next = await approvePlanDraft(owner, {
        draftId: draft.id,
        expectedVersion: preserved.version,
        expectedRevisionId: first.id,
        approve: true,
      })
      expect((await getPlanRevision(owner, first.planId, next.id)).workouts[0]).toMatchObject({
        workoutId: c.workouts[0].workoutId,
        definition: c.workouts[0].definition,
        cancelled: false,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('RUN-99 deletes only a version-matched owner draft and preserves its approved parent and goal', async () => {
    const first = await approved()
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const before = await getPlanRevision(owner, first.planId, first.id)
    const command = { draftId: draft.id, expectedVersion: draft.version, confirm: true }
    await expect(deletePlanDraft(other, command)).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(deletePlanDraft({ userId: owner.userId }, command)).rejects.toBeInstanceOf(
      InvalidOwnerContextError,
    )
    await expect(
      deletePlanDraft(owner, { ...command, expectedVersion: draft.version + 1 }),
    ).rejects.toBeInstanceOf(PlanConflictError)
    await expect(deletePlanDraft(owner, { ...command, confirm: false })).rejects.toThrow()
    await deletePlanDraft(owner, command)
    await expect(
      updatePlanDraftConstraints(owner, draft.id, constraintsFixture, draft.version),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(before)
    expect((await getTrainingPlan(owner, first.planId)).status).toBe('ACTIVE')
    expect(await prisma.goal.findUnique({ where: { id: goalId } })).not.toBeNull()
    await expect(
      deletePlanDraft(owner, { draftId: first.sourceDraftId, expectedVersion: 0, confirm: true }),
    ).rejects.toBeInstanceOf(PlanStateError)
  })

  it.each(['CANCELED'] as const)(
    'RUN-99 ends %s once, preserves history, and permits a new plan for the same goal',
    async (status) => {
      const content = contentFixture()
      const first = await approved(content)
      const draft = await createPlanRefreshDraft(owner, {
        planId: first.planId,
        baseRevisionId: first.id,
      })
      const ready = await validate(draft.id, draft.version, content)
      const goalBefore = await prisma.goal.findUniqueOrThrow({ where: { id: goalId } })
      const snapshotBefore = await getPlanRevision(owner, first.planId, first.id)
      const command = {
        planId: first.planId,
        expectedRevisionId: first.id,
        status,
        removeRemoteWorkouts: false,
        confirm: true,
      }
      await expect(endTrainingPlan(other, command)).rejects.toBeInstanceOf(
        OwnedResourceNotFoundError,
      )
      await expect(endTrainingPlan({ userId: owner.userId }, command)).rejects.toBeInstanceOf(
        InvalidOwnerContextError,
      )
      await expect(
        endTrainingPlan(owner, { ...command, expectedRevisionId: randomUUID() }),
      ).rejects.toBeInstanceOf(PlanConflictError)
      const results = await Promise.all([
        endTrainingPlan(owner, command),
        endTrainingPlan(owner, command),
      ])
      expect(results.filter((result) => result.changed)).toHaveLength(1)
      const ended = await getTrainingPlan(owner, first.planId)
      expect(ended.status).toBe(status)
      expect(ended.endedAt).toBeInstanceOf(Date)
      expect(ended.remoteCleanupRequested).toBe(true)
      expect(await endTrainingPlan(owner, command)).toEqual({ changed: false })
      expect((await getTrainingPlan(owner, first.planId)).endedAt).toEqual(ended.endedAt)
      expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(snapshotBefore)
      expect(await prisma.goal.findUniqueOrThrow({ where: { id: goalId } })).toEqual(goalBefore)
      expect(
        await cleanupEndedPlan(owner, {
          planId: first.planId,
          expectedRevisionId: first.id,
          confirm: true,
        }),
      ).toEqual({ finished: true })
      expect((await listApprovedPlans(owner)).some((p) => p.id === first.planId)).toBe(false)
      const overview = await getPlansOverview(owner)
      expect(overview.plans.find((p) => p.id === first.planId)?.status).toBe(status)
      expect(overview.drafts.find((d) => d.id === draft.id)?.resumable).toBe(false)
      const calendar = await getTrainingCalendar(owner, { date: '2090-01-05' })
      expect(
        calendar.days.flatMap((day) => day.workouts).some((w) => w.planId === first.planId),
      ).toBe(false)
      await expect(
        createPlanRefreshDraft(owner, { planId: first.planId, baseRevisionId: first.id }),
      ).rejects.toBeInstanceOf(TerminalPlanError)
      await expect(
        saveGeneratedPlan(owner, { draftId: ready.id, expectedVersion: ready.version }, content),
      ).rejects.toBeInstanceOf(TerminalPlanError)
      await expect(
        approvePlanDraft(owner, {
          draftId: ready.id,
          expectedVersion: ready.version,
          expectedRevisionId: first.id,
          approve: true,
        }),
      ).rejects.toBeInstanceOf(TerminalPlanError)
      await expect(
        previewRevisionPublication(owner, { planId: first.planId, expectedRevisionId: first.id }),
      ).rejects.toBeInstanceOf(TerminalPlanError)
      await expect(
        prisma.trainingPlan.update({
          where: { id: first.planId },
          data: { status: 'ACTIVE', endedAt: null },
        }),
      ).rejects.toThrow('Terminal training plans are read-only')
      const reminderTime = new Date('2090-01-25T12:00:00Z')
      expect(
        (await getPlanReminders(owner, reminderTime)).some((r) => r.planId === first.planId),
      ).toBe(false)
      const next = await approved()
      expect(next.planId).not.toBe(first.planId)
      expect((await getTrainingPlan(owner, next.planId)).goalId).toBe(goalId)
    },
  )

  it('RUN-99 preserves past calendar prescriptions as read-only history', async () => {
    const content = contentFixture()
    const first = await approved(content)
    const activity = await prisma.activity.create({
      data: {
        userId: owner.userId,
        sourceProvider: 'MANUAL',
        sportType: 'RUNNING',
        activityTitle: 'Synthetic recorded result',
        startedAt: new Date('2090-01-06T12:00:00Z'),
        listStartedAt: new Date('2090-01-06T12:00:00Z'),
        sourceTimezone: 'UTC',
      },
    })
    await prisma.plannedWorkout.update({
      where: { id: content.workouts[0].workoutId },
      data: {
        completedAt: activity.startedAt,
        completionAt: activity.startedAt,
        completionFromActivity: true,
        completedActivityId: activity.id,
        completedRevisionId: first.id,
        lockedAt: activity.startedAt,
      },
    })
    await endTrainingPlan(
      owner,
      {
        planId: first.planId,
        expectedRevisionId: first.id,
        status: 'CANCELED',
        removeRemoteWorkouts: false,
        confirm: true,
      },
      new Date('2090-01-07T12:00:00Z'),
    )
    const history = await getTrainingCalendar(
      owner,
      { date: '2090-01-05' },
      new Date('2090-01-07T12:00:00Z'),
    )
    expect(
      history.days
        .flatMap((day) => day.workouts)
        .find((workout) => workout.planId === first.planId),
    ).toMatchObject({ editable: false, planOutcome: 'Canceled', status: 'completed' })
    expect(await prisma.activity.findUnique({ where: { id: activity.id } })).toEqual(activity)
    expect(
      history.days.flatMap((day) => day.activities).find((a) => a.id === activity.id)?.date,
    ).toBe('2090-01-06')
  })

  it('RUN-99 cleanup keeps eligible workouts unlocked on both sides of UTC midnight', async () => {
    const plans = []
    for (const timezone of ['Pacific/Kiritimati', 'Pacific/Honolulu']) {
      const content = contentFixture()
      const draft = await createPlanDraft(owner, {
        goalId,
        constraints: { ...constraintsFixture, timezone },
      })
      const ready = await validate(draft.id, draft.version, content)
      const plan = await approvePlanDraft(owner, {
        draftId: ready.id,
        expectedVersion: ready.version,
        expectedRevisionId: null,
        approve: true,
      })
      await endTrainingPlan(owner, {
        planId: plan.planId,
        expectedRevisionId: plan.id,
        status: 'CANCELED',
        removeRemoteWorkouts: true,
        confirm: true,
      })
      expect(
        await cleanupEndedPlan(owner, {
          planId: plan.planId,
          expectedRevisionId: plan.id,
          confirm: true,
        }),
      ).toEqual({ finished: true })
      plans.push({ plan, workoutId: content.workouts[0].workoutId })
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2090-01-04T12:00:00Z'))
    try {
      for (const entry of plans) {
        await prisma.$transaction(async (tx) =>
          expect(await readTerminalCleanupWorkout(tx, owner, entry.workoutId)).toMatchObject({
            cancelled: true,
            locked: false,
          }),
        )
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['CANCELED', 'COMPLETED'] as const)(
    'explicitly cleans up a %s Plan while preserving completed history and retrying provider failures safely',
    async (outcome) => {
      const provider = await publicationProviderFixture()
      let completedActivityId: string | undefined
      const previousVersion = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
      const previousKey = process.env.CREDENTIAL_ENCRYPTION_KEY_V1
      const originalFetch = globalThis.fetch
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = new URL(String(input))
        if (url.hostname === 'intervals.icu') return provider.fetcher(input, init)
        if (url.hostname === '127.0.0.1') return originalFetch(input, init)
        throw new Error('Unexpected external HTTP request')
      })
      try {
        process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = '1'
        process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 99).toString('base64')
        const key = 'synthetic-run99-' + randomUUID()
        await saveProviderApiKey(owner, 'INTERVALS', key)
        const content = contentFixture()
        content.workouts.push({
          ...structuredClone(content.workouts[0]),
          workoutId: randomUUID(),
          scheduledDate: '2090-01-06',
        })
        const lifecycleGoal = await prisma.goal.create({
          data: {
            userId: owner.userId,
            name: 'Synthetic terminal cleanup goal',
            type: 'COMPLETION',
            distanceMeters: 12500,
            surface: 'ANY',
          },
        })
        const separateGoal = await prisma.goal.create({
          data: {
            userId: other.userId,
            name: 'Synthetic independent cleanup goal',
            type: 'COMPLETION',
            distanceMeters: 30000,
            surface: 'ANY',
          },
        })
        const first = await approved(content, owner, lifecycleGoal.id)
        await saveProviderApiKey(other, 'INTERVALS', key)
        const second = await approved(contentFixture(), other, separateGoal.id)
        for (const [plan, planOwner] of [
          [first, owner],
          [second, other],
        ] as const) {
          const input = { planId: plan.planId, expectedRevisionId: plan.id }
          const preview = await previewRevisionPublication(planOwner, input)
          for (const change of preview.changes)
            await sendRevisionPublication(planOwner, {
              ...input,
              reviewToken: change.reviewToken,
              workoutId: change.workoutId,
              confirm: true,
            })
        }
        expect(provider.events.get(key)?.size).toBe(3)
        await prisma.plannedWorkout.update({
          where: { id: content.workouts[1].workoutId },
          data: { completedAt: new Date(), lockedAt: new Date() },
        })
        const snapshotBefore = await getPlanRevision(owner, first.planId, first.id)
        const callsBefore = provider.calls.length
        if (outcome === 'CANCELED')
          await endTrainingPlan(owner, {
            planId: first.planId,
            expectedRevisionId: first.id,
            status: 'CANCELED',
            removeRemoteWorkouts: false,
            confirm: true,
          })
        else {
          completedActivityId = (
            await prisma.activity.create({
              data: {
                userId: owner.userId,
                sourceProvider: 'MANUAL',
                sportType: 'RUNNING',
                startedAt: new Date(),
                listStartedAt: new Date(),
                distanceMeters: 12500,
                elapsedMs: BigInt(3600000),
              },
            })
          ).id
          expect((await getTrainingPlan(owner, first.planId)).status).toBe('COMPLETED')
        }
        expect(provider.calls).toHaveLength(callsBefore)
        const command = { planId: first.planId, expectedRevisionId: first.id, confirm: true }
        await expect(cleanupEndedPlan(other, command)).rejects.toBeInstanceOf(
          OwnedResourceNotFoundError,
        )
        await disconnectProvider(owner, 'INTERVALS')
        expect(await cleanupEndedPlan(owner, command)).toEqual({ finished: false })
        expect((await getTrainingPlan(owner, first.planId)).remoteCleanupFinishedAt).toBeNull()
        await saveProviderApiKey(owner, 'INTERVALS', key)
        provider.control.rejectNextWrite = true
        expect(await cleanupEndedPlan(owner, command)).toEqual({ finished: false })
        expect(provider.events.get(key)?.size).toBe(3)
        provider.control.loseWriteResponse = true
        expect(await cleanupEndedPlan(owner, command)).toEqual({ finished: false })
        expect(provider.events.get(key)?.size).toBe(2)
        const deletes = provider.calls.filter((c) => c.method === 'PUT').length
        expect(await cleanupEndedPlan(owner, command)).toEqual({ finished: true })
        expect(provider.calls.filter((c) => c.method === 'PUT')).toHaveLength(deletes)
        expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(snapshotBefore)
        expect((await getTrainingPlan(other, second.planId)).status).toBe('ACTIVE')
        await prisma.$transaction(async (tx) => {
          expect(await readApprovedPlanWorkout(tx, owner, content.workouts[0].workoutId)).toBeNull()
          expect(
            await readTerminalCleanupWorkout(tx, other, content.workouts[0].workoutId),
          ).toBeNull()
          expect(
            await readTerminalCleanupWorkout(tx, owner, content.workouts[0].workoutId),
          ).toMatchObject({ cancelled: true, locked: false })
        })
      } finally {
        if (completedActivityId)
          await prisma.activity.delete({ where: { id: completedActivityId } })
        spy.mockRestore()
        await provider.close()
        if (previousVersion === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
        else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = previousVersion
        if (previousKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY_V1
        else process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = previousKey
      }
    },
    30000,
  )

  async function finalPlan() {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic full final plan',
        type: 'COMPLETION',
        distanceMeters: 12500,
        surface: 'ANY',
        targetDate: new Date('2090-01-28'),
      },
    })
    const content = contentFixture()
    content.macroPlan.endDate = '2090-01-28'
    content.macroPlan.phases[0].endDate = '2090-01-28'
    content.workouts.push({
      ...structuredClone(content.workouts[0]),
      workoutId: randomUUID(),
      scheduledDate: '2090-01-06',
    })
    return { goal, content, revision: await approved(content, owner, goal.id) }
  }
  it.each(['COMPLETION', 'PERFORMANCE', 'VOLUME'] as const)(
    'automatically completes %s from owned qualifying activities, without requiring workout links',
    async (type) => {
      const goal = await prisma.goal.create({
        data: {
          userId: owner.userId,
          name: `Synthetic ${type} completion`,
          type,
          distanceMeters: type === 'VOLUME' ? 50000 : 10000,
          targetTimeSeconds: type === 'PERFORMANCE' ? 3000 : null,
          measurementWindow: type === 'VOLUME' ? 'WEEK' : null,
          createdAt: new Date('2026-11-30T00:00:00Z'),
          surface: 'ROAD',
        },
      })
      const content: PlanContent = {
        ...contentFixture(),
        schemaVersion: 2,
        macroPlan: adaptiveMacroFixture('2090-01-01'),
      }
      const revision = await approved(content, owner, goal.id)
      const before = await getPlanRevision(owner, revision.planId, revision.id)
      const activityData = {
        sourceProvider: 'MANUAL' as const,
        sportType: 'RUNNING',
        surfaceType: 'ROAD',
        startedAt: new Date('2026-12-01T12:00:00Z'),
        listStartedAt: new Date('2026-12-01T12:00:00Z'),
        distanceMeters: type === 'VOLUME' ? 50000 : 10000,
        elapsedMs: BigInt(2900000),
      }
      const historic = await prisma.activity.create({
        data: {
          ...activityData,
          userId: owner.userId,
          startedAt: new Date('2026-11-29T23:59:59.999Z'),
        },
      })
      // Correct pre-patch false lifecycle metadata without rewriting approved history.
      await prisma.trainingPlan.update({
        where: { id: revision.planId },
        data: { status: 'COMPLETED', completionSource: 'AUTO', endedAt: new Date() },
      })
      expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
      expect(await getPlanRevision(owner, revision.planId, revision.id)).toEqual(before)
      const foreign = await prisma.activity.create({
        data: { ...activityData, userId: other.userId },
      })
      expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
      await expect(
        prisma.$transaction((tx) => reconcilePlanCompletion(tx, other, revision.planId)),
      ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
      const activity = await prisma.activity.create({
        data: { ...activityData, userId: owner.userId, distanceMeters: 1000 },
      })
      expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
      await prisma.activity.update({
        where: { id: activity.id },
        data: { distanceMeters: activityData.distanceMeters },
      })
      const completed = await getTrainingPlan(owner, revision.planId)
      expect(completed).toMatchObject({ status: 'COMPLETED', completionSource: 'AUTO' })
      expect(completed.endedAt).toBeInstanceOf(Date)
      if (type === 'VOLUME') {
        await prisma.$transaction((tx) =>
          reconcilePlanCompletion(tx, owner, revision.planId, new Date('2027-01-04T12:00:00Z')),
        )
        expect(
          await prisma.trainingPlan.findUniqueOrThrow({ where: { id: revision.planId } }),
        ).toMatchObject({ status: 'COMPLETED', endedAt: completed.endedAt })
      }
      expect(await getPlanRevision(owner, revision.planId, revision.id)).toEqual(before)
      expect(await prisma.activity.findUnique({ where: { id: foreign.id } })).not.toBeNull()
      expect(
        await prisma.workoutPublication.count({
          where: {
            userId: owner.userId,
            localWorkoutId: { in: content.workouts.map((workout) => workout.workoutId) },
          },
        }),
      ).toBe(0)
      await prisma.activity.update({ where: { id: activity.id }, data: { distanceMeters: 1000 } })
      expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
      await prisma.activity.deleteMany({
        where: { id: { in: [activity.id, foreign.id, historic.id] } },
      })
    },
  )

  it('ends a consistency Plan after its original Duration even when the Goal was not achieved', async () => {
    const goal = await prisma.goal.create({
      data: {
        userId: owner.userId,
        name: 'Synthetic consistency expiry',
        type: 'CONSISTENCY',
        targetCount: 3,
        measurementWindow: 'WEEK',
        durationWeeks: 8,
        surface: 'ANY',
      },
    })
    const content: PlanContent = {
      ...contentFixture(),
      schemaVersion: 2,
      macroPlan: adaptiveMacroFixture('2090-01-01'),
    }
    const first = await approved(content, owner, goal.id)
    const before = await getPlanRevision(owner, first.planId, first.id)
    const draft = await createPlanRefreshDraft(owner, {
      planId: first.planId,
      baseRevisionId: first.id,
    })
    const updated = await validate(draft.id, draft.version, {
      ...content,
      detailWindow: { startDate: '2090-01-29', endDate: '2090-02-25' },
      workouts: [],
    })
    await approvePlanDraft(owner, {
      draftId: updated.id,
      expectedVersion: updated.version,
      expectedRevisionId: first.id,
      approve: true,
    })
    await prisma.$transaction((tx) =>
      reconcilePlanCompletion(tx, owner, first.planId, new Date('2090-02-25T23:59:59Z')),
    )
    expect(
      (await prisma.trainingPlan.findUniqueOrThrow({ where: { id: first.planId } })).status,
    ).toBe('ACTIVE')
    await prisma.$transaction((tx) =>
      reconcilePlanCompletion(tx, owner, first.planId, new Date('2090-02-26T00:00:00Z')),
    )
    expect(
      await prisma.trainingPlan.findUniqueOrThrow({ where: { id: first.planId } }),
    ).toMatchObject({ status: 'COMPLETED', completionSource: 'AUTO' })
    expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(before)
  })

  it('completed workouts and full approved coverage do not finish a Plan without Goal achievement', async () => {
    const content = contentFixture()
    let revision = await approved(content)
    await lockPlannedWorkout(owner, {
      planId: revision.planId,
      expectedRevisionId: revision.id,
      workoutId: content.workouts[0].workoutId,
      completed: true,
    })
    const final = {
      ...content,
      detailWindow: { startDate: '2090-03-04', endDate: '2090-03-31' },
      workouts: [{ ...content.workouts[0], workoutId: randomUUID(), scheduledDate: '2090-03-05' }],
    }
    async function append(next: PlanContent) {
      const draft = await createPlanRefreshDraft(owner, {
        planId: revision.planId,
        baseRevisionId: revision.id,
      })
      const validated = await validate(draft.id, draft.version, next)
      revision = await approvePlanDraft(owner, {
        draftId: draft.id,
        expectedVersion: validated.version,
        expectedRevisionId: revision.id,
        approve: true,
      })
    }
    await append(final)
    const finalSnapshot = await getPlanRevision(owner, revision.planId, revision.id)
    await lockPlannedWorkout(owner, {
      planId: revision.planId,
      expectedRevisionId: revision.id,
      workoutId: final.workouts[0].workoutId,
      completed: true,
    })
    expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
    await append({
      ...content,
      detailWindow: { startDate: '2090-01-29', endDate: '2090-02-25' },
      workouts: [],
    })
    expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
    await append({
      ...content,
      detailWindow: { startDate: '2090-02-26', endDate: '2090-03-25' },
      workouts: [],
    })
    expect((await getTrainingPlan(owner, revision.planId)).status).toBe('ACTIVE')
    const saved = await getPlanRevision(owner, revision.planId, finalSnapshot.id)
    expect(saved.snapshot).toEqual(finalSnapshot.snapshot)
    const membership = (rows: typeof saved.workouts) =>
      rows.map(({ workoutId, scheduledDate, timezone, definition, cancelled }) => ({
        workoutId,
        scheduledDate,
        timezone,
        definition,
        cancelled,
      }))
    expect(membership(saved.workouts)).toEqual(membership(finalSnapshot.workouts))
  })

  it('RUN-99 resumes exact persisted drafts across devices and rejects foreign, deleted, wrong-parent and stale-base selections', async () => {
    const first = await createPlanDraft(owner, { goalId, constraints: constraintsFixture })
    const second = await createPlanDraft(owner, {
      goalId,
      constraints: { ...constraintsFixture, sessionsPerWeek: 2 },
    })
    const readFirst = { draftId: first.id, goalId, planId: null }
    expect((await readPlanDraftResume(owner, readFirst)).setup).toMatchObject({
      draftId: first.id,
      version: first.version,
      constraints: constraintsFixture,
    })
    expect(
      (await readPlanDraftResume(owner, { ...readFirst, draftId: second.id })).setup.constraints
        .sessionsPerWeek,
    ).toBe(2)
    await expect(readPlanDraftResume(other, readFirst)).rejects.toBeInstanceOf(
      OwnedResourceNotFoundError,
    )
    await expect(
      readPlanDraftResume(owner, { ...readFirst, goalId: otherGoalId }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await deletePlanDraft(owner, {
      draftId: second.id,
      expectedVersion: second.version,
      confirm: true,
    })
    await expect(
      readPlanDraftResume(owner, { ...readFirst, draftId: second.id }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    const content = contentFixture()
    const approvedRevision = await approved(content)
    const refresh = await createPlanRefreshDraft(owner, {
      planId: approvedRevision.planId,
      baseRevisionId: approvedRevision.id,
    })
    const readRefresh = { draftId: refresh.id, goalId, planId: approvedRevision.planId }
    expect((await readPlanDraftResume(owner, readRefresh)).setup.draftId).toBe(refresh.id)
    await expect(
      readPlanDraftResume(owner, { ...readRefresh, planId: null }),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    const competing = await createPlanRefreshDraft(owner, {
      planId: approvedRevision.planId,
      baseRevisionId: approvedRevision.id,
    })
    expect(competing.id).toBe(refresh.id)
    const validated = await validate(competing.id, competing.version, content)
    const next = await approvePlanDraft(owner, {
      draftId: competing.id,
      expectedVersion: validated.version,
      expectedRevisionId: approvedRevision.id,
      approve: true,
    })
    await expect(readPlanDraftResume(owner, readRefresh)).rejects.toBeInstanceOf(PlanStateError)
    const terminalDraft = await createPlanRefreshDraft(owner, {
      planId: next.planId,
      baseRevisionId: next.id,
    })
    await endTrainingPlan(owner, {
      planId: next.planId,
      expectedRevisionId: next.id,
      status: 'CANCELED',
      removeRemoteWorkouts: false,
      confirm: true,
    })
    await expect(
      readPlanDraftResume(owner, { ...readRefresh, draftId: terminalDraft.id }),
    ).rejects.toBeInstanceOf(TerminalPlanError)
  })

  it('RUN-99 never completes an early block, an empty plan, a skipped session, or a canceled plan', async () => {
    const content = contentFixture(),
      early = await approved(content)
    await lockPlannedWorkout(owner, {
      planId: early.planId,
      expectedRevisionId: early.id,
      workoutId: content.workouts[0].workoutId,
      completed: true,
    })
    expect((await getTrainingPlan(owner, early.planId)).status).toBe('ACTIVE')
    await cancelAndClean(early)
    const empty = await approved({ ...contentFixture(), workouts: [] })
    expect((await getTrainingPlan(owner, empty.planId)).status).toBe('ACTIVE')
    await cancelAndClean(empty)
    const skipped = await finalPlan()
    await skipCalendarWorkout(owner, {
      planId: skipped.revision.planId,
      expectedRevisionId: skipped.revision.id,
      workoutId: skipped.content.workouts[1].workoutId,
    })
    const current = await getTrainingPlan(owner, skipped.revision.planId)
    await lockPlannedWorkout(owner, {
      planId: current.id,
      expectedRevisionId: current.currentRevisionId,
      workoutId: skipped.content.workouts[0].workoutId,
      completed: true,
    })
    expect((await getTrainingPlan(owner, current.id)).status).toBe('ACTIVE')
    if (!current.currentRevisionId) throw new Error('Missing active revision')
    await cancelAndClean({ planId: current.id, id: current.currentRevisionId })
    const canceled = await finalPlan()
    await endTrainingPlan(owner, {
      planId: canceled.revision.planId,
      expectedRevisionId: canceled.revision.id,
      status: 'CANCELED',
      confirm: true,
      removeRemoteWorkouts: false,
    })
    await prisma.plannedWorkout.updateMany({
      where: { planId: canceled.revision.planId },
      data: { completedAt: new Date(), completionAt: new Date() },
    })
    expect((await getTrainingPlan(owner, canceled.revision.planId)).status).toBe('CANCELED')
  })
})
