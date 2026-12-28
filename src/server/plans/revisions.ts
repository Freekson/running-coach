import 'server-only'
import { reconcilePlanCompletion } from './automatic-completion'
import { readPrePlanObservation } from './assessment/preplan-observation'
import {
  assertAssessmentResolved,
  assertRequiredAssessment,
  assertSkippedAssessmentPublicationSettled,
} from './assessment/skipped-publication'
import { planSnapshotSchema, skippedWorkoutIds } from '@/lib/plan-snapshot'
import { assessmentMetadataSchema, calibrationProvenanceSchema } from '@/lib/plan-assessment'
import { assertConservativeCalibration } from './assessment/policy'
import { calibrationMustStayConservative } from './assessment/service'

import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { goalInputSchema } from '@/lib/goals'
import { planConstraintsSchema } from '@/lib/plan-constraints'
import { planNameSchema } from '@/lib/plan-name'
import { getPrismaClient } from '@/server/db/client'
import {
  ownerId,
  ownedIdWhere,
  ownedWhere,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import {
  constraintsFromDraft,
  mergePlanWorkouts,
  planContentSchema,
  planUuidSchema,
  planWorkoutReplacementOptions,
  scheduledPlanWorkoutSchema,
  validatePlanContent,
  PlanValidationError,
} from './content'
import { appendApprovedRevision } from './snapshots'
import {
  assertGoalFeasible,
  assessRunningFitness,
  assertFeasibleProgression,
  feasibilityGoalFromRecord,
} from '@/server/goals/feasibility'
import {
  planTransaction,
  requireDraft,
  requireDraftVersion,
  PlanConflictError,
  PlanStateError,
  PlanPauseCleanupPendingError,
  assertActivePlan,
  assertRefreshablePlan,
  assertNoActivePlan,
} from './transaction'
import { closePlanPause } from './pause-period'

const draftCommandSchema = z.strictObject({
  draftId: planUuidSchema,
  expectedVersion: z.number().int().nonnegative(),
})
const approvalSchema = draftCommandSchema.extend({
  expectedRevisionId: planUuidSchema.nullable(),
  approve: z.literal(true),
})

async function requirePlan(tx: Prisma.TransactionClient, owner: OwnerContext, planId: string) {
  const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, planId) })
  if (!plan) throw new OwnedResourceNotFoundError()
  assertRefreshablePlan(plan)
  return plan
}

