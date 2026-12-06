import 'server-only'
import type { Prisma } from '@prisma/client'
import { planSnapshotSchema } from '@/lib/plan-snapshot'
import { addHealthDays } from '@/lib/health-history'
import { planUuidSchema } from '@/schemas/plan-content.v1'
import {
  ownedIdWhere,
  ownedWhere,
  ownerId,
  OwnedResourceNotFoundError,
  type OwnerContext,
} from '@/server/authorization/ownership'
import { planTransaction, PlanConflictError } from './transaction'
import { workoutCompletionAt, type WorkoutCompletion } from './completion'

/** A completed detail block is not a completed macro plan. Skips are not completion. */
export function allPlanWorkoutsCompleted(
  snapshot: unknown,
  rows: readonly { workoutId: string; cancelled: boolean; workout: WorkoutCompletion }[],
  approvedSnapshots: readonly unknown[] = [snapshot],
) {
  const parsed = planSnapshotSchema.safeParse(snapshot)
  if (!parsed.success) return false
  // A later block may be approved out of order. Reaching the last day alone
  // does not prove that the intervening weeks were ever detailed and approved.
  const windows = approvedSnapshots
    .map((value) => planSnapshotSchema.safeParse(value))
    .flatMap((result) => (result.success ? [result.data.detailWindow] : []))
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
  let uncovered = parsed.data.macroPlan.startDate
  for (const window of windows) {
    if (window.endDate < uncovered) continue
    if (window.startDate > uncovered) break
    uncovered = addHealthDays(window.endDate, 1)
    if (uncovered > parsed.data.macroPlan.endDate) break
  }
  if (uncovered <= parsed.data.macroPlan.endDate) return false
  const skipped = new Set(parsed.data.skippedWorkoutIds ?? [])
  const required = rows.filter((row) => !row.cancelled || skipped.has(row.workoutId))
  return (
    required.length > 0 &&
    required.every(
      (row) => !row.cancelled && !skipped.has(row.workoutId) && !!workoutCompletionAt(row.workout),
    )
  )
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
      currentRevision: { include: { workouts: { include: { workout: true } } } },
      revisions: { select: { snapshot: true } },
    },
  })
  if (!plan) throw new OwnedResourceNotFoundError()
  if (plan.status === 'CANCELED') return
  const complete =
    !!plan.currentRevision &&
    allPlanWorkoutsCompleted(
      plan.currentRevision.snapshot,
      plan.currentRevision.workouts,
      plan.revisions.map((revision) => revision.snapshot),
    )
  if (complete === (plan.status === 'COMPLETED')) return
  const changed = await tx.trainingPlan.updateMany({
    where: ownedWhere(owner, {
      id,
      status: plan.status,
      currentRevisionId: plan.currentRevisionId,
    }),
    data: complete
      ? { status: 'COMPLETED', endedAt: now }
      : {
          status: 'ACTIVE',
          endedAt: null,
          remoteCleanupRequested: false,
          remoteCleanupFinishedAt: null,
          remoteCleanupErrorCode: null,
        },
  })
  if (changed.count !== 1) throw new PlanConflictError()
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
