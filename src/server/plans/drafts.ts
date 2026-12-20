import 'server-only'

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
import { planTransaction, requireDraft, requireDraftVersion } from './transaction'
import { assertGoalFeasible, feasibilityGoalFromRecord } from '@/server/goals/feasibility'
import { runningBackgroundSchema, type RunningBackground } from '@/lib/goal-feasibility'
import { readAssessmentSetup } from './assessment/preplan-history'
import { assessmentExceedsDraftLimit, AssessmentDraftLimitError } from './assessment/draft-limits'

export const createPlanDraftSchema = z.strictObject({
  goalId: planUuidSchema,
  constraints: planConstraintsSchema.optional(),
})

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
    const goal = await tx.goal.findFirst({
      where: ownedIdWhere(owner, parsed.goalId),
    })
    if (!goal) throw new OwnedResourceNotFoundError()
    await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      constraints,
      timezone: constraints.timezone,
      goalId: goal.id,
    })
    return tx.planDraft.create({
      data: {
        userId,
        goalId: parsed.goalId,
        ...constraints,
        eventDate: constraints.eventDate ? new Date(constraints.eventDate) : null,
        startDate: constraints.startDate ? new Date(`${constraints.startDate}T00:00:00Z`) : null,
      },
    })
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
    await tx.$queryRaw`SELECT id FROM goals WHERE user_id = ${ownerId(owner)}::uuid AND id = ${draft.goalId}::uuid FOR UPDATE`
    requireDraftVersion(draft, expectedVersion)
    if (!draft.planId) {
      const pending = await tx.goalAssessment.findFirst({
        where: {
          userId: ownerId(owner),
          goalId: draft.goalId,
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
    const goal = await tx.goal.findFirst({ where: ownedIdWhere(owner, draft.goalId) })
    if (!goal) throw new OwnedResourceNotFoundError()
    await assertGoalFeasible(owner, feasibilityGoalFromRecord(goal), tx, {
      constraints,
      timezone: constraints.timezone,
      background: reportedBackground,
      goalId: goal.id,
    })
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