async function prepareApproval(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  draft: Awaited<ReturnType<typeof requireDraft>>,
) {
  const goal = draft.goalId
    ? await tx.goal.findFirst({ where: ownedIdWhere(owner, draft.goalId) })
    : null
  if (draft.goalId && !goal) throw new OwnedResourceNotFoundError()
  const constraints = constraintsFromDraft(draft)
  const content = planContentSchema.parse(draft.content)
  const options = {
    constraints: {
      ...constraints,
      startDate: draft.planId ? constraints.startDate : content.detailWindow.startDate,
    },
    timezone: constraints.timezone,
    draftId: draft.id,
  }
  const feasibility = goal
    ? await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
        ...options,
        goalId: goal.id,
      })
    : await assessRunningFitness(owner, tx, options)
  if (!draft.baseRevisionId)
    await assertRequiredAssessment(
      tx,
      owner,
      draft.goalId,
      feasibility.assessment.assessmentRecommendation,
      draft.id,
    )
  validatePlanContent(content, constraints, null)
  const plan = draft.planId ? await requirePlan(tx, owner, draft.planId) : null
  if ((plan?.currentRevisionId ?? null) !== draft.baseRevisionId) throw new PlanConflictError()
  const base =
    plan && draft.baseRevisionId
      ? await tx.planRevision.findFirst({
          where: ownedWhere(owner, { id: draft.baseRevisionId, planId: plan.id }),
          include: { workouts: true },
        })
      : null
  if (draft.baseRevisionId && !base) throw new OwnedResourceNotFoundError()
  if (
    base &&
    content.macroPlan.startDate !== planSnapshotSchema.parse(base.snapshot).macroPlan.startDate
  )
    throw new PlanValidationError('Refresh must preserve the approved Plan start date')
  const locks = plan
    ? await tx.plannedWorkout.findMany({ where: ownedWhere(owner, { planId: plan.id }) })
    : []
  const removed = new Set(locks.filter((w) => w.removedByPause).map((w) => w.id))
  if (content.workouts.some((w) => removed.has(w.workoutId)))
    throw new PlanValidationError('Generate new workouts for the resumed plan')
  const approvedWorkouts = (base?.workouts ?? []).map((w) => ({
    ...scheduledPlanWorkoutSchema.parse({
      workoutId: w.workoutId,
      scheduledDate: w.scheduledDate.toISOString().slice(0, 10),
      definition: w.definition,
      cancelled: w.cancelled,
    }),
    timezone: w.timezone,
    ...(base && skippedWorkoutIds(base.snapshot).includes(w.workoutId) ? { skipped: true } : {}),
  }))
  const previous = approvedWorkouts.filter((w) => !removed.has(w.workoutId))
  // A proposed UUID can be new, or an existing logical workout in this plan only.
  const knownIds = new Set(locks.map((w) => w.id))
  const newIds = content.workouts.map((w) => w.workoutId).filter((id) => !knownIds.has(id))
  if (newIds.length && (await tx.plannedWorkout.count({ where: { id: { in: newIds } } })))
    throw new OwnedResourceNotFoundError()
  const initial = draft.planId === null && draft.baseRevisionId === null
  const now = new Date()
  const replacement = planWorkoutReplacementOptions(
    previous,
    locks,
    constraints.timezone,
    now,
    initial,
  )
  const workouts = mergePlanWorkouts(previous, content, constraints, locks, now, replacement)
  assertFeasibleProgression(feasibility, workouts, { includeToday: replacement.allowNewToday })
  if (base)
    assertConservativeCalibration(
      approvedWorkouts,
      workouts,
      content.detailWindow,
      await calibrationMustStayConservative(tx, owner, base.planId),
    )
  const goalSnapshot = goal
    ? goalInputSchema.parse({
        name: goal.name,
        type: goal.type,
        distanceMeters: goal.distanceMeters?.toNumber() ?? null,
        targetTimeSeconds: goal.targetTimeSeconds,
        targetCount: goal.targetCount,
        measurementWindow: goal.measurementWindow,
        surface: goal.surface,
        elevationGainM: goal.elevationGainM,
        durationWeeks: goal.durationWeeks,
      })
    : null
  return { goal, goalSnapshot, constraints, content, plan, base, workouts, knownIds }
}

export async function saveGeneratedPlan(owner: OwnerContext, command: unknown, input: unknown) {
  ownerId(owner)
  const parsed = draftCommandSchema.parse(command)
  const content = planContentSchema.parse(input)
  return planTransaction(async (tx) => {
    const draft = await requireDraft(tx, owner, parsed.draftId)
    requireDraftVersion(draft, parsed.expectedVersion)
    const goal = draft.goalId
      ? await tx.goal.findFirst({ where: ownedIdWhere(owner, draft.goalId) })
      : null
    if (draft.goalId && !goal) throw new OwnedResourceNotFoundError()
    const options = {
      constraints: constraintsFromDraft(draft),
      timezone: draft.timezone,
    }
    if (goal)
      await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
        ...options,
        goalId: goal.id,
      })
    else await assessRunningFitness(owner, tx, options)
    return tx.planDraft.update({
      where: { id: draft.id },
      data: {
        content,
        state: 'GENERATED',
        validatedGoalUpdatedAt: null,
        version: { increment: 1 },
      },
    })
  })
}

