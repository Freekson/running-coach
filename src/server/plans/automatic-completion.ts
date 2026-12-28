import 'server-only'
import type { Prisma } from '@prisma/client'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { addHealthDays, healthLocalDay } from '@/lib/health-history'
import { goalInputSchema, legacyGoalInputSchema, type GoalRecord } from '@/lib/goals'
import { withGoalProgress } from '@/server/goals/progress'
import { goalRecordFromRow } from '@/server/goals/record'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { planTransaction, PlanConflictError, refreshablePlanStatus } from './transaction'
import { closePlanPause } from './pause-period'

/** Strategy estimates and workout checkmarks are never evidence of Goal achievement. */
export function planCompletionReached(
  goal: GoalRecord | null,
  achieved: boolean,
  startDate: string,
  timezone: string,
  now: Date,
) {
  // A general-fitness plan has no finish line and stays active until canceled.
  if (!goal) return false
  if (goal.type !== 'CONSISTENCY') return achieved
  return (
    !goal.needsMeasurementRepair &&
    goal.durationWeeks !== null &&
    healthLocalDay(now.toISOString(), timezone) >= addHealthDays(startDate, goal.durationWeeks * 7)
  )
}

function approvedGoal(snapshot: unknown, saved: GoalRecord): GoalRecord | null {
  let parsed = goalInputSchema.safeParse(snapshot)
  if (!parsed.success) {
    const legacy = legacyGoalInputSchema.safeParse(snapshot)
    if (!legacy.success) return null
    const { targetDate, ...fields } = legacy.data
    void targetDate
    parsed = goalInputSchema.safeParse({
      ...fields,
      // A legacy consistency definition needs the owner's explicit duration repair.
      durationWeeks: fields.type === 'CONSISTENCY' ? saved.durationWeeks : null,
    })
  }
  return parsed.success ? { ...saved, ...parsed.data, needsMeasurementRepair: false } : null
}

/** Recompute only lifecycle metadata, in the same transaction as an outcome correction. */
export async function reconcilePlanCompletion(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  now = new Date(),
) {
  const userId = ownerId(owner)
  const id = planUuidSchema.parse(planId)
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM training_plans WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE
  `
  if (!locked.length) throw new OwnedResourceNotFoundError()
  const plan = await tx.trainingPlan.findFirst({
    where: ownedIdWhere(owner, id),
    include: {
      goal: true,
      currentRevision: true,
      revisions: { orderBy: { revisionNumber: 'asc' }, take: 1, select: { snapshot: true } },
    },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  if (plan.status === 'CANCELED') return
  if (plan.purpose === 'RUNNING_FITNESS') return
  if (!plan.goal) throw new OwnedResourceNotFoundError()
  const snapshot = planSnapshotSchema.safeParse(plan.currentRevision?.snapshot)
  const initial = planSnapshotSchema.safeParse(plan.revisions[0]?.snapshot)
  const goal = snapshot.success
    ? approvedGoal(snapshot.data.goal, goalRecordFromRow(plan.goal))
    : null
  let complete = false
  if (goal && snapshot.success && initial.success) {
    const [measured] =
      goal.type === 'CONSISTENCY'
        ? []
        : await withGoalProgress(owner, [goal], now, tx, snapshot.data.constraints.timezone, {
            includePastVolumePeriods: true,
            measurementTimezone: snapshot.data.constraints.timezone,
          })
    complete = planCompletionReached(
      goal,
      measured?.progress.achieved ?? false,
      initial.data.macroPlan.startDate,
      initial.data.constraints.timezone,
      now,
    )
  }
  if (complete === (plan.status === 'COMPLETED') && (!complete || plan.completionSource === 'AUTO'))
    return
  if (plan.status === 'PAUSED' && !plan.remoteCleanupFinishedAt) return
  if (!complete && plan.status === 'COMPLETED') {
    const active = await tx.trainingPlan.findFirst({
      where: ownedWhere(owner, { status: refreshablePlanStatus, id: { not: id } }),
      select: { id: true },
    })
    if (active) return
  }
  const changed = await tx.trainingPlan.updateMany({
    where: ownedWhere(owner, {
      id,
      status: plan.status,
      currentRevisionId: plan.currentRevisionId,
    }),
    data: complete
      ? { status: 'COMPLETED', endedAt: now, completionSource: 'AUTO' }
      : {
          status: 'ACTIVE',
          completionSource: null,
          endedAt: null,
          remoteCleanupRequested: false,
          remoteCleanupFinishedAt: null,
          remoteCleanupErrorCode: null,
        },
  })
  if (changed.count !== 1) throw new PlanConflictError()
  if (plan.status === 'PAUSED' && snapshot.success)
    await closePlanPause(tx, owner, plan.id, now, snapshot.data.constraints.timezone)
}

export async function reconcileOwnerPlanCompletionsInTransaction(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  now = new Date(),
) {
  const plans = await tx.trainingPlan.findMany({
    where: ownedWhere(owner, {
      status: { not: 'CANCELED' as const },
      currentRevisionId: { not: null },
    }),
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  for (const plan of plans) await reconcilePlanCompletion(tx, owner, plan.id, now)
}

/** Also reconciles pre-existing completions when the athlete opens a plan view. No provider effects. */
export async function reconcileOwnerPlanCompletions(owner: OwnerContext) {
  ownerId(owner)
  return planTransaction((tx) => reconcileOwnerPlanCompletionsInTransaction(tx, owner))
}
