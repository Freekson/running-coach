import 'server-only'
import { assertNoPendingAssessmentDeletion } from './assessment/deletion-state'

import { z } from 'zod'
import { Prisma, type PlanDraft } from '@prisma/client'
import { planConstraintsSchema, planConstraintDefaults } from '@/lib/plan-constraints'
import { getPrismaClient } from '@/server/db/client'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { constraintsFromDraft, planUuidSchema } from './content'
import {
  assertNoActivePlan,
  planTransaction,
  PlanStateError,
  requireDraft,
  requireDraftVersion,
} from './transaction'
import {
  assessRunningFitness,
  assertGoalFeasible,
  feasibilityGoalFromRecord,
} from '@/server/goals/feasibility'
import { runningBackgroundSchema, type RunningBackground } from '@/lib/goal-feasibility'
import { readAssessmentSetup } from './assessment/preplan-history'
import { assessmentExceedsDraftLimit, AssessmentDraftLimitError } from './assessment/draft-limits'
import { bindAssessmentSetup } from './assessment/plan-setup'

export const createPlanDraftSchema = z.union([
  z.strictObject({ goalId: planUuidSchema, constraints: planConstraintsSchema.optional() }),
  z.strictObject({
    purpose: z.literal('RUNNING_FITNESS'),
    constraints: planConstraintsSchema.optional(),
  }),
])

export async function getPlanConstraintDefaults(owner: OwnerContext) {
  const where = ownedWhere(owner, {})
  const prisma = await getPrismaClient()
  return planConstraintDefaults(
    await prisma.athleteProfile.findUnique({
      where,
      select: {
        defaultTrainingDaysPerWeek: true,
        defaultAvailableWeekdays: true,
        preferredTimezone: true,
      },
    }),
  )
}

export async function createPlanDraft(owner: OwnerContext, input: unknown) {
  const userId = ownerId(owner)
  const parsed = createPlanDraftSchema.parse(input)
  const constraints = parsed.constraints ?? (await getPlanConstraintDefaults(owner))
  // The composite FK also enforces goal ownership if the goal changes concurrently.
  return planTransaction(async (tx) => {
    await assertNoPendingAssessmentDeletion(tx, owner)
    if ('purpose' in parsed) {
      if (constraints.eventDate)
        throw new PlanStateError('A fitness plan cannot have an event date.')
      await assertNoActivePlan(tx, owner)
      await assessRunningFitness(owner, tx, { constraints, timezone: constraints.timezone })
      const draft = await tx.planDraft.create({
        data: {
          userId,
          purpose: 'RUNNING_FITNESS',
          ...constraints,
          eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
          startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
        },
      })
      await bindAssessmentSetup(tx, owner, null, draft.id)
      return draft
    }
    const goal = await tx.goal.findFirst({
      where: ownedIdWhere(owner, parsed.goalId),
    })
    if (!goal) throw new OwnedResourceNotFoundError()
    await assertNoActivePlan(tx, owner)
    await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      constraints,
      timezone: constraints.timezone,
      goalId: goal.id,
    })
    const draft = await tx.planDraft.create({
      data: {
        userId,
        goalId: parsed.goalId,
        ...constraints,
        eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
        startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
      },
    })
    await bindAssessmentSetup(tx, owner, goal.id, draft.id)
    return draft
  })
}

export async function getPlanDraft(owner: OwnerContext, id: string) {
  const where = ownedIdWhere(owner, planUuidSchema.parse(id))
  const prisma = await getPrismaClient()
  const draft = await prisma.planDraft.findFirst({ where })
  if (!draft) throw new OwnedResourceNotFoundError()
  return serializeDraft(draft)
}

function serializeDraft(draft: PlanDraft) {
  return {
    id: draft.id,
    goalId: draft.goalId,
    state: draft.state,
    version: draft.version,
    planId: draft.planId,
    baseRevisionId: draft.baseRevisionId,
    content: draft.content,
    constraints: constraintsFromDraft(draft),
  }
}

export async function updatePlanDraftConstraints(
  owner: OwnerContext,
  id: string,
  input: unknown,
  expectedVersion: number,
  background?: RunningBackground,
) {
  const where = ownedIdWhere(owner, planUuidSchema.parse(id))
  const constraints = planConstraintsSchema.parse(input)
  z.number().int().nonnegative().parse(expectedVersion)
  const reportedBackground = runningBackgroundSchema.optional().parse(background)
  return planTransaction(async (tx) => {
    const draft = await requireDraft(tx, owner, id)
    if (draft.goalId)
      await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${ownerId(owner)}::uuid AND id = ${draft.goalId}::uuid FOR UPDATE`
    requireDraftVersion(draft, expectedVersion)
    if (!draft.planId) {
      const pending = await tx.goalAssessment.findFirst({
        where: {
          userId: ownerId(owner),
          setup: { draftId: draft.id },
          status: { in: ['PENDING', 'NO_DATA'] },
        },
        select: { id: true },
      })
      if (pending) {
        await tx.$queryRaw`SELECT id FROM goal_assessments WHERE user_id = ${ownerId(owner)}::uuid AND id = ${pending.id}::uuid FOR UPDATE`
        const assessment = await tx.goalAssessment.findFirst({
          where: { userId: ownerId(owner), id: pending.id, status: { in: ['PENDING', 'NO_DATA'] } },
          select: { result: true, definition: true },
        })
        if (
          assessment &&
          readAssessmentSetup(assessment.result)?.draftId === draft.id &&
          assessmentExceedsDraftLimit(assessment.definition, constraints.maxSessionMinutes)
        )
          throw new AssessmentDraftLimitError()
      }
    }
    if (draft.purpose === 'RUNNING_FITNESS') {
      if (constraints.eventDate)
        throw new PlanStateError('A fitness plan cannot have an event date.')
      await assessRunningFitness(owner, tx, {
        constraints,
        timezone: constraints.timezone,
        background: reportedBackground,
      })
    } else {
      if (!draft.goalId) throw new OwnedResourceNotFoundError()
      const goal = await tx.goal.findFirst({ where: ownedIdWhere(owner, draft.goalId) })
      if (!goal) throw new OwnedResourceNotFoundError()
      await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
        constraints,
        timezone: constraints.timezone,
        background: reportedBackground,
        goalId: goal.id,
      })
    }
    if (reportedBackground !== undefined)
      await tx.athleteProfile.upsert({
        where: { userId: ownerId(owner) },
        create: { userId: ownerId(owner), runningBackground: reportedBackground },
        update: { runningBackground: reportedBackground },
      })
    return serializeDraft(
      await tx.planDraft.update({
        where: { id: where.id, userId: where.userId, version: draft.version },
        data: {
          ...constraints,
          eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
          startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
          state: 'DRAFT',
          content: Prisma.DbNull,
          validatedGoalUpdatedAt: null,
          version: { increment: 1 },
        },
      }),
    )
  })
}
