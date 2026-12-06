import { randomUUID } from 'node:crypto'
import { config } from 'dotenv'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
import { reconcilePlanCompletion } from './automatic-completion'
import { linkActivity, unlinkActivity } from '@/server/activity/matching'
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
import {
  saveProviderApiKey,
  disconnectProvider,
  deleteAllImportedGarminData,
} from '@/server/provider/vault'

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
    const a = await prisma.user.create({ data: { authSubject: `${prefix}-a` } })
    const b = await prisma.user.create({ data: { authSubject: `${prefix}-b`, role: 'ADMIN' } })
    owner = getOwnerContext({ id: a.id, role: 'USER', email: null })
    other = getOwnerContext({ id: b.id, role: 'ADMIN', email: null })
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

  async function initial(content = contentFixture(), who = owner, goal = goalId) {
    const draft = await createPlanDraft(who, { goalId: goal, constraints: constraintsFixture })
    return validate(draft.id, 0, content, who)
  }
  async function validate(draftId: string, version: number, content: PlanContent, who = owner) {
    const generated = await saveGeneratedPlan(who, { draftId, expectedVersion: version }, content)
    return validateGeneratedPlan(who, { draftId, expectedVersion: generated.version })
  }
  async function approved(content = contentFixture(), who = owner, goal = goalId) {
    const draft = await initial(content, who, goal)
    return approvePlanDraft(who, {
      draftId: draft.id,
      expectedVersion: draft.version,
      expectedRevisionId: null,
      approve: true,
    })
  }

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

  it('rejects a shortened goal horizon until its affected future sessions are explicitly rescheduled', async () => {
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
    await expect(
      validateGeneratedPlan(owner, { draftId: draft.id, expectedVersion: generated.version }),
    ).rejects.toBeInstanceOf(PlanValidationError)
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
    const ready = await validate(draft.id, generated.version, c)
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
    // Prepare sequentially so predicate-lock retries during setup do not mask
    // the competing approvals that this test exercises below.
    const ready = [
      await validate(a.id, 0, contentFixture()),
      await validate(b.id, 0, contentFixture()),
    ]
    const results = await Promise.allSettled(
      ready.map((d) =>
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
    const draft = await initial()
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
    const generated = await saveGeneratedPlan(
      other,
      {
        draftId: (
          await createPlanDraft(other, { goalId: otherGoalId, constraints: constraintsFixture })
        ).id,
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
    const a = await approved(),
      b = await approved()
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
      const second = await approved()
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
      expect(ended.remoteCleanupRequested).toBe(false)
      expect(await endTrainingPlan(owner, command)).toEqual({ changed: false })
      expect((await getTrainingPlan(owner, first.planId)).endedAt).toEqual(ended.endedAt)
      expect(await getPlanRevision(owner, first.planId, first.id)).toEqual(snapshotBefore)
      expect(await prisma.goal.findUniqueOrThrow({ where: { id: goalId } })).toEqual(goalBefore)
      expect((await getTrainingPlan(owner, second.planId)).status).toBe('ACTIVE')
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

  it('RUN-99 cleanup protects athlete-local today on both sides of UTC midnight', async () => {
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
      plans.push({ plan, workoutId: content.workouts[0].workoutId })
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2090-01-04T12:00:00Z'))
    try {
      for (const [index, entry] of plans.entries()) {
        await prisma.$transaction(async (tx) =>
          expect(await readTerminalCleanupWorkout(tx, owner, entry.workoutId)).toMatchObject({
            cancelled: true,
            locked: index === 0,
          }),
        )
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('RUN-99 explicitly removes only its future published sessions, preserves completed history, and retries disconnect/failure safely', async () => {
    const provider = await publicationProviderFixture()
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
      const first = await approved(content)
      const second = await approved()
      for (const plan of [first, second]) {
        const input = { planId: plan.planId, expectedRevisionId: plan.id }
        const preview = await previewRevisionPublication(owner, input)
        for (const change of preview.changes)
          await sendRevisionPublication(owner, {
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
      await endTrainingPlan(owner, {
        planId: first.planId,
        expectedRevisionId: first.id,
        status: 'CANCELED',
        removeRemoteWorkouts: false,
        confirm: true,
      })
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
      expect((await getTrainingPlan(owner, second.planId)).status).toBe('ACTIVE')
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
      spy.mockRestore()
      await provider.close()
      if (previousVersion === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION
      else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_VERSION = previousVersion
      if (previousKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY_V1
      else process.env.CREDENTIAL_ENCRYPTION_KEY_V1 = previousKey
    }
  }, 30000)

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
  it('RUN-99 completes the whole plan automatically, reopens on corrected results, and preserves other plans and immutable history', async () => {
    const first = await finalPlan(),
      second = await finalPlan()
    const before = await getPlanRevision(owner, first.revision.planId, first.revision.id)
    const goalBefore = await prisma.goal.findUnique({ where: { id: first.goal.id } })
    const accountId = 'synthetic-run99-' + owner.userId
    await prisma.integrationConnection.create({
      data: {
        userId: owner.userId,
        provider: 'GARMIN',
        authMethod: 'FILE',
        status: 'CONNECTED',
        externalAccountId: accountId,
      },
    })
    const activities: { id: string }[] = []
    for (const day of ['05', '06'])
      activities.push(
        await prisma.activity.create({
          data: {
            userId: owner.userId,
            sourceProvider: 'GARMIN',
            garminAccountId: accountId,
            sportType: 'RUNNING',
            activityTitle: 'Synthetic completed run',
            startedAt: new Date(`2090-01-${day}T12:00:00Z`),
            listStartedAt: new Date(`2090-01-${day}T12:00:00Z`),
            sourceTimezone: 'UTC',
          },
        }),
      )
    const command = (index: number) => ({
      activityId: activities[index].id,
      planId: first.revision.planId,
      expectedRevisionId: first.revision.id,
      workoutId: first.content.workouts[index].workoutId,
      expectedWorkoutId: null,
    })
    await expect(linkActivity(other, command(0))).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await expect(
      endTrainingPlan(owner, {
        planId: first.revision.planId,
        expectedRevisionId: first.revision.id,
        status: 'COMPLETED',
        confirm: true,
        removeRemoteWorkouts: false,
      }),
    ).rejects.toThrow()
    await linkActivity(owner, command(0))
    expect((await getTrainingPlan(owner, first.revision.planId)).status).toBe('ACTIVE')
    const results = await Promise.allSettled([
      linkActivity(owner, command(1)),
      linkActivity(owner, command(1)),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const completed = await getTrainingPlan(owner, first.revision.planId)
    expect(completed.status).toBe('COMPLETED')
    expect(completed.endedAt).toBeInstanceOf(Date)
    expect((await getTrainingPlan(owner, second.revision.planId)).status).toBe('ACTIVE')
    expect(
      (await getPlansOverview(owner)).plans.find((plan) => plan.id === completed.id)?.status,
    ).toBe('COMPLETED')
    expect((await getTrainingPlan(owner, first.revision.planId)).endedAt).toEqual(completed.endedAt)
    expect(await getPlanRevision(owner, first.revision.planId, first.revision.id)).toEqual(before)
    expect(await prisma.goal.findUnique({ where: { id: first.goal.id } })).toEqual(goalBefore)
    expect(
      await prisma.workoutPublication.count({
        where: {
          userId: owner.userId,
          localWorkoutId: { in: first.content.workouts.map((w) => w.workoutId) },
        },
      }),
    ).toBe(0)
    await unlinkActivity(owner, {
      activityId: activities[1].id,
      expectedWorkoutId: first.content.workouts[1].workoutId,
    })
    expect((await getTrainingPlan(owner, first.revision.planId)).status).toBe('ACTIVE')
    expect((await getTrainingPlan(owner, first.revision.planId)).endedAt).toBeNull()
    expect(
      (
        await prisma.plannedWorkout.findUniqueOrThrow({
          where: { id: first.content.workouts[1].workoutId },
        })
      ).lockedAt,
    ).not.toBeNull()
    await linkActivity(owner, command(1))
    expect((await getTrainingPlan(owner, first.revision.planId)).status).toBe('COMPLETED')
    await expect(
      prisma.$transaction((tx) => reconcilePlanCompletion(tx, other, first.revision.planId)),
    ).rejects.toBeInstanceOf(OwnedResourceNotFoundError)
    await deleteAllImportedGarminData(owner)
    expect((await getTrainingPlan(owner, first.revision.planId)).status).toBe('ACTIVE')
    expect(
      await prisma.activity.count({ where: { id: { in: activities.map((a) => a.id) } } }),
    ).toBe(0)
    expect(await getPlanRevision(owner, first.revision.planId, first.revision.id)).toEqual(before)
  })
  it('RUN-99 requires all approved blocks, not just completed first and last blocks', async () => {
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
    expect((await getTrainingPlan(owner, revision.planId)).status).toBe('COMPLETED')
    expect(await getPlanRevision(owner, revision.planId, finalSnapshot.id)).toEqual(finalSnapshot)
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
    const validated = await validate(competing.id, competing.version, content)
    const next = await approvePlanDraft(owner, {
      draftId: competing.id,
      expectedVersion: validated.version,
      expectedRevisionId: approvedRevision.id,
      approve: true,
    })
    await expect(readPlanDraftResume(owner, readRefresh)).rejects.toBeInstanceOf(PlanConflictError)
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
    const empty = await approved({ ...contentFixture(), workouts: [] })
    expect((await getTrainingPlan(owner, empty.planId)).status).toBe('ACTIVE')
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
