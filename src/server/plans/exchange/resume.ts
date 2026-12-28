import 'server-only'

import { z } from 'zod'
import { healthLocalDay } from '@/lib/health-history'
import { normalizeMeasurementSystem } from '@/lib/measurement-system'
import { runningBackgroundSchema } from '@/lib/goal-feasibility'
import type { PlanDraftResume } from '@/lib/plan-export'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { constraintsFromDraft } from '../content'
import { getPrismaClient } from '@/server/db/client'
import { planTransaction, requireDraft, PlanConflictError, PlanStateError } from '../transaction'
import { completedWorkoutOnPlanDay } from '../pause-period'

const resumeSchema = z.strictObject({
  draftId: planUuidSchema,
  goalId: planUuidSchema.nullable(),
  planId: planUuidSchema.nullable(),
  expectedRevisionId: planUuidSchema.nullable().optional(),
})

/** Locate the current initial draft for a goal without creating or changing it. */
export async function findInitialDraftForGoal(owner: OwnerContext, rawGoalId: string) {
  const userId = ownerId(owner)
  const goalId = planUuidSchema.parse(rawGoalId)
  const prisma = await getPrismaClient()
  const draft = await prisma.planDraft.findFirst({
    where: {
      userId,
      goalId,
      planId: null,
      baseRevisionId: null,
      state: { not: 'APPROVED' },
      goal: { archived: false },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: { id: true },
  })
  return draft?.id ?? null
}

export async function readPausedPlanDraft(
  owner: OwnerContext,
  plan: {
    id: string
    goalId: string | null
    revisionId: string
  },
) {
  const prisma = await getPrismaClient()
  const draft = await prisma.planDraft.findFirst({
    where: ownedWhere(owner, {
      planId: plan.id,
      goalId: plan.goalId,
      baseRevisionId: plan.revisionId,
      state: { not: 'APPROVED' },
    }),
    select: { id: true },
  })
  if (draft)
    return readPlanDraftResume(owner, {
      draftId: draft.id,
      goalId: plan.goalId,
      planId: plan.id,
      expectedRevisionId: plan.revisionId,
    })
}

/** Read exactly the requested draft; never create or silently substitute another draft. */
export async function readPlanDraftResume(
  owner: OwnerContext,
  input: unknown,
): Promise<PlanDraftResume> {
  const userId = ownerId(owner)
  const command = resumeSchema.parse(input)
  return planTransaction(async (tx) => {
    const draft = await requireDraft(tx, owner, command.draftId)
    if (draft.goalId !== command.goalId || draft.planId !== command.planId)
      throw new OwnedResourceNotFoundError()
    if (draft.state === 'APPROVED') throw new PlanStateError()
    if (
      command.expectedRevisionId !== undefined &&
      draft.baseRevisionId !== command.expectedRevisionId
    )
      throw new PlanConflictError()
    const today = healthLocalDay(new Date().toISOString(), draft.timezone)
    let completedToday = false
    if (draft.planId) {
      const plan = await tx.trainingPlan.findFirst({ where: ownedIdWhere(owner, draft.planId) })
      if (!plan || plan.currentRevisionId !== draft.baseRevisionId) throw new PlanConflictError()
      if (plan.status === 'PAUSED' && draft.baseRevisionId)
        completedToday = await completedWorkoutOnPlanDay(
          tx,
          owner,
          plan.id,
          draft.baseRevisionId,
          today,
        )
    } else if (draft.baseRevisionId) throw new PlanConflictError()
    const goal = draft.goalId
      ? await tx.goal.findFirst({
          where: { ...ownedIdWhere(owner, draft.goalId), archived: false },
        })
      : null
    if (draft.goalId && !goal) throw new OwnedResourceNotFoundError()
    const profile = await tx.athleteProfile.findUnique({ where: { userId } })
    return {
      goalId: draft.goalId,
      setup: {
        mode: draft.planId ? 'refresh' : 'initial',
        runningBackground:
          runningBackgroundSchema.safeParse(profile?.runningBackground).data ?? 'unknown',
        goalName: goal?.name ?? 'Running fitness',
        draftId: draft.id,
        version: draft.version,
        constraints: constraintsFromDraft(draft),
        measurementSystem: normalizeMeasurementSystem(profile?.measurementSystem),
        today,
        ...(completedToday ? { completedPlanDay: today } : {}),
      },
      ...(draft.content === null
        ? {}
        : {
            recoveryJson: JSON.stringify(
              {
                id: draft.id,
                goalId: draft.goalId,
                planId: draft.planId,
                baseRevisionId: draft.baseRevisionId,
                version: draft.version,
                state: draft.state,
                constraints: constraintsFromDraft(draft),
                content: draft.content,
              },
              null,
              2,
            ),
          }),
    }
  })
}