export async function validateGeneratedPlan(owner: OwnerContext, command: unknown) {
  ownerId(owner)
  const parsed = draftCommandSchema.parse(command)
  return planTransaction(async (tx) => {
    const draft = await requireDraft(tx, owner, parsed.draftId)
    requireDraftVersion(draft, parsed.expectedVersion)
    if (draft.state !== 'GENERATED') throw new PlanStateError()
    const prepared = await prepareApproval(tx, owner, draft)
    return tx.planDraft.update({
      where: { id: draft.id },
      data: {
        state: 'VALIDATED',
        validatedGoalUpdatedAt: prepared.goal?.updatedAt ?? null,
        version: { increment: 1 },
      },
    })
  })
}

export async function approvePlanDraft(
  owner: OwnerContext,
  command: unknown,
  transaction?: Prisma.TransactionClient,
  context?: {
    initialPlanName?: string | null
    initialAssessment?: z.infer<typeof assessmentMetadataSchema>
    prePlanAssessmentId?: string
    calibration?: z.infer<typeof calibrationProvenanceSchema>
  },
) {
  const userId = ownerId(owner)
  const parsed = approvalSchema.parse(command)
  const approve = async (tx: Prisma.TransactionClient) => {
    const draft = await requireDraft(tx, owner, parsed.draftId)
    requireDraftVersion(draft, parsed.expectedVersion)
    if (!draft.baseRevisionId) {
      await assertAssessmentResolved(tx, owner, draft.goalId)
      await assertSkippedAssessmentPublicationSettled(tx, owner, draft.goalId)
    }
    if (draft.state !== 'VALIDATED') throw new PlanStateError()
    if (parsed.expectedRevisionId !== draft.baseRevisionId) throw new PlanConflictError()
    const p = await prepareApproval(tx, owner, draft)
    if (p.plan && context?.initialPlanName != null)
      throw new PlanStateError('Rename the current plan separately.')
    if (!p.plan) await assertNoActivePlan(tx, owner)
    if (draft.validatedGoalUpdatedAt?.getTime() !== p.goal?.updatedAt.getTime())
      throw new PlanConflictError()
    const linkedAssessment = !p.plan
      ? await tx.goalAssessment.findFirst({
          where: ownedWhere(owner, {
            setup: { goalId: draft.goalId, draftId: draft.id },
            status: 'READY_TO_PLAN',
          }),
          orderBy: { updatedAt: 'desc' },
        })
      : null
    const referencedAssessment = context?.prePlanAssessmentId
      ? await tx.goalAssessment.findFirst({
          where: ownedWhere(owner, {
            id: context.prePlanAssessmentId,
            setup: { goalId: draft.goalId, draftId: draft.id },
            status: { in: ['READY_TO_PLAN', 'PLAN_CREATED'] },
          }),
        })
      : null
    if (context?.prePlanAssessmentId && !referencedAssessment) throw new PlanConflictError()
    const plan =
      p.plan ??
      (await tx.trainingPlan.create({
        data: {
          userId,
          goalId: draft.goalId,
          purpose: draft.purpose,
          name: planNameSchema.parse(context?.initialPlanName ?? null),
          ...(linkedAssessment ? { goalAssessmentId: linkedAssessment.id } : {}),
        },
      }))
    const inherited = p.base ? planSnapshotSchema.safeParse(p.base.snapshot).data : undefined
    if (plan.status === 'PAUSED') {
      if (!plan.remoteCleanupFinishedAt) throw new PlanPauseCleanupPendingError()
      await reconcilePlanCompletion(tx, owner, plan.id)
      const resumed = await tx.trainingPlan.updateMany({
        where: ownedWhere(owner, {
          id: plan.id,
          currentRevisionId: plan.currentRevisionId,
          status: 'PAUSED' as const,
          remoteCleanupFinishedAt: { not: null },
        }),
        data: {
          status: 'ACTIVE',
          remoteCleanupRequested: false,
          remoteCleanupFinishedAt: null,
          remoteCleanupErrorCode: null,
        },
      })
      if (resumed.count !== 1) throw new PlanConflictError()
      await closePlanPause(tx, owner, plan.id, new Date(), p.constraints.timezone)
    }
    const revision = await appendApprovedRevision(tx, owner, {
      planId: plan.id,
      goalId: draft.goalId,
      draftId: draft.id,
      parent: p.base,
      snapshot: {
        schemaVersion: p.content.schemaVersion,
        goal: p.goalSnapshot,
        ...(draft.purpose === 'RUNNING_FITNESS' ? { purpose: 'RUNNING_FITNESS' } : {}),
        constraints: p.constraints,
        macroPlan: p.content.macroPlan,
        detailWindow: p.content.detailWindow,
        ...((referencedAssessment?.id ?? linkedAssessment?.id ?? inherited?.prePlanAssessmentId)
          ? {
              prePlanAssessmentId:
                referencedAssessment?.id ?? linkedAssessment?.id ?? inherited?.prePlanAssessmentId,
            }
          : {}),
        ...(context?.initialAssessment
          ? { initialAssessment: assessmentMetadataSchema.parse(context.initialAssessment) }
          : inherited?.initialAssessment
            ? { initialAssessment: inherited.initialAssessment }
            : {}),
        ...(context?.calibration
          ? { calibration: calibrationProvenanceSchema.parse(context.calibration) }
          : inherited?.calibration
            ? { calibration: inherited.calibration }
            : {}),
        ...(p.base && skippedWorkoutIds(p.base.snapshot).length
          ? { skippedWorkoutIds: skippedWorkoutIds(p.base.snapshot) }
          : {}),
      },
      workouts: p.workouts,
      knownIds: p.knownIds,
    })
    if (linkedAssessment)
      await tx.goalAssessment.update({
        where: { userId_id: { userId, id: linkedAssessment.id } },
        data: { status: 'PLAN_CREATED' },
      })
    return revision
  }
  return transaction ? approve(transaction) : planTransaction(approve)
}

