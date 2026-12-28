import 'server-only'

import type { Prisma } from '@prisma/client'
import { ownedWhere, type OwnerContext } from '@/server/authorization/ownership'
import { healthLocalDay } from '@/lib/health-history'
import type { PlanPause } from '@/lib/plan-lifecycle'
import { workoutCompletionAt } from './completion'

export function pauseDate(now: Date, timezone: string) {
  return new Date(`${healthLocalDay(now.toISOString(), timezone)}T00:00:00Z`)
}

export function pausePeriod(
  row: { startDate: Date; endDate: Date | null; startedAt: Date; endedAt: Date | null },
  timezone?: string,
): PlanPause {
  if (timezone)
    return {
      startDate: healthLocalDay(row.startedAt.toISOString(), timezone),
      endDate: row.endedAt ? healthLocalDay(row.endedAt.toISOString(), timezone) : null,
    }
  return {
    startDate: row.startDate.toISOString().slice(0, 10),
    endDate: row.endDate?.toISOString().slice(0, 10) ?? null,
  }
}

export async function closePlanPause(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  now: Date,
  timezone: string,
) {
  const where = ownedWhere(owner, { planId, endDate: null })
  const period = await tx.planPause.findFirst({
    where,
    select: { startDate: true, startedAt: true },
  })
  if (!period) return
  const endedAt = now < period.startedAt ? period.startedAt : now
  await tx.planPause.updateMany({ where, data: { endDate: pauseDate(endedAt, timezone), endedAt } })
}

export async function completedWorkoutOnPlanDay(
  tx: Prisma.TransactionClient,
  owner: OwnerContext,
  planId: string,
  revisionId: string,
  date: string,
) {
  const rows = await tx.planRevisionWorkout.findMany({
    where: ownedWhere(owner, {
      planId,
      revisionId,
      scheduledDate: new Date(`${date}T00:00:00Z`),
      cancelled: false,
    }),
    include: { workout: true },
  })
  return rows.some((row) => !!workoutCompletionAt(row.workout))
}