export async function createPlanRefreshDraft(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner)
  const parsed = z
    .strictObject({ planId: planUuidSchema, baseRevisionId: planUuidSchema })
    .parse(input)
  return planTransaction(async (tx) => {
    let plan = await requirePlan(tx, owner, parsed.planId)
    await tx.$queryRaw`
      SELECT id
      FROM training_plans
      WHERE user_id = ${owner.userId}::uuid AND id = ${plan.id}::uuid
      FOR UPDATE
    `
    plan = await requirePlan(tx, owner, parsed.planId)
    const base = await tx.planRevision.findFirst({
      where: ownedWhere(owner, { id: parsed.baseRevisionId, planId: plan.id }),
    })
    if (!base) throw new OwnedResourceNotFoundError()
    if (plan.currentRevisionId !== base.id) throw new PlanConflictError()
    const snapshot = z.object({ constraints: z.unknown() }).parse(base.snapshot)
    const constraints = planConstraintsSchema.parse(snapshot.constraints)
    const goal = plan.goalId
      ? await tx.goal.findFirst({ where: ownedIdWhere(owner, plan.goalId) })
      : null
    if (plan.goalId && !goal) throw new OwnedResourceNotFoundError()
    if (goal)
      await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
        constraints,
        timezone: constraints.timezone,
        goalId: goal.id,
      })
    else await assessRunningFitness(owner, tx, { constraints, timezone: constraints.timezone })
    const existing = await tx.planDraft.findFirst({
      where: ownedWhere(owner, {
        planId: plan.id,
        state: { not: 'APPROVED' },
      }),
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    })
    if (existing) {
      if (existing.baseRevisionId === base.id) return existing
      return tx.planDraft.update({
        where: { id: existing.id },
        data: {
          baseRevisionId: base.id,
          ...constraints,
          eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
          startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
          state: 'DRAFT',
          content: Prisma.DbNull,
          approvalReceiptHash: null,
          validatedGoalUpdatedAt: null,
          version: { increment: 1 },
        },
      })
    }
    return tx.planDraft.create({
      data: {
        userId,
        goalId: plan.goalId,
        purpose: plan.purpose,
        planId: plan.id,
        baseRevisionId: base.id,
        ...constraints,
        eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
        startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
      },
    })
  })
}

export async function getPlanRevision(owner: OwnerContext, planId: string, revisionId: string) {
  const where = ownedWhere(owner, {
    planId: planUuidSchema.parse(planId),
    id: planUuidSchema.parse(revisionId),
  })
  const prisma = await getPrismaClient()
  const revision = await prisma.planRevision.findFirst({
    where,
    include: {
      workouts: {
        include: {
          workout: {
            select: {
              completedAt: true,
              completedActivityId: true,
              completionAt: true,
              completionFromActivity: true,
              removedByPause: true,
            },
          },
        },
        orderBy: [{ scheduledDate: 'asc' }, { workoutId: 'asc' }],
      },
    },
  })
  if (!revision) throw new OwnedResourceNotFoundError()
  return revision
}

export async function getTrainingPlan(owner: OwnerContext, planId: string) {
  const where = ownedIdWhere(owner, planUuidSchema.parse(planId))
  await planTransaction((tx) => reconcilePlanCompletion(tx, owner, planId))
  const prisma = await getPrismaClient()
  const plan = await prisma.trainingPlan.findFirst({
    where,
    include: {
      currentRevision: true,
      goal: { select: { archived: true } },
      goalAssessment: true,
      pauses: { orderBy: [{ startDate: 'asc' }, { startedAt: 'asc' }] },
    },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  return plan.goalAssessment
    ? {
        ...plan,
        goalAssessment: {
          ...plan.goalAssessment,
          result: await readPrePlanObservation(prisma, owner, plan.goalAssessment.activityId),
        },
      }
    : plan
}

export async function listPlanRevisions(owner: OwnerContext, planId: string) {
  const where = ownedWhere(owner, { planId: planUuidSchema.parse(planId) })
  const prisma = await getPrismaClient()
  if (!(await prisma.trainingPlan.findFirst({ where: ownedIdWhere(owner, planId) })))
    throw new OwnedResourceNotFoundError()
  return prisma.planRevision.findMany({ where, orderBy: { revisionNumber: 'desc' } })
}

export async function lockPlannedWorkout(owner: OwnerContext, input: unknown) {
  ownerId(owner)
  const parsed = z
    .strictObject({
      planId: planUuidSchema,
      expectedRevisionId: planUuidSchema,
      workoutId: planUuidSchema,
      completed: z.boolean(),
    })
    .parse(input)
  return planTransaction(async (tx) => {
    const plan = await requirePlan(tx, owner, parsed.planId)
    assertActivePlan(plan)
    if (plan.currentRevisionId !== parsed.expectedRevisionId) throw new PlanConflictError()
    const member = await tx.planRevisionWorkout.findFirst({
      where: ownedWhere(owner, {
        planId: plan.id,
        revisionId: parsed.expectedRevisionId,
        workoutId: parsed.workoutId,
        cancelled: false,
      }),
    })
    if (!member) throw new OwnedResourceNotFoundError()
    // Touching the plan serializes locks/completion against approval's pointer update.
    await tx.trainingPlan.update({ where: { id: plan.id }, data: { updatedAt: new Date() } })
    const workout = await tx.plannedWorkout.findFirst({
      where: ownedIdWhere(owner, parsed.workoutId),
    })
    if (!workout) throw new OwnedResourceNotFoundError()
    const manualCompletionAt =
      (!workout.completionFromActivity ? (workout.completionAt ?? workout.completedAt) : null) ??
      new Date()
    const updated = await tx.plannedWorkout.update({
      where: { id: workout.id },
      data: {
        lockedAt: workout.lockedAt ?? new Date(),
        completedAt: workout.completedAt ?? (parsed.completed ? manualCompletionAt : null),
        ...(parsed.completed
          ? { completionAt: manualCompletionAt, completionFromActivity: false }
          : {}),
      },
    })
    await reconcilePlanCompletion(tx, owner, plan.id)
    return updated
  })
}
